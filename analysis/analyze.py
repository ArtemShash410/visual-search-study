#!/usr/bin/env python3
"""Rebuild the analysis tables from the raw task files and summarise them.

Usage:
    python analysis/analyze.py data/raw/ --out data/processed/ [--include-debug]

Reads every .csv file under the input folder(s) (files saved by the browser
task, e.g. downloaded from OSF, or written by analysis/simulate.py) and writes:

    participant.csv  one row per participant
    block.csv        one row per participant x condition
    clicklog.csv     one row per logged task event
    results.md       exclusions, task load (NASA-TLX) comparison, order check,
                     subscales, behaviour, trust, notes

All raw cells are read as text and parsed here, so extra columns, missing
optional columns and empty cells are tolerated. See analysis/README.md for the
meaning of every output column and the exclusion rules.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import statistics
import sys
import warnings
from collections import Counter
from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal
from fractions import Fraction
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import stats

# --------------------------------------------------------------------------
# Settings
# --------------------------------------------------------------------------

# Participants who report no normal / corrected-to-normal vision are excluded.
# Set to False to keep them; they are then listed as a flag only.
EXCLUDE_VISION_NOT_OK = True
MIN_ATTENTION_PASSED = 2        # of the 3 attention checks
MIN_MEDIAN_PAIR_TIME_S = 10.0   # median time per pair below this -> excluded
ALPHA = 0.05
MIN_N_TESTS = 3                 # paired tests, Shapiro-Wilk, subscale tests
MIN_N_PER_ORDER_GROUP = 2       # order comparison
MIN_N_SPEARMAN = 4
MIN_N_MIXED = 10                # mixed-effects models (optional, needs statsmodels)
PILOT = True                    # print the pilot disclaimer line in results.md

CELLS = {
    1: ("unassisted_first", "A"),
    2: ("unassisted_first", "B"),
    3: ("ai_first", "A"),
    4: ("ai_first", "B"),
}
CONDITIONS = ("unassisted", "ai_assisted")
CONDITION_LABEL = {"unassisted": "Unassisted", "ai_assisted": "AI-assisted"}
TLX_KEYS = ("md", "pd", "td", "pf", "ef", "fr")
TLX_LABEL = {
    "md": "Mental demand", "pd": "Physical demand", "td": "Temporal demand",
    "pf": "Performance", "ef": "Effort", "fr": "Frustration",
}
REASON_ORDER = ("imaging_experience", "vision_not_ok", "attention_failed", "incomplete_session",
                "median_pair_time_lt_10s", "debug_data")

PARTICIPANT_COLUMNS = [
    "participant_id", "submission_number", "cell", "cell_source", "order", "ai_set", "age", "gender", "vision_ok",
    "imaging_experience", "puzzle_experience", "ai_tool_use", "attention_passed", "trust_mean",
    "session_minutes", "median_pair_time_s", "included", "excluded_reason", "start_time_local",
    "user_agent_short",
]
BLOCK_COLUMNS = [
    "participant_id", "order", "ai_set", "block_number", "condition", "image_set", "tlx_md", "tlx_pd",
    "tlx_td", "tlx_pf", "tlx_ef", "tlx_fr", "tlx_raw", "hits", "total_diffs", "misses", "false_alarms",
    "mean_time_per_pair_s", "timeouts", "false_marks_rejected", "false_marks_total", "ai_missed_found",
    "ai_missed_total", "correct_marks_rejected", "pct_time_on_marks",
]
CLICKLOG_COLUMNS = [
    "participant_id", "block_number", "condition", "image_set", "pair_id", "pair_index", "t_ms", "event",
    "x", "y", "mark_id", "mark_correct", "diff_id", "outcome",
]
AI_ONLY_COLUMNS = ("false_marks_rejected", "false_marks_total", "ai_missed_found", "ai_missed_total",
                   "correct_marks_rejected", "pct_time_on_marks")

# --------------------------------------------------------------------------
# Logging
# --------------------------------------------------------------------------


class Log:
    def __init__(self, quiet: bool = False):
        self.quiet = quiet
        self.notes: list[str] = []
        self.warnings: list[str] = []

    def info(self, msg: str) -> None:
        self.notes.append(msg)
        if not self.quiet:
            print(msg)

    def warn(self, msg: str) -> None:
        self.warnings.append(msg)
        print(f"WARNING: {msg}", file=sys.stderr)


# --------------------------------------------------------------------------
# Parsing helpers (raw cells are text)
# --------------------------------------------------------------------------

_MISSING = {"", "null", "undefined", "nan", "NaN", "None", "NA"}


def clean(v) -> str:
    if v is None:
        return ""
    if isinstance(v, float) and math.isnan(v):
        return ""
    s = str(v).strip()
    return "" if s in _MISSING else s


def to_float(v):
    s = clean(v)
    if not s:
        return None
    low = s.lower()
    if low == "true":
        return 1.0
    if low == "false":
        return 0.0
    try:
        f = float(s)
    except ValueError:
        return None
    return f if math.isfinite(f) else None


def to_frac(v):
    """Exact value of a numeric cell (int, float or numeric text) as a Fraction."""
    if isinstance(v, bool):
        return Fraction(int(v))
    if isinstance(v, int):
        return Fraction(v)
    if isinstance(v, float):
        return Fraction(v) if math.isfinite(v) else None
    s = clean(v)
    if not s or s.lower() in ("true", "false"):
        return None
    try:
        return Fraction(s)
    except (ValueError, ZeroDivisionError):
        f = to_float(s)
        return Fraction(f) if f is not None else None


def to_int(v):
    f = to_float(v)
    if f is None or not f.is_integer():
        return None
    return int(f)


def to_yes_no(v):
    s = clean(v).lower()
    if s in ("1", "yes", "true", "y", "1.0"):
        return "yes"
    if s in ("0", "no", "false", "n", "0.0"):
        return "no"
    return None


_BAD_JSON = object()


def parse_json(v):
    """None for an empty cell, _BAD_JSON if the text is not JSON."""
    s = clean(v)
    if not s:
        return None
    try:
        return json.loads(s)
    except (ValueError, TypeError):
        return _BAD_JSON


def _half_up_fraction(x: Fraction, decimals: int) -> Fraction:
    q = Fraction(1, 10 ** decimals)
    return math.floor(x / q + Fraction(1, 2)) * q


def round_half_up(x, decimals: int):
    """Round half up (as JavaScript Math.round does), not half to even."""
    if x is None:
        return None
    if isinstance(x, Fraction):
        return float(_half_up_fraction(x, decimals))
    xf = float(x)
    if not math.isfinite(xf):
        return None
    d = Decimal(repr(xf)).quantize(Decimal(1).scaleb(-decimals), rounding=ROUND_HALF_UP)
    return float(d)


def fmt(x, decimals: int | None = None) -> str:
    """Text for a table cell: '' for missing, integers without '.0'."""
    if x is None:
        return ""
    if isinstance(x, (bool, np.bool_)):
        return str(int(x))
    if isinstance(x, (int, np.integer)):
        return str(int(x))
    if isinstance(x, str):
        return x
    if isinstance(x, Fraction):
        if decimals is None:
            return fmt(float(x))
        r = _half_up_fraction(x, decimals)
        d = (Decimal(r.numerator) / Decimal(r.denominator)).quantize(Decimal(1).scaleb(-decimals))
        return format(abs(d) if d == 0 else d, "f")
    xf = float(x)
    if not math.isfinite(xf):
        return ""
    if decimals is None:
        return str(int(xf)) if xf.is_integer() else repr(xf)
    d = Decimal(repr(xf)).quantize(Decimal(1).scaleb(-decimals), rounding=ROUND_HALF_UP)
    if d == 0:
        d = abs(d)
    return format(d, "f")


def natural_key(s: str):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", s)]


def parse_time(s: str):
    s = clean(s)
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


# --------------------------------------------------------------------------
# Reading raw files
# --------------------------------------------------------------------------

def task_of(row: dict) -> str:
    t = clean(row.get("task"))
    if t:
        return t
    # fall back on other columns if the task tag is missing
    tt = clean(row.get("trial_type"))
    if tt == "spot-diff":
        return "pair" if to_int(row.get("block_number")) in (1, 2) else "practice_pair"
    if tt == "tlx" or clean(row.get("tlx_raw")):
        return "tlx"
    if clean(row.get("trust_mean")) or clean(row.get("trust_1")):
        return "trust"
    if clean(row.get("session_minutes")) or clean(row.get("complete")):
        return "session_end"
    if clean(row.get("attn1_response")) or clean(row.get("age")):
        return "background"
    if clean(row.get("attn2_response")):
        return "attn2"
    return ""


def find_csv_files(inputs: list[str], out_dir: Path, log: Log) -> list[Path]:
    out_res = out_dir.resolve()
    files: list[Path] = []
    for item in inputs:
        p = Path(item)
        if p.is_dir():
            found = sorted((f for f in p.rglob("*") if f.is_file() and f.suffix.lower() == ".csv"),
                           key=lambda f: str(f))
            files.extend(found)
        elif p.is_file():
            files.append(p)
        else:
            log.warn(f"input not found: {item}")
    unique, seen = [], set()
    for f in files:
        r = f.resolve()
        if r in seen:
            continue
        seen.add(r)
        if out_res == r.parent or out_res in r.parents:
            continue  # never read our own output tables
        unique.append(f)
    return unique


def read_raw_file(path: Path, log: Log):
    df = None
    for enc in ("utf-8-sig", "latin-1"):
        try:
            df = pd.read_csv(path, dtype=str, keep_default_na=False, encoding=enc)
            break
        except UnicodeDecodeError:
            continue
        except pd.errors.EmptyDataError:
            log.warn(f"{path.name}: empty file, skipped")
            return None
        except (pd.errors.ParserError, ValueError) as exc:
            log.warn(f"{path.name}: could not be parsed as CSV ({exc}), skipped")
            return None
    if df is None:
        log.warn(f"{path.name}: unknown text encoding, skipped")
        return None
    df.columns = [str(c).strip() for c in df.columns]
    if not ({"task", "trial_type"} & set(df.columns)):
        log.info(f"{path.name}: not a raw task file (no task/trial_type column), skipped")
        return None
    if df.columns.duplicated().any():
        log.warn(f"{path.name}: duplicated column names; later copies are ignored")
        df = df.loc[:, ~df.columns.duplicated()]
    return [{k: ("" if v is None else str(v)) for k, v in rec.items()} for rec in df.to_dict("records")]


class Source:
    """The rows of one participant found in one file."""

    def __init__(self, path: Path, pid: str, rows: list[dict]):
        self.path = path
        self.pid = pid
        self.rows = rows
        self.debug = any(to_int(r.get("debug")) == 1 for r in rows)
        self.start_text = next((clean(r.get("start_time_local")) for r in rows
                                if clean(r.get("start_time_local"))), "")
        self.start = parse_time(self.start_text)
        self.incomplete_reasons = completeness(rows)
        self.complete = not self.incomplete_reasons
        self.signature = json.dumps(
            [{k: clean(v) for k, v in sorted(r.items()) if clean(v)} for r in rows], sort_keys=True)


def load_sources(files: list[Path], log: Log) -> list[Source]:
    sources = []
    for path in files:
        rows = read_raw_file(path, log)
        if rows is None:
            continue
        if not rows:
            log.warn(f"{path.name}: header only, no data rows")
            continue
        by_pid: dict[str, list[dict]] = {}
        stem_id = re.match(r"^([A-Za-z0-9]+)", path.stem)
        for r in rows:
            pid = clean(r.get("participant_id"))
            if not pid:
                pid = stem_id.group(1) if stem_id else path.stem
                r["participant_id"] = pid
            by_pid.setdefault(pid, []).append(r)
        if any(not clean(r.get("participant_id")) for r in rows):
            log.warn(f"{path.name}: rows without participant_id; used the file name")
        if len(by_pid) > 1:
            log.info(f"{path.name}: contains {len(by_pid)} participants")
        for pid, prow in by_pid.items():
            sources.append(Source(path, pid, prow))
    return sources


def choose_sessions(sources: list[Source], log: Log) -> dict[str, Source]:
    """One session per participant: drop identical copies, partial copies and repeat sessions."""
    by_pid: dict[str, list[Source]] = {}
    for s in sources:
        by_pid.setdefault(s.pid, []).append(s)
    chosen = {}
    for pid, group in by_pid.items():
        # 1) the same session saved in several files (identical copy, or a shorter copy)
        sessions: dict[str, list[Source]] = {}
        for s in group:
            key = s.start_text or f"file:{s.path}"
            sessions.setdefault(key, []).append(s)
        candidates = []
        for key, copies in sessions.items():
            copies.sort(key=lambda s: (-len(s.rows), len(s.path.name), str(s.path)))
            best = copies[0]
            for other in copies[1:]:
                if other.signature == best.signature:
                    log.info(f"{pid}: {other.path.name} ignored (identical copy of {best.path.name})")
                elif len(other.rows) < len(best.rows):
                    log.info(f"{pid}: {other.path.name} ignored (shorter copy of {best.path.name})")
                else:
                    log.warn(f"{pid}: {other.path.name} and {best.path.name} hold the same session "
                             f"with different content; kept {best.path.name}")
            candidates.append(best)
        # 2) several different sessions for one ID
        if len(candidates) > 1:
            far_future = datetime.max.replace(tzinfo=timezone.utc)
            candidates.sort(key=lambda s: (s.debug, not s.complete, s.start or far_future, str(s.path)))
            best = candidates[0]
            for other in candidates[1:]:
                why = []
                if other.debug and not best.debug:
                    why.append("debug session")
                if not other.complete and best.complete:
                    why.append("incomplete")
                if not why:
                    why.append("later session")
                log.warn(f"{pid}: {len(candidates)} different sessions; kept {best.path.name} "
                         f"(start {best.start_text or '?'}), ignored {other.path.name} "
                         f"(start {other.start_text or '?'}; {', '.join(why)})")
            chosen[pid] = best
        else:
            chosen[pid] = candidates[0]
    return chosen


# --------------------------------------------------------------------------
# Per-participant reconstruction
# --------------------------------------------------------------------------

def main_pair_rows(rows: list[dict]) -> list[dict]:
    return [r for r in rows if task_of(r) == "pair" and to_int(r.get("block_number")) in (1, 2)]


def completeness(rows: list[dict]) -> list[str]:
    """Reasons why a session is incomplete (empty list = complete)."""
    reasons = []
    tasks = [task_of(r) for r in rows]
    ends = [r for r, t in zip(rows, tasks) if t == "session_end"]
    if not ends:
        reasons.append("no session_end row")
    elif any(to_int(r.get("complete")) == 0 for r in ends):
        reasons.append("session_end not marked complete")
    tlx_blocks = {to_int(r.get("block_number")) for r, t in zip(rows, tasks) if t == "tlx"}
    if not {1, 2} <= tlx_blocks:
        reasons.append("task load ratings missing for a block")
    if "trust" not in tasks:
        reasons.append("no trust questionnaire")
    pairs = main_pair_rows(rows)
    c1 = sum(1 for r in pairs if to_int(r.get("block_number")) == 1)
    c2 = sum(1 for r in pairs if to_int(r.get("block_number")) == 2)
    if c1 == 0 or c2 == 0 or c1 != c2:
        reasons.append(f"pairs per block {c1}/{c2}")
    return reasons


def first_value(rows: list[dict], key: str) -> str:
    for r in rows:
        v = clean(r.get(key))
        if v:
            return v
    return ""


def last_row(rows: list[dict], task: str, block: int | None = None, log: Log | None = None,
             pid: str = ""):
    found = [r for r in rows if task_of(r) == task and (block is None or to_int(r.get("block_number")) == block)]
    if not found:
        return None
    if len(found) > 1 and log is not None:
        log.warn(f"{pid}: {len(found)} '{task}' rows" + (f" for block {block}" if block else "") +
                 "; used the last one")
    return found[-1]


class PairData:
    """Derived values of one main-block pair."""

    def __init__(self, row: dict, position: int, pid: str, log: Log):
        self.row = row
        self.block = to_int(row.get("block_number"))
        self.condition = clean(row.get("condition"))
        self.image_set = clean(row.get("image_set"))
        self.pair_id = clean(row.get("pair_id"))
        self.pair_index = to_int(row.get("pair_index")) or position
        self.end_reason = clean(row.get("end_reason"))

        ev = parse_json(row.get("events"))
        tr = parse_json(row.get("truth"))
        mk = parse_json(row.get("marks"))
        ms = parse_json(row.get("missed_ids"))
        label = f"{pid} pair {self.pair_id or self.pair_index} (block {self.block})"
        for name, val in (("events", ev), ("truth", tr), ("marks", mk), ("missed_ids", ms)):
            if val is _BAD_JSON:
                log.warn(f"{label}: '{name}' is not valid JSON")
        self.events = ev if isinstance(ev, list) else None
        self.events = [e for e in self.events if isinstance(e, dict)] if self.events is not None else None
        self.truth = tr if isinstance(tr, dict) else {}
        self.marks = [m for m in mk if isinstance(m, dict)] if isinstance(mk, list) else []
        self.missed = [str(x) for x in ms] if isinstance(ms, list) else []
        if not self.pair_id:
            self.pair_id = clean(self.truth.get("pair_id"))

        diffs = self.truth.get("diffs")
        self.n_diffs = len(diffs) if isinstance(diffs, list) and diffs else 4
        if not (isinstance(diffs, list) and diffs):
            log.warn(f"{label}: no ground truth; assumed 4 differences")
        self.diff_ids = [clean(d.get("diff_id")) for d in diffs if isinstance(d, dict)] \
            if isinstance(diffs, list) else []

        # differences without an assistant mark can also be derived from truth + marks
        if self.marks and self.diff_ids:
            marked = {clean(m.get("diff_id")) for m in self.marks if to_int(m.get("is_correct")) == 1}
            derived = [d for d in self.diff_ids if d not in marked]
            if not isinstance(ms, list):
                self.missed = derived
            elif set(self.missed) != set(derived):
                log.warn(f"{label}: missed_ids {self.missed} differ from truth/marks ({derived}); "
                         "used missed_ids")

        # duration
        # exact arithmetic (Fractions) so that rounding to 2 decimals is reproducible
        dur = to_frac(row.get("duration_ms"))
        if dur is None:
            dur = to_frac(row.get("rt"))
        if dur is None and self.events:
            ends = [to_frac(e.get("t_ms")) for e in self.events if e.get("event") in ("pair_done", "pair_timeout")]
            ends = [x for x in ends if x is not None]
            dur = max(ends) if ends else None
        self.duration_ms = dur

        logged_hits = to_int(row.get("n_hits"))
        logged_fa = to_int(row.get("n_false_alarms"))
        logged_last = to_frac(row.get("t_last_mark_decision_ms"))
        self.counter_mismatch = []
        if self.events is not None:
            outs = [clean(e.get("outcome")) for e in self.events]
            self.hits = outs.count("hit")
            self.false_alarms = outs.count("false_alarm")
            self.false_marks_rejected = sum(1 for e in self.events if e.get("event") == "mark_reject"
                                            and to_int(e.get("mark_correct")) == 0)
            self.correct_marks_rejected = sum(1 for e in self.events if e.get("event") == "mark_reject"
                                              and to_int(e.get("mark_correct")) == 1)
            missed = set(self.missed)
            self.ai_missed_found = sum(1 for e in self.events if clean(e.get("outcome")) == "hit"
                                       and clean(e.get("diff_id")) in missed)
            dec = [to_frac(e.get("t_ms")) for e in self.events if e.get("event") in ("mark_accept", "mark_reject")]
            dec = [x for x in dec if x is not None]
            self.t_last_decision = max(dec) if dec else None
            if logged_hits is not None and logged_hits != self.hits:
                self.counter_mismatch.append(f"n_hits {logged_hits} vs {self.hits} from events")
            if logged_fa is not None and logged_fa != self.false_alarms:
                self.counter_mismatch.append(f"n_false_alarms {logged_fa} vs {self.false_alarms} from events")
            if logged_last is not None:
                if self.t_last_decision is None or abs(logged_last - self.t_last_decision) > 0.5:
                    self.counter_mismatch.append(f"t_last_mark_decision_ms {fmt(logged_last)} vs "
                                                 f"{fmt(self.t_last_decision) or 'none'} from events")
            elif self.t_last_decision is not None and "t_last_mark_decision_ms" in row:
                self.counter_mismatch.append("t_last_mark_decision_ms empty although marks were decided")
        else:
            log.warn(f"{label}: no usable event list; counts taken from the pair row")
            self.hits = logged_hits
            self.false_alarms = logged_fa
            self.false_marks_rejected = None
            self.correct_marks_rejected = None
            self.ai_missed_found = None
            self.t_last_decision = logged_last
        if self.counter_mismatch:
            log.warn(f"{label}: " + "; ".join(self.counter_mismatch))

    def found_ids(self) -> set[str]:
        if not self.events:
            return set()
        return {clean(e.get("diff_id")) for e in self.events if clean(e.get("outcome")) == "hit"}


def tlx_values(row: dict | None, pid: str, block: int, log: Log):
    if row is None:
        return {k: None for k in TLX_KEYS}, None
    vals = {k: to_float(row.get(f"tlx_{k}")) for k in TLX_KEYS}
    raw = None
    if all(v is not None for v in vals.values()):
        total = sum(Fraction(repr(v)) for v in vals.values())
        raw = round_half_up(total / 6, 1)
        logged = to_float(row.get("tlx_raw"))
        if logged is not None and abs(logged - raw) > 1e-6:
            log.warn(f"{pid} block {block}: logged tlx_raw {fmt(logged)} differs from the recomputed {fmt(raw, 1)}")
    else:
        log.warn(f"{pid} block {block}: task load ratings incomplete")
    return vals, raw


def build_participant(pid: str, src: Source, include_debug: bool, log: Log):
    rows = src.rows
    p = {c: "" for c in PARTICIPANT_COLUMNS}
    p["participant_id"] = pid
    cell = to_int(first_value(rows, "cell"))
    p["cell"] = fmt(cell) if cell is not None else first_value(rows, "cell")
    p["cell_source"] = first_value(rows, "cell_source")
    order = first_value(rows, "order")
    ai_set = first_value(rows, "ai_set")
    if cell in CELLS:
        exp_order, exp_set = CELLS[cell]
        if not order:
            order = exp_order
        elif order != exp_order:
            log.warn(f"{pid}: order '{order}' does not match cell {cell}")
        if not ai_set:
            ai_set = exp_set
        elif ai_set != exp_set:
            log.warn(f"{pid}: ai_set '{ai_set}' does not match cell {cell}")
    p["order"] = order
    p["ai_set"] = ai_set
    p["start_time_local"] = first_value(rows, "start_time_local")
    p["user_agent_short"] = first_value(rows, "user_agent_short")

    # background questionnaire
    bg = last_row(rows, "background", log=log, pid=pid)
    vision = imaging = None
    if bg is not None:
        resp = parse_json(bg.get("response"))
        resp = resp if isinstance(resp, dict) else {}

        def pick(key):
            v = clean(bg.get(key))
            return v if v else clean(resp.get(key))

        age = to_int(pick("age"))
        p["age"] = fmt(age) if age is not None else pick("age")
        p["gender"] = pick("gender")
        vision = to_yes_no(pick("vision_ok"))
        imaging = to_yes_no(pick("imaging_experience"))
        p["vision_ok"] = vision or ""
        p["imaging_experience"] = imaging or ""
        for key in ("puzzle_experience", "ai_tool_use"):
            v = to_int(pick(key))
            p[key] = fmt(v) if v is not None else pick(key)
        attn1 = to_int(bg.get("attn1_passed"))
        if attn1 is None:
            a = pick("attn1_response") or clean(resp.get("attn1"))
            attn1 = (1 if a.lower() == "rarely" else 0) if a else None
    else:
        attn1 = None
        log.warn(f"{pid}: no background questionnaire row")

    # attention checks 2 and 3
    a2row = last_row(rows, "attn2", log=log, pid=pid)
    attn2 = None
    if a2row is not None:
        attn2 = to_int(a2row.get("attn2_passed"))
        if attn2 is None:
            resp = parse_json(a2row.get("response"))
            v = to_int(a2row.get("attn2_response"))
            if v is None and isinstance(resp, dict):
                v = to_int(resp.get("attn2"))
            attn2 = (1 if v == 1 else 0) if v is not None else None
    trow = last_row(rows, "trust", log=log, pid=pid)
    attn3 = None
    trust_mean = None
    if trow is not None:
        resp = parse_json(trow.get("response"))
        resp = resp if isinstance(resp, dict) else {}
        attn3 = to_int(trow.get("attn3_passed"))
        if attn3 is None:
            v = to_int(trow.get("attn3_response"))
            if v is None:
                v = to_int(resp.get("attn3"))
            attn3 = (1 if v == 4 else 0) if v is not None else None
        items = []
        for i in range(1, 13):
            v = to_int(trow.get(f"trust_{i}"))
            if v is None:
                v = to_int(resp.get(f"trust_{i}"))
            items.append(v)
        logged = to_float(trow.get("trust_mean"))
        if all(v is not None for v in items):
            scored = [(8 - v) if i < 5 else v for i, v in enumerate(items)]
            trust_mean = round_half_up(Fraction(sum(scored), 12), 2)
            if logged is not None and abs(logged - trust_mean) > 0.0051:
                log.warn(f"{pid}: logged trust_mean {fmt(logged)} differs from the recomputed {fmt(trust_mean, 2)}")
        else:
            trust_mean = logged
            log.warn(f"{pid}: trust items incomplete; used the logged trust_mean")
    checks = [attn1, attn2, attn3]
    passed = sum(1 for c in checks if c == 1)
    failed = sum(1 for c in checks if c == 0)
    p["attention_passed"] = fmt(passed)
    p["trust_mean"] = fmt(trust_mean, 2)

    end = last_row(rows, "session_end", log=log, pid=pid)
    if end is not None:
        p["session_minutes"] = fmt(to_frac(end.get("session_minutes")), 2)

    # main-block pairs
    pairs = []
    for b in (1, 2):
        brow = [r for r in main_pair_rows(rows) if to_int(r.get("block_number")) == b]
        for pos, r in enumerate(brow, start=1):
            pairs.append(PairData(r, pos, pid, log))
    durations = [pd_.duration_ms / 1000 for pd_ in pairs if pd_.duration_ms is not None]  # Fractions
    median_s = statistics.median(durations) if durations else None
    p["median_pair_time_s"] = fmt(median_s, 2)

    # blocks
    blocks, clicks = [], []
    block_numbers = sorted({pd_.block for pd_ in pairs} |
                           {to_int(r.get("block_number")) for r in rows if task_of(r) == "tlx"} - {None, 0})
    for b in block_numbers:
        bp = [x for x in pairs if x.block == b]
        tlx_row = last_row(rows, "tlx", block=b, log=log, pid=pid)
        cond = Counter(x.condition for x in bp if x.condition).most_common(1)
        cond = cond[0][0] if cond else clean(tlx_row.get("condition")) if tlx_row else ""
        if not cond and order in ("unassisted_first", "ai_first") and b in (1, 2):
            first = "unassisted" if order == "unassisted_first" else "ai_assisted"
            cond = first if b == 1 else ("ai_assisted" if first == "unassisted" else "unassisted")
        iset = Counter(x.image_set for x in bp if x.image_set).most_common(1)
        iset = iset[0][0] if iset else clean(tlx_row.get("image_set")) if tlx_row else ""
        if cond == "ai_assisted" and ai_set and iset and iset != ai_set:
            log.warn(f"{pid}: assisted block used set {iset}, but ai_set is {ai_set}")
        vals, raw = tlx_values(tlx_row, pid, b, log)
        row = {c: "" for c in BLOCK_COLUMNS}
        row.update({"participant_id": pid, "order": order, "ai_set": ai_set, "block_number": fmt(b),
                    "condition": cond, "image_set": iset})
        for k in TLX_KEYS:
            row[f"tlx_{k}"] = fmt(vals[k])
        row["tlx_raw"] = fmt(raw, 1)
        if bp:
            hits = [x.hits for x in bp]
            fas = [x.false_alarms for x in bp]
            total = sum(x.n_diffs for x in bp)
            if all(h is not None for h in hits):
                row["hits"] = fmt(sum(hits))
                row["misses"] = fmt(total - sum(hits))
            row["total_diffs"] = fmt(total)
            if all(f is not None for f in fas):
                row["false_alarms"] = fmt(sum(fas))
            durs = [x.duration_ms for x in bp if x.duration_ms is not None]
            row["mean_time_per_pair_s"] = fmt(sum(durs) / len(durs) / 1000, 2) if durs else ""
            row["timeouts"] = fmt(sum(1 for x in bp if x.end_reason == "timeout"))
            if cond == "ai_assisted":
                row["false_marks_total"] = fmt(sum(1 for x in bp for m in x.marks
                                                   if to_int(m.get("is_correct")) == 0))
                fmr = [x.false_marks_rejected for x in bp]
                row["false_marks_rejected"] = fmt(sum(fmr)) if None not in fmr else ""
                row["ai_missed_total"] = fmt(sum(len(x.missed) for x in bp))
                amf = [x.ai_missed_found for x in bp]
                row["ai_missed_found"] = fmt(sum(amf)) if None not in amf else ""
                cmr = [x.correct_marks_rejected for x in bp]
                row["correct_marks_rejected"] = fmt(sum(cmr)) if None not in cmr else ""
                shares = []
                for x in bp:
                    if not x.marks or not x.duration_ms:
                        continue
                    shares.append(100 * (x.t_last_decision or 0) / x.duration_ms)
                row["pct_time_on_marks"] = fmt(sum(shares) / len(shares), 1) if shares else ""
        blocks.append(row)
        for x in bp:
            if not x.events:
                continue
            for e in x.events:
                clicks.append({
                    "participant_id": pid, "block_number": fmt(b), "condition": x.condition or cond,
                    "image_set": x.image_set or iset, "pair_id": x.pair_id, "pair_index": fmt(x.pair_index),
                    "t_ms": fmt(to_float(e.get("t_ms"))), "event": clean(e.get("event")),
                    "x": fmt(to_float(e.get("x"))), "y": fmt(to_float(e.get("y"))),
                    "mark_id": clean(e.get("mark_id")), "mark_correct": fmt(to_int(e.get("mark_correct"))),
                    "diff_id": clean(e.get("diff_id")), "outcome": clean(e.get("outcome")) or "none",
                })

    # exclusions
    reasons, flags = [], []
    if imaging == "yes":
        reasons.append("imaging_experience")
    if vision == "no":
        (reasons if EXCLUDE_VISION_NOT_OK else flags).append("vision_not_ok")
    # a check that was never reached is not counted as failed
    if failed > len(checks) - MIN_ATTENTION_PASSED:
        reasons.append("attention_failed")
    if src.incomplete_reasons:
        reasons.append("incomplete_session")
    if median_s is not None and median_s < MIN_MEDIAN_PAIR_TIME_S:
        reasons.append("median_pair_time_lt_10s")
    if src.debug and not include_debug:
        reasons.append("debug_data")
    reasons = [r for r in REASON_ORDER if r in reasons]
    p["excluded_reason"] = ";".join(reasons)
    p["included"] = "no" if reasons else "yes"

    extra = {
        "pairs": pairs, "flags": flags, "incomplete": src.incomplete_reasons, "debug": src.debug,
        "trust_mean": trust_mean, "file": src.path.name,
        "n_pairs_per_block": {b: sum(1 for x in pairs if x.block == b) for b in (1, 2)},
    }
    return p, blocks, clicks, extra


# --------------------------------------------------------------------------
# Statistics helpers
# --------------------------------------------------------------------------

def _finite(x) -> bool:
    return x is not None and isinstance(x, (int, float, np.floating, np.integer)) and math.isfinite(float(x))


def fnum(x, d=2) -> str:
    return fmt(float(x), d) if _finite(x) else "n/a"


def fp(p) -> str:
    """p value for a table cell."""
    if not _finite(p):
        return "n/a"
    p = float(p)
    return "< .001" if p < 0.001 else fmt(p, 3)


def pstr(p) -> str:
    """p value inside a sentence: 'p = 0.034' or 'p < .001'."""
    s = fp(p)
    return "p " + s if s.startswith("<") else "p = " + s


def mean_sd(values) -> str:
    v = [float(x) for x in values if _finite(x)]
    if not v:
        return "n/a"
    if len(v) == 1:
        return f"{fnum(v[0])} (n/a)"
    return f"{fnum(np.mean(v))} ({fnum(np.std(v, ddof=1))})"


def describe(values):
    v = np.asarray([float(x) for x in values if _finite(x)], dtype=float)
    n = len(v)
    return {
        "n": n,
        "mean": float(np.mean(v)) if n else None,
        "sd": float(np.std(v, ddof=1)) if n >= 2 else None,
        "median": float(np.median(v)) if n else None,
        "min": float(np.min(v)) if n else None,
        "max": float(np.max(v)) if n else None,
    }


def quiet(fn, *a, **k):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        with np.errstate(all="ignore"):
            return fn(*a, **k)


def holm(pvalues):
    """Holm-adjusted p values; None entries stay None."""
    idx = [i for i, p in enumerate(pvalues) if _finite(p)]
    m = len(idx)
    out = [None] * len(pvalues)
    running = 0.0
    for rank, i in enumerate(sorted(idx, key=lambda i: pvalues[i])):
        adj = min(1.0, (m - rank) * float(pvalues[i]))
        running = max(running, adj)
        out[i] = running
    return out


def md_table(headers, rows) -> str:
    def esc(s):
        return str(s).replace("|", "\\|")
    lines = ["| " + " | ".join(esc(h) for h in headers) + " |",
             "|" + "|".join("---" for _ in headers) + "|"]
    for r in rows:
        lines.append("| " + " | ".join(esc(c) for c in r) + " |")
    return "\n".join(lines)


def paired_tests(d, ai, un):
    """Shapiro-Wilk, paired t, Wilcoxon, CI and dz for the differences d."""
    n = len(d)
    d = np.asarray(d, dtype=float)
    res = {"n": n}
    mean = float(np.mean(d))
    sd = float(np.std(d, ddof=1))
    res.update(mean=mean, sd=sd)
    if sd > 0:
        se = sd / math.sqrt(n)
        tcrit = float(stats.t.ppf(1 - ALPHA / 2, n - 1))
        res["ci"] = (mean - tcrit * se, mean + tcrit * se)
        res["dz"] = mean / sd
        try:
            w, p = quiet(stats.shapiro, d)
            res["shapiro"] = (float(w), float(p))
        except Exception as exc:  # noqa: BLE001
            res["shapiro_note"] = f"not computed ({exc})"
        t, p = quiet(stats.ttest_rel, ai, un)
        res["t"] = (float(t), float(p), n - 1)
    else:
        res["ci"] = (mean, mean)
        res["zero_sd"] = True
    nonzero = int(np.sum(d != 0))
    res["n_nonzero"] = nonzero
    if nonzero == 0:
        res["wilcoxon_note"] = "not computable: all differences are 0"
    else:
        try:
            w = quiet(stats.wilcoxon, d)
            res["wilcoxon"] = (float(w[0]), float(w[1]))
        except Exception as exc:  # noqa: BLE001
            res["wilcoxon_note"] = f"not computed ({exc})"
    return res


# --------------------------------------------------------------------------
# Report
# --------------------------------------------------------------------------

def build_report(participants, blocks, extras, n_files, inputs, log):
    inc = [p for p in participants if p["included"] == "yes"]
    inc_ids = {p["participant_id"] for p in inc}
    blk = [b for b in blocks if b["participant_id"] in inc_ids]
    by_pc = {(b["participant_id"], b["condition"]): b for b in blk}

    # paired task-load table
    paired = []
    for p in inc:
        pid = p["participant_id"]
        a = by_pc.get((pid, "ai_assisted"))
        u = by_pc.get((pid, "unassisted"))
        ra = to_float(a["tlx_raw"]) if a else None
        ru = to_float(u["tlx_raw"]) if u else None
        if ra is None or ru is None:
            log.warn(f"{pid}: included but lacks a task load score for one condition; left out of the tests")
            continue
        paired.append({"pid": pid, "order": p["order"], "un": ru, "ai": ra, "d": round(ra - ru, 6),
                       "trust": to_float(p["trust_mean"]), "a": a, "u": u})
    n = len(paired)

    out = []
    w = out.append
    w("# Results: visual search task")
    w("")
    w(f"Generated {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')} by `analysis/analyze.py` "
      f"from {n_files} file(s) in {', '.join(f'`{i}`' for i in inputs)}.")
    w("")
    if PILOT:
        w(f"Pilot data (n = {n}): illustrative only, not a test of H0.")
        w("")

    # 1. data
    w("## 1. Data and exclusions")
    w("")
    excl = [p for p in participants if p["included"] == "no"]
    w(f"- Files read: {n_files}; participants: {len(participants)} (one session each; "
      "duplicate files are listed under Processing notes).")
    w(f"- Included: {len(inc)}; excluded: {len(excl)}.")
    npb = Counter(max(e["n_pairs_per_block"].values()) for e in extras.values())
    if npb:
        w("- Pairs per block found in the data: " +
          ", ".join(f"{k} ({v} participant(s))" for k, v in sorted(npb.items())) + ".")
    cells = Counter(p["cell"] for p in inc)
    w("- Included per cell: " + (", ".join(f"cell {k}: {v}" for k, v in sorted(cells.items())) or "none") + ".")
    w("")
    w(md_table(["participant_id", "cell", "order", "ai_set", "included", "excluded_reason"],
               [[p["participant_id"], p["cell"], p["order"], p["ai_set"], p["included"],
                 p["excluded_reason"]] for p in participants]))
    w("")
    if excl:
        w("Excluded participants and reasons:")
        w("")
        for p in excl:
            extra = extras[p["participant_id"]]
            detail = ""
            if extra["incomplete"]:
                detail = f" (incomplete: {', '.join(extra['incomplete'])})"
            w(f"- {p['participant_id']}: {p['excluded_reason'].replace(';', ', ')}{detail}")
        w("")
    flagged = [(pid, e["flags"]) for pid, e in extras.items() if e["flags"]]
    if flagged:
        w("Flagged but not excluded (see EXCLUDE_VISION_NOT_OK in analyze.py):")
        w("")
        for pid, fl in flagged:
            w(f"- {pid}: {', '.join(fl)}")
        w("")
    w("Exclusion rules: imaging or radiology experience; no normal or corrected-to-normal vision "
      f"({'excluded' if EXCLUDE_VISION_NOT_OK else 'flag only'}); fewer than {MIN_ATTENTION_PASSED} of 3 "
      "attention checks passed; incomplete session; median time per pair below "
      f"{fmt(MIN_MEDIAN_PAIR_TIME_S)} s; debug-mode data.")
    w("")

    # 2. primary comparison
    w("## 2. Task load (NASA-TLX raw score)")
    w("")
    w("Raw TLX score = mean of the six subscales (0-100). "
      "Difference d = tlx_raw(AI-assisted) - tlx_raw(unassisted), per included participant.")
    w("")
    rows = []
    for cond in CONDITIONS:
        ds = describe([x["ai" if cond == "ai_assisted" else "un"] for x in paired])
        rows.append([CONDITION_LABEL[cond], ds["n"], fnum(ds["mean"]), fnum(ds["sd"]), fnum(ds["median"]),
                     fnum(ds["min"]), fnum(ds["max"])])
    ds = describe([x["d"] for x in paired])
    rows.append(["Difference d", ds["n"], fnum(ds["mean"]), fnum(ds["sd"]), fnum(ds["median"]),
                 fnum(ds["min"]), fnum(ds["max"])])
    w(md_table(["", "n", "Mean", "SD", "Median", "Min", "Max"], rows))
    w("")
    if paired:
        w(md_table(["participant_id", "order", "Unassisted", "AI-assisted", "d"],
                   [[x["pid"], x["order"], fnum(x["un"], 1), fnum(x["ai"], 1), fnum(x["d"], 1)] for x in paired]))
        w("")
    if n == 0:
        w("No included participant has task load scores for both conditions; nothing to compare.")
        w("")
    elif n < MIN_N_TESTS:
        w(f"Descriptives only: n = {n} is below {MIN_N_TESTS}. The Shapiro-Wilk test needs at least 3 "
          "values and a paired t-test with fewer than 3 participants has too few degrees of freedom "
          "to be meaningful.")
        w("")
    else:
        d = [x["d"] for x in paired]
        res = paired_tests(d, [x["ai"] for x in paired], [x["un"] for x in paired])
        trows = [["n", res["n"]], ["Mean d", fnum(res["mean"])], ["SD of d", fnum(res["sd"])]]
        lo, hi = res["ci"]
        trows.append([f"{int(round((1 - ALPHA) * 100))}% CI of mean d", f"[{fnum(lo)}, {fnum(hi)}]"])
        if res.get("zero_sd"):
            note = "not computable: all differences are identical (SD = 0)"
            trows += [["Shapiro-Wilk on d", note], ["Paired t-test (two-tailed)", note],
                      ["Cohen's dz", note]]
        else:
            if "shapiro" in res:
                sw, sp = res["shapiro"]
                trows.append(["Shapiro-Wilk on d", f"W = {fnum(sw, 3)}, {pstr(sp)}"])
            else:
                trows.append(["Shapiro-Wilk on d", res.get("shapiro_note", "n/a")])
            t, p, df = res["t"]
            trows.append(["Paired t-test (two-tailed)", f"t({df}) = {fnum(t, 3)}, {pstr(p)}"])
            trows.append(["Cohen's dz = mean(d) / SD(d)", fnum(res["dz"], 3)])
        if "wilcoxon" in res:
            ww, wp = res["wilcoxon"]
            zeros = res["n"] - res["n_nonzero"]
            extra = f" ({zeros} zero difference(s) dropped)" if zeros else ""
            trows.append(["Wilcoxon signed-rank", f"W = {fnum(ww, 1)}, {pstr(wp)}{extra}"])
        else:
            trows.append(["Wilcoxon signed-rank", res.get("wilcoxon_note", "n/a")])
        w(md_table(["Statistic", "Value"], trows))
        w("")
        if "t" in res and _finite(res["t"][1]):
            sig = "below" if res["t"][1] < ALPHA else "not below"
            w(f"The paired t-test p value is {sig} alpha = {fmt(ALPHA)}.")
            w("")

    # 3. order
    w("## 3. Order check")
    w("")
    w("Compares d between the two block orders. The Student t-test with pooled variance is the "
      "condition x order interaction of a 2 x 2 mixed ANOVA (F = t^2); the Welch t-test and the "
      "Mann-Whitney U test are given for reference.")
    w("")
    groups = {o: [x["d"] for x in paired if x["order"] == o] for o in ("unassisted_first", "ai_first")}
    w(md_table(["Order", "n", "Mean d", "SD d"],
               [[o, len(v), fnum(describe(v)["mean"]), fnum(describe(v)["sd"])] for o, v in groups.items()]))
    w("")
    g1, g2 = groups["unassisted_first"], groups["ai_first"]
    if min(len(g1), len(g2)) < MIN_N_PER_ORDER_GROUP:
        w(f"Descriptive only: each order group needs at least {MIN_N_PER_ORDER_GROUP} participants "
          f"(here {len(g1)} and {len(g2)}).")
    else:
        lines = []
        if np.std(g1) == 0 and np.std(g2) == 0:
            lines.append("- Student t-test (pooled variance): not computable (no variation within either group).")
            lines.append("- Welch t-test: not computable (no variation within either group).")
        else:
            df_pooled = len(g1) + len(g2) - 2
            t, p = quiet(stats.ttest_ind, g1, g2, equal_var=True)
            lines.append(f"- Student t-test (pooled variance, df = {df_pooled}): t = {fnum(t, 3)}, {pstr(p)}; "
                         f"equals the condition x order interaction, F(1, {df_pooled}) = {fnum(t * t if _finite(t) else None, 3)}")
            t_w, p_w = quiet(stats.ttest_ind, g1, g2, equal_var=False)
            lines.append(f"- Welch t-test: t = {fnum(t_w, 3)}, {pstr(p_w)}")
        try:
            u_stat, u_p = quiet(stats.mannwhitneyu, g1, g2, alternative="two-sided")
            if _finite(u_p):
                lines.append(f"- Mann-Whitney U: U = {fnum(u_stat, 1)}, {pstr(u_p)}")
            else:
                lines.append("- Mann-Whitney U: not computable (all values tied).")
        except Exception as exc:  # noqa: BLE001
            lines.append(f"- Mann-Whitney U: not computed ({exc})")
        w("\n".join(lines))
    w("")

    # 4. subscales
    w("## 4. Subscales")
    w("")
    sub_rows, pvals, tvals = [], [], []
    for k in TLX_KEYS:
        un = [to_float(x["u"][f"tlx_{k}"]) for x in paired]
        ai = [to_float(x["a"][f"tlx_{k}"]) for x in paired]
        ok = [(a, u) for a, u in zip(ai, un) if a is not None and u is not None]
        diff = [a - u for a, u in ok]
        t = p = None
        if len(ok) >= MIN_N_TESTS and np.std(diff) > 0:
            t, p = quiet(stats.ttest_rel, [a for a, _ in ok], [u for _, u in ok])
        tvals.append(t)
        pvals.append(p)
        sub_rows.append([TLX_LABEL[k] + f" (tlx_{k})", mean_sd([u for _, u in ok]), mean_sd([a for a, _ in ok]),
                         mean_sd(diff)])
    adj = holm(pvals)
    if n >= MIN_N_TESTS:
        for r, t, p, a in zip(sub_rows, tvals, pvals, adj):
            r += [fnum(t, 3), fp(p), fp(a)]
        w(md_table(["Subscale", "Unassisted mean (SD)", "AI-assisted mean (SD)", "Change mean (SD)",
                    "t", "p", "p (Holm)"], sub_rows))
        w("")
        w(f"Paired t-tests per subscale (df = {n - 1}), Holm correction over the "
          f"{sum(1 for p in pvals if _finite(p))} computable test(s). "
          "Performance is rated 0 = perfect, 100 = poor, so higher means worse rated performance.")
    else:
        w(md_table(["Subscale", "Unassisted mean (SD)", "AI-assisted mean (SD)", "Change mean (SD)"], sub_rows))
        w("")
        w(f"Descriptives only: paired tests need n >= {MIN_N_TESTS} (n = {n}).")
    w("")

    # 5. behaviour
    w("## 5. Behaviour")
    w("")
    inc_blocks = {c: [b for b in blk if b["condition"] == c] for c in CONDITIONS}

    def col(c, key):
        return [to_float(b[key]) for b in inc_blocks[c]]

    def ratio(c, num, den):
        out_ = []
        for b in inc_blocks[c]:
            a, t = to_float(b[num]), to_float(b[den])
            if a is not None and t:
                out_.append(100.0 * a / t)
        return out_

    beh = [
        ["Participants (n)", len(inc_blocks["unassisted"]), len(inc_blocks["ai_assisted"])],
        ["Hits per block", mean_sd(col("unassisted", "hits")), mean_sd(col("ai_assisted", "hits"))],
        ["Differences per block", mean_sd(col("unassisted", "total_diffs")), mean_sd(col("ai_assisted", "total_diffs"))],
        ["Hit rate (%)", mean_sd(ratio("unassisted", "hits", "total_diffs")),
         mean_sd(ratio("ai_assisted", "hits", "total_diffs"))],
        ["False alarms per block", mean_sd(col("unassisted", "false_alarms")),
         mean_sd(col("ai_assisted", "false_alarms"))],
        ["Mean time per pair (s)", mean_sd(col("unassisted", "mean_time_per_pair_s")),
         mean_sd(col("ai_assisted", "mean_time_per_pair_s"))],
        ["Timeouts per block", mean_sd(col("unassisted", "timeouts")), mean_sd(col("ai_assisted", "timeouts"))],
        ["Marks on unchanged objects rejected", "", mean_sd(col("ai_assisted", "false_marks_rejected"))],
        ["... of marks on unchanged objects shown", "", mean_sd(col("ai_assisted", "false_marks_total"))],
        ["... rejected (%)", "", mean_sd(ratio("ai_assisted", "false_marks_rejected", "false_marks_total"))],
        ["Unmarked differences found", "", mean_sd(col("ai_assisted", "ai_missed_found"))],
        ["... of unmarked differences", "", mean_sd(col("ai_assisted", "ai_missed_total"))],
        ["... found (%)", "", mean_sd(ratio("ai_assisted", "ai_missed_found", "ai_missed_total"))],
        ["Correct marks rejected", "", mean_sd(col("ai_assisted", "correct_marks_rejected"))],
        ["Time until last mark decision (% of pair time)", "", mean_sd(col("ai_assisted", "pct_time_on_marks"))],
    ]
    w(md_table(["Measure (mean (SD) over participants)", "Unassisted", "AI-assisted"], beh))
    w("")
    w("Hits in the AI-assisted block include accepted marks on true differences; false alarms include "
      "accepted marks on unchanged objects.")
    w("")

    # 6. trust
    w("## 6. Trust in the assistant")
    w("")
    w("trust_mean = mean of the 12 trust items after reverse-scoring items 1-5 (8 - x); range 1-7.")
    w("")
    trows, tdata = [], []
    for x in paired:
        a = x["a"]
        fmr = ratio_one(a, "false_marks_rejected", "false_marks_total")
        amf = ratio_one(a, "ai_missed_found", "ai_missed_total")
        cmr = to_float(a["correct_marks_rejected"])
        pct = to_float(a["pct_time_on_marks"])
        tdata.append((x["trust"], fmr, amf, cmr, pct))
        trows.append([x["pid"], fnum(x["trust"]), fnum(fmr, 1), fnum(amf, 1), fnum(cmr, 0), fnum(pct, 1)])
    measures = ["Marks on unchanged objects rejected (%)", "Unmarked differences found (%)",
                "Correct marks rejected", "Time until last mark decision (%)"]
    if trows:
        w(md_table(["participant_id", "trust_mean", measures[0], measures[1], measures[2], measures[3]], trows))
        w("")
    n_trust = sum(1 for t in tdata if _finite(t[0]))
    if n_trust == 0:
        w("No included participant with trust ratings.")
    elif n_trust < MIN_N_SPEARMAN:
        w(f"Correlations not computed: n = {n_trust} is below {MIN_N_SPEARMAN}; values are listed above.")
    else:
        srows = []
        for j, name in enumerate(measures, start=1):
            pairs_ = [(t[0], t[j]) for t in tdata if _finite(t[0]) and _finite(t[j])]
            if len(pairs_) < MIN_N_SPEARMAN:
                srows.append([name, len(pairs_), "n/a", "n/a (too few values)"])
                continue
            xs, ys = zip(*pairs_)
            if np.ptp(xs) == 0 or np.ptp(ys) == 0:
                srows.append([name, len(pairs_), "n/a", "n/a (no variation)"])
                continue
            rho, p_rho = quiet(stats.spearmanr, xs, ys)
            srows.append([name, len(pairs_), fnum(rho, 3), fp(p_rho)])
        w(md_table(["trust_mean vs", "n", "Spearman rho", "p"], srows))
    w("")

    # 7. mixed models
    w("## 7. Mixed-effects model")
    w("")
    if len(inc) < MIN_N_MIXED:
        w(f"Skipped: n = {len(inc)} included participants; the optional model "
          f"found ~ condition + (1|participant) + (1|pair) is only fitted with n >= {MIN_N_MIXED}.")
    else:
        w(mixed_model_section(inc_ids, extras, log))
    w("")

    # 8. log
    w("## 8. Processing notes")
    w("")
    if log.notes:
        w("Notes:")
        w("")
        for m in log.notes:
            w(f"- {m}")
        w("")
    if log.warnings:
        w("Warnings (data checks):")
        w("")
        for m in log.warnings:
            w(f"- {m}")
    else:
        w("No data-check warnings.")
    w("")
    return "\n".join(out), n


def ratio_one(b, num, den):
    a, t = to_float(b[num]), to_float(b[den])
    if a is None or not t:
        return None
    return 100.0 * a / t


def mixed_model_section(inc_ids, extras, log) -> str:
    try:
        from statsmodels.genmod.bayes_mixed_glm import BinomialBayesMixedGLM
    except ImportError:
        return "Skipped: statsmodels is not installed (pip install statsmodels)."
    recs = []
    for pid in inc_ids:
        for x in extras[pid]["pairs"]:
            if not x.diff_ids or x.events is None:
                continue
            found = x.found_ids()
            for did in x.diff_ids:
                recs.append({"participant_id": pid, "pair_id": f"{x.image_set}:{x.pair_id}",
                             "condition": x.condition, "found": 1 if did in found else 0})
    df = pd.DataFrame(recs)
    if df.empty or df["condition"].nunique() < 2 or df["found"].nunique() < 2:
        return "Skipped: not enough variation in the per-difference data."
    df["ai"] = (df["condition"] == "ai_assisted").astype(float)
    try:
        model = BinomialBayesMixedGLM.from_formula(
            "found ~ ai", {"participant": "0 + C(participant_id)", "pair": "0 + C(pair_id)"}, df)
        fit = quiet(model.fit_vb)
    except Exception as exc:  # noqa: BLE001
        log.warn(f"mixed-effects model failed: {exc}")
        return f"Model could not be fitted ({exc})."
    names = list(model.exog_names)
    rows = []
    for i, nm in enumerate(names):
        m, s = float(fit.fe_mean[i]), float(fit.fe_sd[i])
        rows.append([nm, fnum(m, 3), fnum(s, 3), f"[{fnum(m - 1.96 * s, 3)}, {fnum(m + 1.96 * s, 3)}]"])
    return ("Logistic mixed model for each true difference (found = 1), fitted with statsmodels "
            "BinomialBayesMixedGLM (variational Bayes); `ai` = AI-assisted block; random intercepts for "
            f"participant and pair; {len(df)} differences.\n\n" +
            md_table(["Term", "Posterior mean (log-odds)", "Posterior SD", "Approx. 95% interval"], rows))


# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------

def write_csv(path: Path, columns: list[str], rows: list[dict]) -> None:
    df = pd.DataFrame([[r.get(c, "") for c in columns] for r in rows], columns=columns, dtype=object)
    df.to_csv(path, index=False, lineterminator="\n")


def submission_time(src: Source):
    """When the session was submitted: session_end_local of the last session_end row,
    else the UTC stamp in a file name such as k7r4mzq2_20260302T130509Z.csv."""
    for r in reversed(src.rows):
        if task_of(r) == "session_end":
            t = parse_time(r.get("session_end_local"))
            if t is not None:
                return t
    m = re.search(r"_(\d{8}T\d{6})Z", src.path.name)
    if m:
        return datetime.strptime(m.group(1), "%Y%m%dT%H%M%S").replace(tzinfo=timezone.utc)
    return None


def submission_numbers(chosen: dict) -> dict:
    """Numbers 1, 2, 3, ... for complete sessions in the order they were submitted.
    Debug sessions are never numbered (also not with --include-debug), so adding them
    does not move anyone's number; neither are incomplete sessions or sessions
    without any time."""
    timed = []
    for pid, src in chosen.items():
        if src.debug or not src.complete:
            continue
        t = submission_time(src)
        if t is not None:
            timed.append((t, str(src.path), pid))
    timed.sort()
    return {pid: i + 1 for i, (_, _, pid) in enumerate(timed)}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Rebuild participant/block/click-log tables and results.md "
                                             "from raw task CSV files.")
    ap.add_argument("inputs", nargs="+", help="folder(s) or file(s) with raw CSV files (e.g. data/raw/)")
    ap.add_argument("--out", default="data/processed", help="output folder (default data/processed)")
    ap.add_argument("--include-debug", action="store_true",
                    help="do not exclude sessions recorded in debug mode")
    ap.add_argument("--quiet", action="store_true", help="print warnings and the summary only")
    args = ap.parse_args(argv)

    log = Log(quiet=args.quiet)
    out = Path(args.out)
    files = find_csv_files(args.inputs, out, log)
    if not files:
        print("No .csv files found in: " + ", ".join(args.inputs), file=sys.stderr)
        return 1
    sources = load_sources(files, log)
    chosen = choose_sessions(sources, log)

    numbers = submission_numbers(chosen)
    participants, blocks, clicks, extras = [], [], [], {}
    for pid in sorted(chosen, key=natural_key):
        p, b, c, e = build_participant(pid, chosen[pid], args.include_debug, log)
        p["submission_number"] = numbers.get(pid, "")
        participants.append(p)
        blocks.extend(b)
        clicks.extend(c)
        extras[pid] = e

    counts = Counter(max(e["n_pairs_per_block"].values()) for e in extras.values() if not e["incomplete"])
    if len(counts) > 1:
        log.warn("complete sessions differ in pairs per block: " +
                 ", ".join(f"{k} pairs: {v}" for k, v in sorted(counts.items())))

    for p in participants:
        if p["included"] == "no":
            print(f"excluded {p['participant_id']}: {p['excluded_reason']}")

    out.mkdir(parents=True, exist_ok=True)
    write_csv(out / "participant.csv", PARTICIPANT_COLUMNS, participants)
    write_csv(out / "block.csv", BLOCK_COLUMNS, blocks)
    write_csv(out / "clicklog.csv", CLICKLOG_COLUMNS, clicks)
    report, n = build_report(participants, blocks, extras, len(files), args.inputs, log)
    (out / "results.md").write_text(report, encoding="utf-8")

    n_inc = sum(1 for p in participants if p["included"] == "yes")
    print(f"{len(files)} file(s), {len(participants)} participant(s), {n_inc} included, "
          f"{n} in the task load comparison.")
    print(f"Wrote participant.csv, block.csv, clicklog.csv and results.md to {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

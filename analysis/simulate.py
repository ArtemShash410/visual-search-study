#!/usr/bin/env python3
"""Write simulated raw data files for the visual search task.

The files have the same layout as the CSV the browser task saves
(jsPsych 8 `DataCollection.csv()`), so the analysis pipeline can be tried
end to end before anyone takes part:

    python analysis/simulate.py --n 8 --seed 1 --out data/simulated
    python analysis/analyze.py data/simulated --out data/processed-sim

Image-pair truth and assistant marks come from analysis/fixtures/truth.json
(exported from the task code), so no browser or node is needed.

CSV style reproduced here (see JSON2CSV in jsPsych 8.5):
  * header = union of all keys in order of first appearance;
  * every cell, header included, is wrapped in double quotes, inner quotes doubled;
  * every line, the last one included, ends with CRLF;
  * a key that a row does not have is an empty cell;
  * objects and arrays are JSON (no spaces), numbers use JavaScript formatting
    (5 not 5.0), booleans are true/false. No cell is ever the text "null".

Rounding: values that the browser rounds with `Math.round(x * 10**k) / 10**k`
(tlx_raw, trust_mean, session_minutes) are rounded half up here as well
(`js_round`). Python's built-in round() rounds halves to even and is not used
for any of these values, nor for the per-block mark counts.

Simulated participants are random but reproducible for a given --seed.
With --edge-cases on (default when --n >= 6) the set also contains: one
participant with imaging experience who also reports no normal vision, one
who fails two of the three attention checks, one who fails a single check
(still included), one incomplete session (stops during block 2), an extra
debug-mode session and a second copy of one participant's file. With
--n >= 10 one participant also rushes through the pairs.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_FIXTURE = HERE / "fixtures" / "truth.json"

EXPERIMENT_VERSION = "0.1.0"
TOLERANCE_PX = 40
IMG_W, IMG_H = 480, 360
INTER_PAIR_MS = 800
DEBUG_PAIR_TIME_LIMIT_S = 10

# Session settings per number of pairs per block (mirrors the config profiles).
PROFILES = {
    4: {"name": "short15", "pair_s": 40, "practice_s": 30, "break_s": 20},
    6: {"name": "pilot30", "pair_s": 60, "practice_s": 60, "break_s": 60},
    12: {"name": "full40", "pair_s": 60, "practice_s": 60, "break_s": 60},
}
DEFAULT_PROFILE = {"name": "custom", "pair_s": 60, "practice_s": 60, "break_s": 60}

CELLS = {
    1: ("unassisted_first", "A"),
    2: ("unassisted_first", "B"),
    3: ("ai_first", "A"),
    4: ("ai_first", "B"),
}

PLUGIN_VERSION = {
    "html-button-response": "2.1.0",
    "survey-html-form": "2.1.0",
    "fullscreen": "2.1.0",
    "instructions": "2.1.0",
    "call-function": "2.1.0",
    "spot-diff": "1.0.0",
    "tlx": "1.0.0",
}

USER_AGENTS = [
    "Chrome 131 / Windows",
    "Chrome 131 / macOS",
    "Firefox 133 / Windows",
    "Safari 18 / macOS",
    "Edge 131 / Windows",
    "Firefox 133 / Linux",
]
SCREENS = [(1920, 1080), (1536, 864), (1440, 900), (1366, 768), (2560, 1440), (1280, 800)]

# Probability of noticing a difference while searching, and mean search time (s).
P_DETECT = {"easy": 0.95, "medium": 0.82, "hard": 0.62}
MEAN_FIND_S = {"easy": 4.0, "medium": 6.5, "hard": 9.0}
DIFFICULTY_RANK = {"easy": 0, "medium": 1, "hard": 2}

TLX_KEYS = ("md", "pd", "td", "pf", "ef", "fr")
# How strongly the assisted condition moves each subscale (relative weight).
TLX_COND_WEIGHT = {"md": 1.1, "pd": 0.3, "td": 0.6, "pf": 0.5, "ef": 1.0, "fr": 1.0}


# --------------------------------------------------------------------------
# JavaScript-compatible formatting
# --------------------------------------------------------------------------

class _Undefined:
    """A key that exists with the value `undefined` (an empty CSV cell)."""

    def __repr__(self) -> str:  # pragma: no cover
        return "undefined"


UNDEFINED = _Undefined()


def js_round(x: float, decimals: int = 0) -> float:
    """Math.round(x * 10**decimals) / 10**decimals, i.e. halves go up."""
    f = 10 ** decimals
    v = x * f
    r = math.floor(v)
    if v - r >= 0.5:
        r += 1
    return r / f if decimals else float(r)


def js_number(v) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    v = float(v)
    if math.isnan(v):
        return "NaN"
    if math.isinf(v):
        return "Infinity" if v > 0 else "-Infinity"
    if v.is_integer() and abs(v) < 1e21:
        return str(int(v))
    return repr(v)


def js_json(v) -> str:
    """JSON.stringify without spacing."""
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        if isinstance(v, float) and not math.isfinite(v):
            return "null"
        return js_number(v)
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, dict):
        parts = []
        for k, val in v.items():
            if val is UNDEFINED:
                continue
            parts.append(json.dumps(str(k), ensure_ascii=False) + ":" + js_json(val))
        return "{" + ",".join(parts) + "}"
    if isinstance(v, (list, tuple)):
        return "[" + ",".join("null" if x is UNDEFINED else js_json(x) for x in v) + "]"
    raise TypeError(f"cannot serialise {type(v).__name__}")


def js_cell(v) -> str:
    if v is UNDEFINED:
        s = ""
    elif v is None:
        s = "null"  # what jsPsych would write; the simulator never stores None
    elif isinstance(v, (dict, list, tuple)):
        s = js_json(v)
    elif isinstance(v, (bool, int, float)):
        s = js_number(v)
    else:
        s = str(v)
    return '"' + s.replace('"', '""') + '"'


def to_jspsych_csv(rows: list[dict]) -> str:
    columns: list[str] = []
    seen = set()
    for row in rows:
        for key in row:
            if key not in seen:
                seen.add(key)
                columns.append(key)
    out = [",".join('"' + c.replace('"', '""') + '"' for c in columns)]
    for row in rows:
        out.append(",".join(js_cell(row[c]) if c in row else '""' for c in columns))
    return "".join(line + "\r\n" for line in out)


# --------------------------------------------------------------------------
# Fixture
# --------------------------------------------------------------------------

def mark_counts(n_pairs: int) -> int:
    """Per-block count of unmarked differences (= marks on unchanged objects):
    5 per 12 pairs, rounded half up like JavaScript Math.round."""
    return (10 * n_pairs + 12) // 24


def load_fixture(path: Path, n_pairs: int) -> dict:
    try:
        with open(path, encoding="utf-8") as fh:
            fx = json.load(fh)
    except FileNotFoundError:
        sys.exit(f"Fixture not found: {path}\n"
                 "Generate it with `node tests/export-truth.js` or pass --fixture.")
    except json.JSONDecodeError as exc:
        sys.exit(f"Fixture is not valid JSON: {path}: {exc}")

    sets = fx.get("sets", {})
    pairs = {}
    for name in ("A", "B", "practice"):
        if name not in sets:
            sys.exit(f"Fixture has no set '{name}'.")
        plist = sets[name]["pairs"] if isinstance(sets[name], dict) else sets[name]
        pairs[name] = plist
    for name in ("A", "B"):
        if len(pairs[name]) < n_pairs:
            sys.exit(f"Fixture set {name} has {len(pairs[name])} pairs; --n-pairs {n_pairs} needs more.")
    if len(pairs["practice"]) < 2:
        sys.exit("Fixture needs 2 practice pairs.")

    schedules = {}
    for name in ("A", "B"):
        by_n = fx.get("schedules", {}).get(name, {})
        sched = by_n.get(str(n_pairs), by_n.get(n_pairs))
        if sched is None:
            avail = ", ".join(sorted(str(k) for k in by_n)) or "none"
            sys.exit(f"Fixture has no mark list for set {name} with {n_pairs} pairs "
                     f"(available: {avail}).")
        if isinstance(sched, dict):
            sched = sched.get("per_pair", sched.get("pairs"))
        if len(sched) < n_pairs:
            sys.exit(f"Fixture mark list for set {name} is too short.")
        sched = sched[:n_pairs]
        for entry, pair in zip(sched, pairs[name]):
            if entry["pair_id"] != pair["pair_id"]:
                sys.exit(f"Fixture order mismatch: {entry['pair_id']} vs {pair['pair_id']}")
        expected = mark_counts(n_pairs)
        n_missed = sum(len(e.get("missed", [])) for e in sched)
        n_false = sum(1 for e in sched for m in e["marks"] if not m.get("is_correct"))
        if n_missed != expected or n_false != expected:
            print(f"note: fixture set {name}, {n_pairs} pairs: {n_missed} unmarked differences and "
                  f"{n_false} marks on unchanged objects (expected {expected} each)", file=sys.stderr)
        schedules[name] = sched

    practice_sched = fx.get("practice_schedule")
    if isinstance(practice_sched, dict):
        practice_sched = practice_sched.get("per_pair", [practice_sched])
    if not practice_sched:
        p2 = pairs["practice"][1]
        practice_sched = [{
            "pair_id": p2["pair_id"],
            "marks": [{"mark_id": f"M{i + 1}", "x": d["x"], "y": d["y"], "is_correct": 1,
                       "diff_id": d["diff_id"]} for i, d in enumerate(p2["diffs"])],
            "missed": [],
        }]
    return {"pairs": pairs, "schedules": schedules, "practice_schedule": practice_sched[0],
            "is_stub": bool(fx.get("stub"))}


# --------------------------------------------------------------------------
# One pair: event stream following the task's click rules
# --------------------------------------------------------------------------

def _dist(ax, ay, bx, by) -> float:
    return math.hypot(ax - bx, ay - by)


def _clip(v, lo, hi):
    return max(lo, min(hi, v))


class PairState:
    def __init__(self, diffs, marks, tol):
        self.diffs = diffs
        self.marks = marks
        self.tol = tol
        self.found: set[str] = set()
        self.decided: dict[str, str] = {}

    def classify(self, x, y):
        """Apply the task's click precedence to a click on the current image."""
        def nearest(items):
            best, bd = None, None
            for it in items:
                d = _dist(x, y, it["x"], it["y"])
                if d <= self.tol and (bd is None or d < bd):
                    best, bd = it, d
            return best

        m = nearest([m for m in self.marks if m["mark_id"] not in self.decided])
        if m:
            return "mark_open", m
        m = nearest([m for m in self.marks if m["mark_id"] in self.decided])
        if m:
            return "click_decided_mark", m
        d = nearest([d for d in self.diffs if d["diff_id"] not in self.found])
        if d:
            return "hit", d
        d = nearest([d for d in self.diffs if d["diff_id"] in self.found])
        if d:
            return "repeat", d
        return "false_alarm", None


def _event(t, event, x=None, y=None, mark_id=None, mark_correct=None, diff_id=None, outcome="none"):
    return {"t_ms": int(t), "event": event, "x": x, "y": y, "mark_id": mark_id,
            "mark_correct": mark_correct, "diff_id": diff_id, "outcome": outcome}


def _jitter_near(rng, x, y, max_r):
    for _ in range(50):
        dx, dy = rng.gauss(0, max_r / 2.2), rng.gauss(0, max_r / 2.2)
        if math.hypot(dx, dy) <= max_r:
            return int(_clip(round(x + dx), 1, IMG_W - 1)), int(_clip(round(y + dy), 1, IMG_H - 1))
    return int(x), int(y)


def _empty_spot(rng, diffs, marks, tol):
    for _ in range(300):
        x, y = rng.randint(12, IMG_W - 12), rng.randint(12, IMG_H - 12)
        if all(_dist(x, y, d["x"], d["y"]) > tol + 4 for d in diffs) and \
           all(_dist(x, y, m["x"], m["y"]) > tol + 4 for m in marks):
            return x, y
    return None


def simulate_pair(rng, pair, sched, condition, limit_s, tr, tol=TOLERANCE_PX, skip=False):
    """Return (events, summary dict) for one pair."""
    diffs = [dict(d) for d in pair["diffs"]]
    assisted = condition == "ai_assisted"
    marks = [dict(m) for m in sched["marks"]] if (assisted and sched) else []
    missed = list(sched.get("missed", [])) if (assisted and sched) else []
    limit_ms = limit_s * 1000
    speed = tr["speed"]
    st = PairState(diffs, marks, tol)

    # planned actions: (time_ms, order, kind, payload)
    plan = []
    seq = 0

    def add(t, kind, payload):
        nonlocal seq
        plan.append((float(t), seq, kind, payload))
        seq += 1

    rushing = tr["role"] == "speeder" or skip
    review_end = 0.0
    intervals = []
    late = False
    if marks:
        late = (not rushing) and rng.random() < 0.2
        t = (rng.uniform(4, 12) if late else rng.uniform(0.8, 2.5)) * 1000 * speed
        if rushing:
            t = rng.uniform(0.4, 1.0) * 1000
        order = marks[:]
        if rng.random() < 0.5:
            order.sort(key=lambda m: (m["x"], m["y"]))
        else:
            rng.shuffle(order)
        for m in order:
            if rushing:
                delay = rng.uniform(250, 600)
                accept = True
            elif m.get("is_correct"):
                delay = rng.uniform(600, 2200) * speed
                accept = rng.random() < tr["p_accept_correct"]
            else:
                delay = rng.uniform(1200, 4000) * speed
                accept = rng.random() >= tr["p_reject_false"]
            add(t, "open", m)
            add(t + delay, "decide", (m, accept))
            intervals.append((t, t + delay))
            t = t + delay + (rng.uniform(150, 400) if rushing else rng.uniform(300, 1500) * speed)
        review_end = t

    # free search for differences without a mark
    targets = [d for d in diffs if not any(m.get("diff_id") == d["diff_id"] for m in marks)]
    if rushing:
        t = rng.uniform(1.0, 2.0) * 1000 if not marks else review_end
        for d in sorted(targets, key=lambda d: DIFFICULTY_RANK.get(d.get("difficulty"), 1)):
            if d.get("difficulty") == "easy" and rng.random() < 0.5:
                t += rng.uniform(800, 2000)
                add(t, "free", ("hit", d))
    else:
        if marks:
            # search for unmarked differences before or after checking the marks
            t = rng.uniform(0.8, 2.0) * 1000 if late else review_end
            factor = tr["vigilance"]
        else:
            t = rng.uniform(1.0, 2.5) * 1000 * speed
            factor = 1.0
        order = sorted(targets, key=lambda d: DIFFICULTY_RANK.get(d.get("difficulty"), 1) + rng.uniform(-0.8, 0.8))
        for d in order:
            diff = d.get("difficulty", "medium")
            mean_s = MEAN_FIND_S.get(diff, 5.5) * speed
            t += (rng.expovariate(1.0 / mean_s) + 0.8) * 1000
            p = _clip(P_DETECT.get(diff, 0.8) * tr["skill"] * factor, 0.02, 0.99)
            if rng.random() < p:
                add(t, "free", ("hit", d))
                if rng.random() < 0.12:
                    add(t + rng.uniform(800, 5000), "free", ("repeat", d))

        # clicks on empty places
        n_fa = 0
        lam = tr["fa_rate"] * (limit_s / 40)
        acc = rng.expovariate(1.0) if lam > 0 else math.inf
        while acc < lam:
            n_fa += 1
            acc += rng.expovariate(1.0)
        for _ in range(n_fa):
            add(rng.uniform(1500, limit_ms * 0.97), "free", ("fa", None))
        if marks and rng.random() < 0.08:
            m = rng.choice(marks)
            add(review_end + rng.uniform(500, 4000), "free", ("decided", m))

    # free clicks never fall while an accept/reject popup is open
    shifted = []
    for (t, s, kind, payload) in plan:
        if kind == "free":
            moved = True
            while moved:
                moved = False
                for a, b in intervals:
                    if a <= t <= b:
                        t = b + rng.uniform(250, 700)
                        moved = True
        shifted.append((t, s, kind, payload))
    plan = sorted(shifted, key=lambda p: (p[0], p[1]))

    events = [_event(0, "pair_onset")]
    last_t = 0
    n_accepted_false = 0
    open_mark = None
    finished_at = None

    def believed():
        return len(st.found) + n_accepted_false

    for (t, _s, kind, payload) in plan:
        t = int(round(t))
        if t <= last_t:
            t = last_t + 1
        if t >= limit_ms:
            break
        if kind == "open":
            m = payload
            if m["mark_id"] in st.decided:
                continue
            events.append(_event(t, "mark_open", m["x"], m["y"], m["mark_id"], 1 if m.get("is_correct") else 0,
                                 m.get("diff_id") if m.get("is_correct") else None))
            open_mark = m["mark_id"]
        elif kind == "decide":
            m, accept = payload
            if open_mark != m["mark_id"]:
                continue
            correct = 1 if m.get("is_correct") else 0
            did = m.get("diff_id") if correct else None
            if accept:
                if correct:
                    outcome = "hit"
                    st.found.add(did)
                else:
                    outcome = "false_alarm"
                    n_accepted_false += 1
                ev = "mark_accept"
            else:
                outcome = "correct_mark_rejected" if correct else "correct_rejection"
                ev = "mark_reject"
            st.decided[m["mark_id"]] = "accepted" if accept else "rejected"
            events.append(_event(t, ev, m["x"], m["y"], m["mark_id"], correct, did, outcome))
            open_mark = None
        else:
            intent, target = payload
            if intent == "hit":
                x, y = _jitter_near(rng, target["x"], target["y"], 14)
            elif intent == "repeat":
                x, y = _jitter_near(rng, target["x"], target["y"], 12)
            elif intent == "decided":
                x, y = _jitter_near(rng, target["x"], target["y"], 8)
            else:
                spot = _empty_spot(rng, diffs, marks, tol)
                if spot is None:
                    continue
                x, y = spot
            kind2, obj = st.classify(x, y)
            if kind2 == "mark_open":
                continue  # would open a popup; not part of this plan
            if kind2 == "click_decided_mark":
                events.append(_event(t, "click_decided_mark", x, y, obj["mark_id"],
                                     1 if obj.get("is_correct") else 0,
                                     obj.get("diff_id") if obj.get("is_correct") else None))
            elif kind2 == "hit":
                st.found.add(obj["diff_id"])
                events.append(_event(t, "click_free", x, y, None, None, obj["diff_id"], "hit"))
            elif kind2 == "repeat":
                events.append(_event(t, "repeat", x, y, None, None, obj["diff_id"], "none"))
            else:
                events.append(_event(t, "click_free", x, y, None, None, None, "false_alarm"))
        last_t = t
        if len(st.decided) == len(marks) and believed() >= len(diffs):
            finished_at = last_t + (rng.uniform(300, 900) if rushing else rng.uniform(500, 2200) * speed)
            break

    all_decided = len(st.decided) == len(marks)
    if finished_at is None and all_decided:
        if rushing:
            finished_at = last_t + rng.uniform(300, 1000)
        elif rng.random() < tr["giveup"]:
            finished_at = max(last_t + rng.uniform(2000, 6000), limit_ms * rng.uniform(0.5, 0.9))
    if skip:
        end_reason, duration = "skip", int(max(last_t + 300, rng.uniform(1500, 4000)))
        duration = min(duration, limit_ms - 1)
        events.append(_event(duration, "pair_done"))
    elif finished_at is not None and finished_at < limit_ms:
        end_reason, duration = "done", int(round(finished_at))
        if duration <= last_t:
            duration = last_t + 1
        events.append(_event(duration, "pair_done"))
    else:
        end_reason, duration = "timeout", limit_ms + rng.randint(2, 30)
        events.append(_event(duration, "pair_timeout"))

    decisions = [e["t_ms"] for e in events if e["event"] in ("mark_accept", "mark_reject")]
    summary = {
        "end_reason": end_reason,
        "duration_ms": duration,
        "n_hits": sum(1 for e in events if e["outcome"] == "hit"),
        "n_false_alarms": sum(1 for e in events if e["outcome"] == "false_alarm"),
        "n_marks": len(marks),
        "n_marks_decided": len(st.decided),
        "n_marks_undecided": len(marks) - len(st.decided),
        "undecided_mark_ids": [m["mark_id"] for m in marks if m["mark_id"] not in st.decided],
        "t_last_mark_decision_ms": max(decisions) if decisions else None,
        "marks": [{"mark_id": m["mark_id"], "x": m["x"], "y": m["y"],
                   "is_correct": 1 if m.get("is_correct") else 0,
                   "diff_id": m.get("diff_id") if m.get("is_correct") else None} for m in marks],
        "missed_ids": missed,
    }
    return events, summary


# --------------------------------------------------------------------------
# A whole session
# --------------------------------------------------------------------------

class Session:
    """Collects trial rows the way jsPsych assembles them."""

    def __init__(self, props: dict):
        self.props = props
        self.rows: list[dict] = []
        self.t = 0.0
        self.index = 0

    def trial(self, data: dict, result: dict, trial_type: str, rt_ms: float | None = None,
              on_finish: dict | None = None, overhead_ms: float = 120.0, gap_ms: float = 0.0):
        # rt_ms: time spent on the trial; defaults to the trial's own rt
        spent = rt_ms if rt_ms is not None else (result.get("rt") or 0)
        self.t += overhead_ms + spent
        row = dict(data)
        for k, v in result.items():
            row[k] = v
        row["trial_type"] = trial_type
        row["trial_index"] = self.index
        row["plugin_version"] = PLUGIN_VERSION[trial_type]
        row["time_elapsed"] = int(round(self.t))
        for k, v in self.props.items():
            row[k] = v
        for k, v in (on_finish or {}).items():
            row[k] = v
        self.rows.append(row)
        self.index += 1
        self.t += gap_ms
        return row


def _tlx_step(v: float) -> int:
    return int(_clip(js_round(v / 5.0) * 5, 0, 100))


def _iso_local(dt: datetime) -> str:
    return dt.isoformat(timespec="seconds")


def make_traits(rng, role):
    trust = _clip(rng.gauss(4.6, 0.9), 1.5, 6.8)
    tr = {
        "role": role,
        "skill": _clip(rng.gauss(1.0, 0.1), 0.7, 1.2),
        "speed": rng.uniform(0.8, 1.3),
        "fa_rate": rng.uniform(0.15, 0.7),
        "giveup": rng.uniform(0.15, 0.5),
        "trust": trust,
        "p_accept_correct": _clip(0.95 + 0.02 * (trust - 4.5) + rng.gauss(0, 0.02), 0.8, 0.995),
        "p_reject_false": _clip(0.75 - 0.15 * (trust - 4.5) + rng.gauss(0, 0.08), 0.25, 0.97),
        "vigilance": _clip(1.0 - 0.07 * (trust - 4.5) + rng.gauss(0, 0.05), 0.6, 1.1),
        "tlx_base": {
            "md": rng.gauss(55, 12), "pd": rng.gauss(15, 10), "td": rng.gauss(50, 14),
            "pf": rng.gauss(32, 12), "ef": rng.gauss(55, 12), "fr": rng.gauss(30, 14),
        },
        "tlx_assist": rng.gauss(5.0, 6.0),
        "tlx_block2": rng.gauss(-2.0, 3.0),
    }
    if role == "speeder":
        tr["speed"] = 0.5
    return tr


def simulate_participant(rng, fx, pid, cell, n_pairs, role="regular", debug=False,
                         start_local=None, cell_source="url"):
    prof = dict(PROFILES.get(n_pairs, DEFAULT_PROFILE))
    pair_s, practice_s, break_s = prof["pair_s"], prof["practice_s"], prof["break_s"]
    if debug:
        pair_s = practice_s = DEBUG_PAIR_TIME_LIMIT_S
    order, ai_set = CELLS[cell]
    other_set = "B" if ai_set == "A" else "A"
    tr = make_traits(rng, role)
    screen_w, screen_h = rng.choice(SCREENS)
    ua = rng.choice(USER_AGENTS)

    props = {
        "participant_id": pid, "pid_source": "url", "cell": cell, "cell_source": cell_source,
        "order": order, "ai_set": ai_set, "debug": 1 if debug else 0,
        "experiment_version": EXPERIMENT_VERSION, "profile": prof["name"],
        "start_time_local": _iso_local(start_local), "user_agent_short": ua,
    }
    # the task removes html-button-response stimuli and undefined values from the data
    vw, vh = screen_w - rng.choice((0, 0, 40, 120)), screen_h - rng.choice((80, 110, 140))
    img_w = int(min((vw - 80) / 2, (vh - 220) * 480 / 360, 780))
    view = {"viewport_w": vw, "viewport_h": vh, "img_w_px": img_w}
    s = Session(props)
    fs_total = 0
    blur_total = 0

    def human(lo, hi):
        return int(rng.uniform(lo, hi) * (0.15 if debug else 1.0))

    # 1 consent
    s.trial({"task": "consent", "block_number": 0},
            {"rt": human(40000, 90000), "response": 0},
            "html-button-response", None, {"consent": 1})
    # 2 fullscreen
    s.trial({"task": "fullscreen", "block_number": 0}, {"success": True, "rt": human(1500, 5000)},
            "fullscreen", None)

    # 3 background + first attention check
    age = rng.randint(20, 38)
    gender = rng.choice(["woman", "man", "woman", "man", "non-binary", "prefer_not"])
    vision_ok = 0 if role == "imaging_vision" else 1
    imaging = 1 if role == "imaging_vision" else 0
    puzzle = rng.randint(1, 5)
    ai_use = rng.randint(1, 5)
    attn1 = "sometimes" if role == "attention" else "rarely"
    s.trial({"task": "background", "block_number": 0},
            {"rt": human(40000, 75000),
             "response": {"age": str(age), "gender": gender, "vision_ok": "yes" if vision_ok else "no",
                          "imaging_experience": "yes" if imaging else "no",
                          "puzzle_experience": str(puzzle), "ai_tool_use": str(ai_use), "attn1": attn1}},
            "survey-html-form", None,
            {"age": age, "gender": gender, "vision_ok": vision_ok, "imaging_experience": imaging,
             "puzzle_experience": puzzle, "ai_tool_use": ai_use, "attn1_response": attn1,
             "attn1_passed": 1 if attn1 == "rarely" else 0,
             **({"excluded_reason": "imaging_experience;vision_not_ok"} if role == "imaging_vision" else {})})

    # 4 tutorial + quiz (repeated until all answers are right)
    attempts = 1 if rng.random() < 0.75 else 2
    for a in range(1, attempts + 1):
        pages = [human(12000, 28000) for _ in range(3)]
        s.trial({"task": "tutorial", "block_number": 0},
                {"view_history": [{"page_index": i, "viewing_time": v} for i, v in enumerate(pages)],
                 "rt": sum(pages)}, "instructions", None)
        ok = a == attempts
        answers = {"q1": "b", "q2": "a" if ok else "c", "q3": "c"}
        s.trial({"task": "quiz", "block_number": 0}, {"rt": human(12000, 30000), "response": answers},
                "survey-html-form", None,
                {"quiz_attempt": a, "quiz_correct": 1 if ok else 0, "quiz_answers": answers})

    # 5 practice
    s.trial({"task": "practice_intro", "block_number": 0},
            {"rt": human(3000, 9000), "response": 0},
            "html-button-response", None)
    p_pairs = fx["pairs"]["practice"]
    for i, (cond, sched) in enumerate((("unassisted", None), ("ai_assisted", fx["practice_schedule"]))):
        pair = p_pairs[i]
        events, sm = simulate_pair(rng, pair, sched, cond, practice_s, tr, skip=debug and rng.random() < 0.5)
        feedback_ms = human(3000, 9000)
        result = _pair_result(pair, "practice", cond, i + 1, practice_s, events, sm, screen_w, screen_h,
                              view, feedback_ms)
        # rt counts the pair only; the feedback screen adds its own time
        s.trial({"task": "practice_pair", "block_number": 0, "condition": cond, "image_set": "practice"},
                result, "spot-diff", sm["duration_ms"] + feedback_ms, gap_ms=INTER_PAIR_MS)

    blocks = [("unassisted", other_set), ("ai_assisted", ai_set)]
    if order == "ai_first":
        blocks.reverse()

    n_main_pairs = 0
    for b, (cond, iset) in enumerate(blocks, start=1):
        tags = {"block_number": b, "condition": cond, "image_set": iset}
        s.trial({"task": "block_intro", **tags},
                {"rt": human(4000, 10000), "response": 0},
                "html-button-response", None)
        stop_after = None
        if role == "incomplete" and b == 2:
            stop_after = max(0, min(2, n_pairs - 1))
        pairs = fx["pairs"][iset][:n_pairs]
        sched = fx["schedules"][iset] if cond == "ai_assisted" else [None] * n_pairs
        for k in range(n_pairs):
            if stop_after is not None and k >= stop_after:
                return s.rows, tr
            pair = pairs[k]
            skip = debug and rng.random() < 0.4
            events, sm = simulate_pair(rng, pair, sched[k], cond, pair_s, tr, skip=skip)
            result = _pair_result(pair, iset, cond, k + 1, pair_s, events, sm, screen_w, screen_h, view, None)
            s.trial({"task": "pair", **tags}, result, "spot-diff", sm["duration_ms"], gap_ms=INTER_PAIR_MS)
            n_main_pairs += 1
        fs = 1 if rng.random() < 0.1 else 0
        blur = 1 if rng.random() < 0.15 else 0
        fs_total += fs
        blur_total += blur
        s.trial({"task": "block_summary", **tags}, {}, "call-function", 0,
                {"screen_w": screen_w, "screen_h": screen_h, "fullscreen_exits": fs, "focus_losses": blur,
                 "fullscreen_exits_total": fs_total, "focus_losses_total": blur_total}, overhead_ms=5)

        # task load ratings for the block just completed
        vals = {}
        for key in TLX_KEYS:
            v = tr["tlx_base"][key] + rng.gauss(0, 6)
            if cond == "ai_assisted":
                v += tr["tlx_assist"] * TLX_COND_WEIGHT[key]
            if b == 2:
                v += tr["tlx_block2"]
            if role == "speeder":
                v -= 20
            vals[key] = _tlx_step(v)
        raw = js_round(sum(vals.values()) / 6, 1)
        res = {f"tlx_{k}": vals[k] for k in TLX_KEYS}
        res["tlx_raw"] = raw
        res["rt"] = human(45000, 85000)
        s.trial({"task": "tlx", **tags}, res, "tlx", None)

        if b == 1:
            a2 = 3 if role == "attention" else 1
            s.trial({"task": "attn2", "block_number": 1, "condition": cond},
                    {"rt": human(4000, 12000), "response": {"attn2": str(a2)}},
                    "survey-html-form", None, {"attn2_response": a2, "attn2_passed": 1 if a2 == 1 else 0})
            s.trial({"task": "break", "block_number": 1, "condition": cond},
                    {"rt": (break_s * 1000 + human(500, 4000)) if not debug else human(800, 3000),
                     "response": 0},
                    "html-button-response", None)

    # trust questionnaire (+ third attention check after item 7)
    items = {}
    for i in range(1, 13):
        if i <= 5:
            v = 8 - tr["trust"] + rng.gauss(0, 0.8)
        elif i <= 11:
            v = tr["trust"] + rng.gauss(0, 0.7)
        else:
            v = rng.gauss(3.5, 1.3)
        items[i] = int(_clip(js_round(v), 1, 7))
    a3 = 5 if role == "one_check_failed" else 4
    response = {}
    for i in range(1, 13):
        response[f"trust_{i}"] = str(items[i])
        if i == 7:
            response["attn3"] = str(a3)
    scored = [(8 - items[i]) if i <= 5 else items[i] for i in range(1, 13)]
    trust_mean = js_round(sum(scored) / 12, 2)
    fin = {f"trust_{i}": items[i] for i in range(1, 13)}
    fin.update({"attn3_response": a3, "attn3_passed": 1 if a3 == 4 else 0, "trust_mean": trust_mean})
    s.trial({"task": "trust", "block_number": 0}, {"rt": human(60000, 110000), "response": response},
            "survey-html-form", None, fin)

    # session end (just before saving)
    s.t += 30
    end_local = start_local + timedelta(milliseconds=s.t)
    minutes = js_round(s.t / 60000, 2)
    s.trial({"task": "session_end", "block_number": 0}, {}, "call-function", 0,
            {"session_end_local": _iso_local(end_local), "session_minutes": minutes,
             "n_pair_trials": n_main_pairs, "complete": 1,
             "fullscreen_exits_total": fs_total, "focus_losses_total": blur_total}, overhead_ms=0)
    return s.rows, tr


def _pair_result(pair, image_set, condition, pair_index, limit_s, events, sm, screen_w, screen_h, view,
                 feedback_ms):
    res = {
        "pair_id": pair["pair_id"],
        "pair_index": pair_index,
        "image_set": image_set,
        "condition": condition,
        "end_reason": sm["end_reason"],
        "duration_ms": sm["duration_ms"],
        "rt": sm["duration_ms"],
        "time_limit_s": limit_s,
        "tolerance_px": TOLERANCE_PX,
        "n_hits": sm["n_hits"],
        "n_false_alarms": sm["n_false_alarms"],
        "n_marks": sm["n_marks"],
        "n_marks_decided": sm["n_marks_decided"],
        "n_marks_undecided": sm["n_marks_undecided"],
        "undecided_mark_ids": sm["undecided_mark_ids"],
    }
    if sm["t_last_mark_decision_ms"] is not None:
        res["t_last_mark_decision_ms"] = sm["t_last_mark_decision_ms"]
    res["events"] = events
    res["truth"] = {"pair_id": pair["pair_id"],
                    "diffs": [{"diff_id": d["diff_id"], "type": d["type"], "x": d["x"], "y": d["y"]}
                              for d in pair["diffs"]]}
    res["marks"] = sm["marks"]
    res["missed_ids"] = sm["missed_ids"]
    res["screen_w"] = screen_w
    res["screen_h"] = screen_h
    res.update(view)
    if feedback_ms is not None and sm["end_reason"] != "skip":
        res["feedback_ms"] = feedback_ms
    return res


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def assign_roles(n: int, edge_cases: bool) -> list[str]:
    roles = ["regular"] * n
    if not edge_cases:
        return roles
    special = ["incomplete", "attention", "imaging_vision"]
    if n >= 10:
        special.append("speeder")
    for k, role in enumerate(special[:n]):
        roles[n - 1 - k] = role
    if n >= 5 and roles[1] == "regular":
        roles[1] = "one_check_failed"
    return roles


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Write simulated raw data files for the visual search task.")
    ap.add_argument("--n", type=int, default=8, help="number of simulated participants (default 8)")
    ap.add_argument("--seed", type=int, default=1, help="random seed (default 1)")
    ap.add_argument("--out", default="data/simulated", help="output folder (default data/simulated)")
    ap.add_argument("--n-pairs", type=int, default=4, help="pairs per block (default 4; also 6 or 12)")
    ap.add_argument("--cells", default="1,2,3,4", help="cells to cycle through (default 1,2,3,4)")
    ap.add_argument("--fixture", default=str(DEFAULT_FIXTURE),
                    help="image-pair truth and marks (default analysis/fixtures/truth.json)")
    ap.add_argument("--edge-cases", choices=("auto", "on", "off"), default="auto",
                    help="add the special cases listed in the module docstring (auto: when --n >= 6)")
    args = ap.parse_args(argv)

    if args.n < 1:
        ap.error("--n must be at least 1")
    if args.n > 999:
        ap.error("--n must be at most 999")
    if args.n_pairs < 1:
        ap.error("--n-pairs must be at least 1")
    try:
        cells = [int(c) for c in args.cells.split(",") if c.strip()]
    except ValueError:
        ap.error("--cells must be a comma-separated list of 1-4")
    if not cells or any(c not in CELLS for c in cells):
        ap.error("--cells must be a comma-separated list of 1-4")

    fx = load_fixture(Path(args.fixture), args.n_pairs)
    edge = args.edge_cases == "on" or (args.edge_cases == "auto" and args.n >= 6)
    roles = assign_roles(args.n, edge)

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    existing = sorted(out.glob("*.csv"))

    master = random.Random(args.seed)
    local_tz = timezone(timedelta(hours=1))
    base = datetime(2026, 11, 2, 9, 0, 0, tzinfo=local_tz)
    width = 2 if args.n < 100 else 3
    written = []

    def write(rows, pid, start, suffix=""):
        end_ms = max((r.get("time_elapsed", 0) for r in rows), default=0)
        saved = (start + timedelta(milliseconds=end_ms + 2000)).astimezone(timezone.utc)
        name = f"{pid}_{saved.strftime('%Y%m%dT%H%M%SZ')}{suffix}.csv"
        path = out / name
        path.write_bytes(to_jspsych_csv(rows).encode("utf-8"))
        written.append(path)
        return path

    first = None
    for i in range(args.n):
        prng = random.Random(master.getrandbits(64))
        pid = f"S{i + 1:0{width}d}"
        cell = cells[i % len(cells)]
        start = base + timedelta(days=i // 3, hours=2 * (i % 3), minutes=prng.randint(0, 50),
                                 seconds=prng.randint(0, 59))
        rows, _ = simulate_participant(prng, fx, pid, cell, args.n_pairs, roles[i], start_local=start)
        path = write(rows, pid, start)
        if first is None:
            first = (rows, pid, start)
        print(f"{path.name}: cell {cell}, {roles[i]}, {len(rows)} rows")

    if edge:
        rows, pid, start = first
        path = write(rows, pid, start, suffix=" (1)")
        print(f"{path.name}: second copy of {pid}")
        prng = random.Random(master.getrandbits(64))
        dstart = base - timedelta(days=3)
        rows, _ = simulate_participant(prng, fx, "T01", prng.choice(cells), args.n_pairs, "regular",
                                       debug=True, start_local=dstart, cell_source="random")
        path = write(rows, "T01", dstart)
        print(f"{path.name}: debug-mode session")

    others = [p for p in existing if p not in written]
    if others:
        print(f"note: {out} also holds {len(others)} other .csv file(s); analyze.py will read them too.",
              file=sys.stderr)
    if fx["is_stub"]:
        print("note: the fixture is a stub, not the exported task data.", file=sys.stderr)
    print(f"Wrote {len(written)} file(s) to {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

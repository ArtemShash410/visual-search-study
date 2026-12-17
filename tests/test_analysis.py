#!/usr/bin/env python3
"""Checks of the analysis pipeline (analysis/simulate.py -> analysis/analyze.py).

Run from the repository root:

    python3 -m unittest discover -s tests -p "test_analysis.py" -v

The tables are rebuilt independently from the raw files and compared with
participant.csv, block.csv, clicklog.csv and results.md. The browser test
runner (tests/e2e/run.js) also runs these checks on the CSV files of the
scripted browser sessions by setting VSS_BROWSER_RAW_DIR.
"""

from __future__ import annotations

import csv
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import unittest
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SIMULATE = ROOT / "analysis" / "simulate.py"
ANALYZE = ROOT / "analysis" / "analyze.py"
BROWSER_RAW = os.environ.get("VSS_BROWSER_RAW_DIR", "")
ONLY_BROWSER = os.environ.get("VSS_ONLY_BROWSER") == "1"

# Column names and order, fixed by the study plan (tables 7a, 7b, 7c).
PARTICIPANT_COLUMNS = (
    "participant_id, submission_number, cell, cell_source, order, ai_set, age, gender, vision_ok, imaging_experience, "
    "puzzle_experience, ai_tool_use, attention_passed, trust_mean, session_minutes, median_pair_time_s, "
    "included, excluded_reason, start_time_local, user_agent_short").split(", ")
BLOCK_COLUMNS = (
    "participant_id, order, ai_set, block_number, condition, image_set, tlx_md, tlx_pd, tlx_td, tlx_pf, "
    "tlx_ef, tlx_fr, tlx_raw, hits, total_diffs, misses, false_alarms, mean_time_per_pair_s, timeouts, "
    "false_marks_rejected, false_marks_total, ai_missed_found, ai_missed_total, correct_marks_rejected, "
    "pct_time_on_marks").split(", ")
CLICKLOG_COLUMNS = (
    "participant_id, block_number, condition, image_set, pair_id, pair_index, t_ms, event, x, y, mark_id, "
    "mark_correct, diff_id, outcome").split(", ")
AI_ONLY = ("false_marks_rejected", "false_marks_total", "ai_missed_found", "ai_missed_total",
           "correct_marks_rejected", "pct_time_on_marks")
EVENTS = {"pair_onset", "click_free", "mark_open", "mark_accept", "mark_reject", "click_decided_mark",
          "repeat", "pair_done", "pair_timeout"}
OUTCOMES = {"hit", "false_alarm", "correct_rejection", "correct_mark_rejected", "none"}
CELLS = {"1": ("unassisted_first", "A"), "2": ("unassisted_first", "B"),
         "3": ("ai_first", "A"), "4": ("ai_first", "B")}
TLX = ("md", "pd", "td", "pf", "ef", "fr")
PILOT_LINE = re.compile(r"^Pilot data \(n = (\d+)\): illustrative only, not a test of H0\.$", re.M)


def half_up(x: float, d: int) -> float:
    return float(Decimal(repr(x)).quantize(Decimal(1).scaleb(-d), rounding=ROUND_HALF_UP))


def read_csv(path: Path) -> tuple[list[str], list[dict]]:
    with open(path, newline="", encoding="utf-8") as f:
        r = csv.reader(f)
        rows = list(r)
    head = rows[0] if rows else []
    return head, [dict(zip(head, row + [""] * (len(head) - len(row)))) for row in rows[1:]]


def num(v: str):
    return None if v in ("", None) else float(v)


def run(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-I", *map(str, args)], capture_output=True, text=True, cwd=ROOT)


def load_sessions(raw_dir: Path) -> dict[str, list[dict]]:
    """Raw rows per participant (one file each; copies named '... (1).csv' are skipped)."""
    out: dict[str, list[dict]] = {}
    for p in sorted(raw_dir.glob("*.csv")):
        if re.search(r" \(\d+\)\.csv$", p.name):
            continue
        _, rows = read_csv(p)
        pid = rows[0]["participant_id"]
        if pid in out:
            # Several sessions of one ID: the analysis keeps one; skip the check for this ID.
            out[pid] = None
        else:
            out[pid] = rows
    return {k: v for k, v in out.items() if v is not None}


class PipelineChecks:
    """Mixin: runs analyze.py on self.raw and checks the outputs."""

    raw: Path
    out: Path
    include_debug = False
    n_pairs = 4

    @classmethod
    def analyse(cls):
        args = [ANALYZE, cls.raw, "--out", cls.out] + (["--include-debug"] if cls.include_debug else [])
        cls.proc = run(args)
        if cls.proc.returncode != 0:
            raise AssertionError("analyze.py failed:\n" + cls.proc.stdout + cls.proc.stderr)
        cls.p_head, cls.participants = read_csv(cls.out / "participant.csv")
        cls.b_head, cls.blocks = read_csv(cls.out / "block.csv")
        cls.c_head, cls.clicks = read_csv(cls.out / "clicklog.csv")
        cls.report = (cls.out / "results.md").read_text(encoding="utf-8")
        cls.sessions = load_sessions(cls.raw)

    # -- table layout ------------------------------------------------------

    def test_columns_exact(self):
        self.assertEqual(self.p_head, PARTICIPANT_COLUMNS)
        self.assertEqual(self.b_head, BLOCK_COLUMNS)
        self.assertEqual(self.c_head, CLICKLOG_COLUMNS)

    def test_no_traceback_or_warning_noise(self):
        self.assertNotIn("Traceback", self.proc.stderr)
        self.assertNotIn("nan", " ".join(",".join(r.values()) for r in self.participants + self.blocks).lower().split(","))

    # -- participant table -------------------------------------------------

    def test_submission_numbers(self):
        """1..k over complete non-debug sessions, in order of session_end_local (UTC)."""
        from datetime import datetime
        nums = {p["participant_id"]: p["submission_number"] for p in self.participants}
        given = sorted(int(v) for v in nums.values() if v)
        self.assertEqual(given, list(range(1, len(given) + 1)))
        timed = []
        for p in self.participants:
            pid = p["participant_id"]
            rows = self.sessions.get(pid)
            if rows is None:
                continue
            debug = any(r.get("debug") == "1" for r in rows)
            if debug or "incomplete_session" in p["excluded_reason"]:
                self.assertEqual(nums[pid], "", pid)
                continue
            self.assertNotEqual(nums[pid], "", pid)
            end = [r["session_end_local"] for r in rows if r.get("task") == "session_end" and r.get("session_end_local")]
            timed.append((datetime.fromisoformat(end[-1]), int(nums[pid]), pid))
        timed.sort()
        self.assertEqual([n for _, n, _ in timed], sorted(n for _, n, _ in timed), "numbers follow submission time")

    def test_participant_rows(self):
        for p in self.participants:
            pid = p["participant_id"]
            order, ai_set = CELLS[p["cell"]]
            self.assertEqual((p["order"], p["ai_set"]), (order, ai_set), pid)
            self.assertIn(p["included"], ("yes", "no"))
            self.assertEqual(p["included"] == "yes", p["excluded_reason"] == "", pid)
            rows = self.sessions.get(pid)
            if rows is None:
                continue
            bg = next((r for r in rows if r["task"] == "background"), None)
            if bg:
                self.assertEqual(p["vision_ok"], "yes" if bg["vision_ok"] == "1" else "no", pid)
                self.assertEqual(p["imaging_experience"], "yes" if bg["imaging_experience"] == "1" else "no", pid)
                self.assertEqual(p["age"], bg["age"])
            # Attention checks recomputed from the answers.
            passed = 0
            if bg and bg.get("attn1_response") == "rarely":
                passed += 1
            a2 = next((r for r in rows if r["task"] == "attn2"), None)
            if a2 and a2.get("attn2_response") == "1":
                passed += 1
            tr = next((r for r in rows if r["task"] == "trust"), None)
            if tr and tr.get("attn3_response") == "4":
                passed += 1
            self.assertEqual(int(p["attention_passed"]), passed, pid + " attention_passed")
            # Trust: reverse items 1-5 (8 - x), mean of 12.
            if tr:
                items = [int(tr[f"trust_{i}"]) for i in range(1, 13)]
                want = sum(8 - v if i < 5 else v for i, v in enumerate(items)) / 12
                self.assertAlmostEqual(float(p["trust_mean"]), want, delta=0.0051, msg=pid + " trust_mean")
            # Median pair time over both blocks.
            pairs = [r for r in rows if r["task"] == "pair" and r["block_number"] in ("1", "2")]
            if pairs:
                med = statistics.median(int(r["duration_ms"]) / 1000 for r in pairs)
                self.assertAlmostEqual(float(p["median_pair_time_s"]), med, delta=0.006, msg=pid)
            # Exclusion reasons recomputed.
            reasons = set(filter(None, p["excluded_reason"].split(";")))
            want_r = set()
            if bg and bg["imaging_experience"] == "1":
                want_r.add("imaging_experience")
            if bg and bg["vision_ok"] == "0":
                want_r.add("vision_not_ok")
            if passed < 2:
                want_r.add("attention_failed")
            complete = any(r["task"] == "session_end" for r in rows) and tr is not None and \
                {r["block_number"] for r in rows if r["task"] == "tlx"} >= {"1", "2"}
            if not complete:
                want_r.add("incomplete_session")
            if pairs and statistics.median(int(r["duration_ms"]) / 1000 for r in pairs) < 10:
                want_r.add("median_pair_time_lt_10s")
            if rows[0].get("debug") == "1" and not self.include_debug:
                want_r.add("debug_data")
            self.assertEqual(reasons, want_r, pid + " excluded_reason")

    # -- block table -------------------------------------------------------

    def test_block_rows_recomputed_from_events(self):
        checked = 0
        for b in self.blocks:
            pid = b["participant_id"]
            rows = self.sessions.get(pid)
            if rows is None:
                continue
            bn = b["block_number"]
            pairs = [r for r in rows if r["task"] == "pair" and r["block_number"] == bn]
            self.assertTrue(pairs, f"{pid} block {bn}")
            self.assertTrue(all(r["condition"] == b["condition"] and r["image_set"] == b["image_set"] for r in pairs))
            hits = fas = mrej_false = mrej_correct = false_total = miss_total = miss_found = 0
            pct = []
            for r in pairs:
                ev = json.loads(r["events"])
                marks = json.loads(r["marks"])
                missed = json.loads(r["missed_ids"])
                h = sum(e["outcome"] == "hit" for e in ev)
                fa = sum(e["outcome"] == "false_alarm" for e in ev)
                # Pair-row counters equal the recount from the events.
                self.assertEqual(int(r["n_hits"]), h, f"{pid} {r['pair_id']} n_hits")
                self.assertEqual(int(r["n_false_alarms"]), fa, f"{pid} {r['pair_id']} n_false_alarms")
                self.assertTrue(all(e["event"] in EVENTS and e["outcome"] in OUTCOMES for e in ev))
                hits += h
                fas += fa
                false_total += sum(m["is_correct"] == 0 for m in marks)
                mrej_false += sum(e["event"] == "mark_reject" and e["mark_correct"] == 0 for e in ev)
                mrej_correct += sum(e["event"] == "mark_reject" and e["mark_correct"] == 1 for e in ev)
                miss_total += len(missed)
                miss_found += sum(e["outcome"] == "hit" and e["diff_id"] in missed for e in ev)
                if marks and int(r["duration_ms"]) > 0:
                    t_last = r.get("t_last_mark_decision_ms") or "0"
                    pct.append(int(t_last) / int(r["duration_ms"]) * 100)
            total = 4 * len(pairs)
            self.assertEqual(int(b["hits"]), hits, f"{pid} {bn} hits")
            self.assertEqual(int(b["false_alarms"]), fas, f"{pid} {bn} false_alarms")
            self.assertEqual(int(b["total_diffs"]), total)
            self.assertEqual(int(b["misses"]), total - hits)
            self.assertEqual(int(b["timeouts"]), sum(r["end_reason"] == "timeout" for r in pairs))
            mean_t = statistics.mean(int(r["duration_ms"]) for r in pairs) / 1000
            self.assertAlmostEqual(float(b["mean_time_per_pair_s"]), mean_t, delta=0.006)
            if b["condition"] == "ai_assisted":
                self.assertEqual(int(b["false_marks_total"]), false_total)
                self.assertEqual(int(b["false_marks_rejected"]), mrej_false)
                self.assertEqual(int(b["correct_marks_rejected"]), mrej_correct)
                self.assertEqual(int(b["ai_missed_total"]), miss_total)
                self.assertEqual(int(b["ai_missed_found"]), miss_found)
                self.assertAlmostEqual(float(b["pct_time_on_marks"]), statistics.mean(pct), delta=0.051)
            else:
                self.assertTrue(all(b[c] == "" for c in AI_ONLY), f"{pid} unassisted row has AI-only values")
            # Order of conditions follows the cell.
            order = b["order"]
            first = "unassisted" if order == "unassisted_first" else "ai_assisted"
            self.assertEqual(b["condition"] == first, bn == "1")
            self.assertEqual(b["image_set"] == b["ai_set"], b["condition"] == "ai_assisted")
            # Task load: values from the raw row, raw score = mean rounded to 1 decimal.
            tlx = next((r for r in rows if r["task"] == "tlx" and r["block_number"] == bn), None)
            if tlx:
                vals = [int(tlx["tlx_" + k]) for k in TLX]
                self.assertEqual([int(b["tlx_" + k]) for k in TLX], vals)
                self.assertTrue(all(v % 5 == 0 and 0 <= v <= 100 for v in vals))
                self.assertEqual(float(b["tlx_raw"]), half_up(sum(vals) / 6, 1), f"{pid} {bn} tlx_raw")
                self.assertEqual(float(tlx["tlx_raw"]), half_up(sum(vals) / 6, 1), f"{pid} {bn} logged tlx_raw")
            checked += 1
        self.assertGreater(checked, 0)

    # -- click log ---------------------------------------------------------

    def test_clicklog_matches_events(self):
        by_pid: dict[str, list[dict]] = {}
        for c in self.clicks:
            by_pid.setdefault(c["participant_id"], []).append(c)
        for pid, rows in self.sessions.items():
            if pid not in by_pid:
                continue
            pairs = [r for r in rows if r["task"] == "pair" and r["block_number"] in ("1", "2")]
            want = []
            for r in pairs:
                for e in json.loads(r["events"]):
                    want.append([pid, r["block_number"], r["condition"], r["image_set"], r["pair_id"], r["pair_index"],
                                 str(e["t_ms"])] + ["" if e[k] is None else str(e[k]) for k in
                                                    ("event", "x", "y", "mark_id", "mark_correct", "diff_id", "outcome")])
            got = [[c[k] for k in CLICKLOG_COLUMNS] for c in by_pid[pid]]
            self.assertEqual(got, want, pid + " clicklog")

    # -- results.md ----------------------------------------------------------

    def test_report_sections_and_pilot_line(self):
        m = PILOT_LINE.search(self.report)
        self.assertIsNotNone(m, "pilot line")
        both = {}
        for b in self.blocks:
            both.setdefault(b["participant_id"], {})[b["condition"]] = b["tlx_raw"]
        inc = {p["participant_id"] for p in self.participants if p["included"] == "yes"}
        n = sum(1 for pid, v in both.items() if pid in inc and len(v) == 2 and all(v.values()))
        self.assertEqual(int(m.group(1)), n, "n in the pilot line")
        for heading in ("Data and exclusions", "Task load", "Order check", "Subscales", "Behaviour", "Trust"):
            self.assertRegex(self.report, r"(?m)^## .*" + heading)
        for p in self.participants:
            if p["included"] == "no":
                self.assertIn(p["participant_id"], self.report)
                for reason in p["excluded_reason"].split(";"):
                    self.assertIn(reason, self.report)
        if n >= 3:
            self.check_paired_stats(both, inc)
        elif n >= 1:
            self.assertIn("Descriptives only", self.report)
        else:
            self.assertIn("nothing to compare", self.report)

    def check_paired_stats(self, both, inc):
        from scipy import stats
        d = [float(v["ai_assisted"]) - float(v["unassisted"]) for pid, v in sorted(both.items())
             if pid in inc and len(v) == 2]
        t, p = stats.ttest_rel([float(both[k]["ai_assisted"]) for k in sorted(both) if k in inc and len(both[k]) == 2],
                               [float(both[k]["unassisted"]) for k in sorted(both) if k in inc and len(both[k]) == 2])
        m = re.search(r"t\((\d+)\) = (-?[\d.]+), p = ([\d.<]+)", self.report)
        self.assertIsNotNone(m, "paired t-test line")
        self.assertEqual(int(m.group(1)), len(d) - 1)
        self.assertAlmostEqual(float(m.group(2)), t, delta=0.0006)
        if not m.group(3).startswith("<"):
            self.assertAlmostEqual(float(m.group(3)), p, delta=0.0006)
        dz = statistics.mean(d) / statistics.stdev(d)
        m = re.search(r"Cohen's dz[^|]*\| (-?[\d.]+)", self.report)
        self.assertIsNotNone(m, "dz line")
        self.assertAlmostEqual(float(m.group(1)), dz, delta=0.0006)
        self.assertRegex(self.report, r"95% CI of mean d \| \[-?[\d.]+, -?[\d.]+\]")
        self.assertRegex(self.report, r"Shapiro-Wilk on d \| W = [\d.]+, p = [\d.]+")
        self.assertRegex(self.report, r"Wilcoxon signed-rank \| W = [\d.]+, p = [\d.]+")
        for k in TLX:
            self.assertIn(f"(tlx_{k})", self.report)
        self.assertIn("p (Holm)", self.report)
        self.check_order_test(both, inc)

    def check_order_test(self, both, inc):
        """Order check: pooled-variance t-test on d (= condition x order interaction)."""
        from scipy import stats
        order = {p["participant_id"]: p["order"] for p in self.participants}
        groups = {"unassisted_first": [], "ai_first": []}
        for pid in sorted(both):
            v = both[pid]
            if pid in inc and len(v) == 2:
                groups[order[pid]].append(float(v["ai_assisted"]) - float(v["unassisted"]))
        g1, g2 = groups["unassisted_first"], groups["ai_first"]
        if min(len(g1), len(g2)) < 2:
            self.assertIn("Descriptive only: each order group", self.report)
            return
        t, p = stats.ttest_ind(g1, g2, equal_var=True)
        m = re.search(r"Student t-test \(pooled variance, df = (\d+)\): t = (-?[\d.]+), p ([=<]) ([\d.]+); "
                      r"equals the condition x order interaction, F\(1, (\d+)\) = ([\d.]+)", self.report)
        self.assertIsNotNone(m, "pooled t-test line")
        self.assertEqual(int(m.group(1)), len(g1) + len(g2) - 2)
        self.assertAlmostEqual(float(m.group(2)), t, delta=0.0006)
        if m.group(3) == "=":
            self.assertAlmostEqual(float(m.group(4)), p, delta=0.0006)
        self.assertAlmostEqual(float(m.group(6)), t * t, delta=0.01)
        tw, _ = stats.ttest_ind(g1, g2, equal_var=False)
        m = re.search(r"- Welch t-test: t = (-?[\d.]+)", self.report)
        self.assertIsNotNone(m, "Welch line")
        self.assertAlmostEqual(float(m.group(1)), tw, delta=0.0006)


def simulated(n: int, seed: int = 1, extra: list[str] | None = None):
    """Class decorator: simulate n participants into a temp folder, then analyse."""
    def deco(cls):
        @classmethod
        def setUpClass(klass):
            klass.tmp = Path(tempfile.mkdtemp(prefix="vss-analysis-"))
            klass.raw = klass.tmp / "raw"
            klass.out = klass.tmp / "out"
            sim = run([SIMULATE, "--n", n, "--seed", seed, "--out", klass.raw] + (extra or []))
            if sim.returncode != 0:
                raise AssertionError("simulate.py failed:\n" + sim.stdout + sim.stderr)
            klass.sim_stdout = sim.stdout
            klass.analyse()

        @classmethod
        def tearDownClass(klass):
            shutil.rmtree(klass.tmp, ignore_errors=True)

        cls.setUpClass = setUpClass
        cls.tearDownClass = tearDownClass
        if ONLY_BROWSER:
            cls = unittest.skip("browser data only")(cls)
        return cls
    return deco


@simulated(8, 1)
class TestSimulatedEight(PipelineChecks, unittest.TestCase):
    def test_edge_cases_are_excluded(self):
        reasons = {p["participant_id"]: p["excluded_reason"] for p in self.participants}
        flat = ";".join(reasons.values())
        for r in ("imaging_experience", "attention_failed", "incomplete_session", "debug_data"):
            self.assertIn(r, flat)
        self.assertIn("identical copy", self.report)


@simulated(8, 1, ["--edge-cases", "off"])
class TestSimulatedEightNoEdgeCases(PipelineChecks, unittest.TestCase):
    def test_everyone_included(self):
        self.assertTrue(all(p["included"] == "yes" for p in self.participants))


@simulated(8, 1)
class TestSimulatedEightIncludeDebug(PipelineChecks, unittest.TestCase):
    include_debug = True


@simulated(2, 1)
class TestSimulatedTwo(PipelineChecks, unittest.TestCase):
    pass


@simulated(1, 1)
class TestSimulatedOne(PipelineChecks, unittest.TestCase):
    pass


@simulated(4, 3, ["--n-pairs", "6"])
class TestSimulatedSixPairs(PipelineChecks, unittest.TestCase):
    def test_six_pairs_per_block(self):
        self.assertTrue(all(b["total_diffs"] == "24" for b in self.blocks))
        ai = [b for b in self.blocks if b["condition"] == "ai_assisted"]
        self.assertTrue(all(b["false_marks_total"] == "3" and b["ai_missed_total"] == "3" for b in ai))


@simulated(4, 4, ["--n-pairs", "12"])
class TestSimulatedTwelvePairs(PipelineChecks, unittest.TestCase):
    def test_twelve_pairs_per_block(self):
        self.assertTrue(all(b["total_diffs"] == "48" for b in self.blocks))
        ai = [b for b in self.blocks if b["condition"] == "ai_assisted"]
        self.assertTrue(all(b["false_marks_total"] == "5" and b["ai_missed_total"] == "5" for b in ai))


class TestSimulateMatchesFixture(unittest.TestCase):
    """Simulated files use the real pairs and marks (fixture exported from the task code)."""

    def test_truth_and_marks_from_fixture(self):
        if ONLY_BROWSER:
            self.skipTest("browser data only")
        fx = json.loads((ROOT / "analysis" / "fixtures" / "truth.json").read_text())
        with tempfile.TemporaryDirectory() as tmp:
            raw = Path(tmp)
            self.assertEqual(run([SIMULATE, "--n", 4, "--seed", 2, "--out", raw, "--edge-cases", "off"]).returncode, 0)
            for path in raw.glob("*.csv"):
                _, rows = read_csv(path)
                for r in rows:
                    if r["task"] != "pair":
                        continue
                    pairs = {p["pair_id"]: p for p in fx["sets"][r["image_set"]]["pairs"]}
                    truth = json.loads(r["truth"])
                    self.assertEqual([[d["diff_id"], d["type"], d["x"], d["y"]] for d in truth["diffs"]],
                                     [[d["diff_id"], d["type"], d["x"], d["y"]] for d in pairs[r["pair_id"]]["diffs"]])
                    if r["condition"] == "ai_assisted":
                        sched = {s["pair_id"]: s for s in fx["schedules"][r["image_set"]]["4"]}
                        self.assertEqual(json.loads(r["marks"]), sched[r["pair_id"]]["marks"])
                        self.assertEqual(json.loads(r["missed_ids"]), sched[r["pair_id"]]["missed"])


# ---------------------------------------------------------------------------
# Files from the browser (set by tests/e2e/run.js)
# ---------------------------------------------------------------------------

def browser_case(include_debug: bool):
    class Case(PipelineChecks, unittest.TestCase):
        @classmethod
        def setUpClass(cls):
            cls.include_debug = include_debug
            cls.raw = Path(BROWSER_RAW)
            cls.tmp = Path(tempfile.mkdtemp(prefix="vss-browser-"))
            cls.out = cls.tmp / "out"
            cls.analyse()

        @classmethod
        def tearDownClass(cls):
            shutil.rmtree(cls.tmp, ignore_errors=True)

        def test_debug_sessions(self):
            debug_ids = {pid for pid, rows in self.sessions.items() if rows[0].get("debug") == "1"}
            for p in self.participants:
                if p["participant_id"] in debug_ids:
                    self.assertEqual("debug_data" in p["excluded_reason"], not include_debug)

        def test_header_matches_simulated_files(self):
            """Columns per task in the browser files vs simulate.py output (same names, same order)."""
            with tempfile.TemporaryDirectory() as tmp:
                self.assertEqual(run([SIMULATE, "--n", 8, "--seed", 1, "--out", tmp]).returncode, 0)
                sim_cols, sim_tasks = header_by_task(Path(tmp))
            real_cols, real_tasks = header_by_task(self.raw)
            # Columns that only appear in some sessions or only in debug mode.
            optional = {"skipped", "excluded_reason", "tutorial_attempt", "viewport_w", "viewport_h"}
            missing_in_sim = {t: sorted(c - sim_tasks.get(t, set()) - optional) for t, c in real_tasks.items()
                              if t in sim_tasks}
            missing_in_real = {t: sorted(c - real_tasks.get(t, set()) - optional) for t, c in sim_tasks.items()
                               if t in real_tasks}
            self.assertEqual({t: c for t, c in missing_in_sim.items() if c}, {}, "browser columns simulate.py lacks")
            self.assertEqual({t: c for t, c in missing_in_real.items() if c}, {}, "simulated columns the browser lacks")
            # Same order of the shared columns (columns that only some sessions have can appear anywhere).
            common = [c for c in sim_cols if c in real_cols and c not in optional]
            self.assertEqual(common, [c for c in real_cols if c in sim_cols and c not in optional],
                             "shared columns in the same order")

    Case.__name__ = Case.__qualname__ = "TestBrowserFiles" + ("IncludeDebug" if include_debug else "")
    return Case


def header_by_task(raw: Path):
    cols: list[str] = []
    tasks: dict[str, set] = {}
    for p in sorted(raw.glob("*.csv")):
        head, rows = read_csv(p)
        cols += [c for c in head if c not in cols]
        for r in rows:
            tasks.setdefault(r["task"], set()).update(k for k, v in r.items() if v != "")
    return cols, tasks


if BROWSER_RAW:
    TestBrowserFiles = browser_case(False)
    TestBrowserFilesIncludeDebug = browser_case(True)


if __name__ == "__main__":
    unittest.main()

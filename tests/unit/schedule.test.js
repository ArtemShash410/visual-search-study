'use strict';
// Assistant mark schedule (js/ai-schedule.js), checked independently of
// Schedule.validate() for every block size the config profiles use.

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SCHED_PATH = path.join(ROOT, 'js', 'ai-schedule.js');
const S = require(path.join(ROOT, 'js', 'stimuli.js'));
const Sch = require(SCHED_PATH);
const CONFIG = require(path.join(ROOT, 'config.js'));

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const median = (xs) => {
  const s = xs.slice().sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

// Expected numbers of unmarked differences / marks on unchanged objects
// (each), from the half-up rounding of 5 * n / 12.
const EXPECTED_K = { 1: 0, 3: 1, 4: 2, 5: 2, 6: 3, 8: 3, 12: 5 };

test('counts per block: round(5n/12) with halves rounded up', () => {
  for (const [n, k] of Object.entries(EXPECTED_K)) {
    assert.deepStrictEqual(Sch.errorCounts(Number(n), CONFIG), { n_miss: k, n_false: k }, 'n=' + n);
  }
  assert.deepStrictEqual(Sch.errorCounts(6, Object.assign({}, CONFIG, { N_MISS: 1, N_FALSE: 2 })), { n_miss: 1, n_false: 2 });
});

for (const set of ['A', 'B']) {
  for (const n of [4, 6, 12, 5, 8]) {
    test(`set ${set}, ${n} pairs per block`, () => {
      const k = EXPECTED_K[n];
      const pairs = S.getPairs(set, n);
      const s = Sch.getSchedule(set, n, CONFIG);
      assert.strictEqual(s.set, set);
      assert.strictEqual(s.n_pairs, n);
      assert.strictEqual(s.n_miss, k);
      assert.strictEqual(s.n_false, k);
      assert.strictEqual(s.per_pair.length, n);
      assert.ok(Sch.validate(s, pairs, CONFIG).ok);

      let totalMissed = 0;
      let totalFalse = 0;
      const errorsPerPair = [];
      s.per_pair.forEach((pp, i) => {
        const pair = pairs[i];
        const where = `${pp.pair_id}`;
        assert.strictEqual(pp.pair_id, pair.pair_id);
        assert.strictEqual(pp.pair_index, i + 1);
        assert.deepStrictEqual(pp.marks.map((m) => m.mark_id), pp.marks.map((m, j) => 'M' + (j + 1)), where + ' mark ids M1..Mk');
        assert.ok(pp.marks.length > 0, where + ' has marks');

        const correct = pp.marks.filter((m) => m.is_correct === 1);
        const onUnchanged = pp.marks.filter((m) => m.is_correct === 0);
        assert.strictEqual(correct.length + onUnchanged.length, pp.marks.length, where + ' is_correct is 1 or 0');

        // Correct marks sit on the centre of a true difference, one per difference.
        for (const m of correct) {
          const d = pair.diffs.find((q) => q.diff_id === m.diff_id);
          assert.ok(d, where + ' correct mark names a difference');
          assert.deepStrictEqual([m.x, m.y], [d.x, d.y], where + ' correct mark at the difference centre');
        }
        assert.strictEqual(new Set(correct.map((m) => m.diff_id)).size, correct.length, where + ' one mark per difference');

        // Unmarked differences: medium difficulty, no mark on them.
        for (const id of pp.missed) {
          const d = pair.diffs.find((q) => q.diff_id === id);
          assert.strictEqual(d.difficulty, 'medium', where + ' unmarked difference is medium');
          assert.ok(!correct.some((m) => m.diff_id === id), where + ' unmarked difference has no mark');
        }
        assert.strictEqual(correct.length + pp.missed.length, 4, where + ' every difference is marked or listed as unmarked');

        // Marks on unchanged objects: centre of a large-ish object that does not change.
        const changedIds = new Set(pair.diffs.map((d) => d.obj_id));
        const medianSize = median(pair.current.map((o) => o.size));
        for (const m of onUnchanged) {
          assert.strictEqual(m.diff_id, null);
          const obj = pair.current.find((o) => o.x === m.x && o.y === m.y);
          assert.ok(obj, where + ' mark sits on an object centre');
          assert.ok(!changedIds.has(obj.id), where + ' that object does not change');
          assert.ok(obj.size >= medianSize, `${where} object ${obj.id} is not small (size ${obj.size}, median ${medianSize})`);
          for (const d of pair.diffs) {
            assert.ok(dist(m, d) >= 60, `${where} ${m.mark_id} is ${dist(m, d).toFixed(1)} px from ${d.diff_id} (min 60)`);
          }
        }
        for (let a = 0; a < pp.marks.length; a++) {
          for (let b = 0; b < a; b++) {
            assert.ok(dist(pp.marks[a], pp.marks[b]) >= 60, `${where} marks ${pp.marks[b].mark_id}/${pp.marks[a].mark_id} closer than 60 px`);
          }
        }

        const nErr = pp.missed.length + onUnchanged.length;
        assert.strictEqual(pp.n_errors, nErr, where + ' n_errors');
        assert.ok(nErr <= 2, where + ' at most 2 per pair');
        if (i < 2) {
          assert.strictEqual(nErr, 0, where + ' first two pairs have none');
          assert.strictEqual(pp.marks.length, 4);
          assert.ok(pp.marks.every((m) => m.is_correct === 1));
        }
        totalMissed += pp.missed.length;
        totalFalse += onUnchanged.length;
        errorsPerPair.push(nErr);
      });

      assert.strictEqual(totalMissed, k, 'unmarked differences in the block');
      assert.strictEqual(totalFalse, k, 'marks on unchanged objects in the block');
      // Even spread over the eligible pairs (counts differ by at most 1).
      const eligible = errorsPerPair.slice(2);
      assert.ok(Math.max(...eligible) - Math.min(...eligible) <= 1, 'even spread ' + JSON.stringify(errorsPerPair));
      if (n === 4) {
        assert.deepStrictEqual(s.per_pair.slice(2).map((p) => [p.missed.length, p.n_errors - p.missed.length]), [[1, 1], [1, 1]],
          'n=4: pairs 3 and 4 each get one unmarked difference and one mark on an unchanged object');
      }
      if (n === 6) assert.deepStrictEqual(eligible.slice().sort(), [1, 1, 2, 2]);
      if (n === 12) assert.deepStrictEqual(eligible, Array(10).fill(1));

      const t = s.totals;
      assert.strictEqual(t.marks, 4 * n - k + k);
      assert.strictEqual(t.correct_marks, 4 * n - k);
      assert.strictEqual(t.false_marks, k);
      assert.strictEqual(t.missed, k);
      assert.strictEqual(t.decisions, 4 * n + k);
      assert.strictEqual(t.wrong_decisions, 2 * k);
      assert.ok(Math.abs(t.wrong_share - (2 * k) / (4 * n + k)) < 1e-12);

      // Cached and repeatable.
      assert.deepStrictEqual(Sch.getSchedule(set, n, CONFIG), s);
    });
  }
}

test('block of 4: 4 of 18 assistant decisions are wrong', () => {
  assert.strictEqual(Sch.getSchedule('A', 4, CONFIG).totals.wrong_share, 4 / 18);
  assert.strictEqual(Sch.getSchedule('B', 4, CONFIG).totals.wrong_share, 4 / 18);
});

test('marks on unchanged objects are at least 80 px from differences when room allows', () => {
  // Preferred distance (CONFIG.FALSE_MARK_MIN_DIST_PX); report any fallback to 60.
  const close = [];
  for (const set of ['A', 'B']) {
    for (const n of [4, 6, 12]) {
      const pairs = S.getPairs(set, n);
      Sch.getSchedule(set, n, CONFIG).per_pair.forEach((pp, i) => {
        for (const m of pp.marks.filter((q) => q.is_correct === 0)) {
          const nearest = Math.min(...pairs[i].diffs.map((d) => dist(m, d)));
          if (nearest < CONFIG.FALSE_MARK_MIN_DIST_PX) close.push(`${set}${n}:${pp.pair_id}:${m.mark_id}=${nearest.toFixed(1)}`);
        }
      });
    }
  }
  assert.deepStrictEqual(close, []);
});

test('practice schedule: four correct marks on the second practice pair', () => {
  const ps = Sch.practiceSchedule(CONFIG);
  const pair = S.getPairs('practice')[1];
  assert.strictEqual(ps.per_pair.length, 1);
  const pp = ps.per_pair[0];
  assert.strictEqual(pp.pair_id, 'P02');
  assert.deepStrictEqual(pp.missed, []);
  assert.strictEqual(pp.marks.length, 4);
  assert.deepStrictEqual(pp.marks.map((m) => m.mark_id), ['M1', 'M2', 'M3', 'M4']);
  for (const m of pp.marks) {
    const d = pair.diffs.find((q) => q.diff_id === m.diff_id);
    assert.strictEqual(m.is_correct, 1);
    assert.deepStrictEqual([m.x, m.y], [d.x, d.y]);
  }
});

test('overrides of the counts are used; impossible counts throw', () => {
  const cfg = Object.assign({}, CONFIG, { N_MISS: 1, N_FALSE: 2 });
  const s = Sch.getSchedule('A', 6, cfg);
  assert.strictEqual(s.per_pair.reduce((a, p) => a + p.missed.length, 0), 1);
  assert.strictEqual(s.per_pair.reduce((a, p) => a + p.marks.filter((m) => !m.is_correct).length, 0), 2);
  // 3 + 3 cannot fit into pairs 3-4 with at most 2 per pair.
  assert.throws(() => Sch.getSchedule('A', 4, Object.assign({}, CONFIG, { N_MISS: 3, N_FALSE: 3 })), /fit/);
  // 2 pairs: every pair is error-free, so 1 + 1 has nowhere to go.
  assert.throws(() => Sch.getSchedule('A', 2, CONFIG), /eligible|fit/);
  assert.throws(() => Sch.getSchedule('practice', 4, CONFIG));
  assert.throws(() => Sch.getSchedule('A', 13, CONFIG));
  assert.throws(() => Sch.getSchedule('A', 0, CONFIG));
});

test('schedules are identical in a fresh node process', () => {
  const pick = (Sched, cfg) => JSON.stringify(['A', 'B'].flatMap((s) => [4, 6, 12].map((n) => Sched.getSchedule(s, n, cfg)))
    .concat([Sched.practiceSchedule(cfg)]));
  const code = 'const Sch=require(' + JSON.stringify(SCHED_PATH) + ');' +
    'const C=require(' + JSON.stringify(path.join(ROOT, 'config.js')) + ');' +
    'process.stdout.write((' + pick.toString() + ')(Sch,C))';
  const other = execFileSync(process.execPath, ['-e', code], { encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.strictEqual(other, pick(Sch, CONFIG));
});

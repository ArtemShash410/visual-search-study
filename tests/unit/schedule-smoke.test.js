'use strict';
// Smoke tests for the assistant mark schedule (js/ai-schedule.js).

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const S = require(path.join(__dirname, '..', '..', 'js', 'stimuli.js'));
const Sch = require(path.join(__dirname, '..', '..', 'js', 'ai-schedule.js'));

function d2(a, b) { return (a.x - b.x) ** 2 + (a.y - b.y) ** 2; }

test('counts per block size (half rounded up)', () => {
  assert.deepStrictEqual(Sch.unmatchedCounts(4), { n_unmarked: 2, n_unchanged_marks: 2 });
  assert.deepStrictEqual(Sch.unmatchedCounts(6), { n_unmarked: 3, n_unchanged_marks: 3 });
  assert.deepStrictEqual(Sch.unmatchedCounts(12), { n_unmarked: 5, n_unchanged_marks: 5 });
  assert.deepStrictEqual(Sch.unmatchedCounts(6, { N_UNMARKED: 1, N_UNCHANGED_MARKS: 4 }), { n_unmarked: 1, n_unchanged_marks: 4 });
});

for (const set of ['A', 'B']) {
  for (const n of [4, 6, 12]) {
    test(`set ${set}, ${n} pairs`, () => {
      const s = Sch.getSchedule(set, n);
      const pairs = S.getPairs(set, n);
      const v = Sch.validate(s, pairs);
      assert.ok(v.ok, v.errors.join('; '));
      const k = Sch.unmatchedCounts(n).n_unmarked;
      let unmarked = 0, onUnchanged = 0;
      s.per_pair.forEach((pp, i) => {
        const pair = pairs[i];
        const unchangedMarks = pp.marks.filter((m) => m.is_correct === 0);
        unmarked += pp.missed.length;
        onUnchanged += unchangedMarks.length;
        assert.ok(pp.n_unmatched <= 2);
        if (i < 2) {
          assert.strictEqual(pp.n_unmatched, 0);
          assert.strictEqual(pp.marks.length, 4);
        }
        assert.deepStrictEqual(pp.marks.map((m) => m.mark_id), pp.marks.map((m, j) => 'M' + (j + 1)));
        for (const id of pp.missed) assert.strictEqual(pair.diffs.find((d) => d.diff_id === id).difficulty, 'medium');
        for (const m of pp.marks.filter((q) => q.is_correct === 1)) {
          const d = pair.diffs.find((q) => q.diff_id === m.diff_id);
          assert.ok(d.x === m.x && d.y === m.y);
        }
        const changed = new Set(pair.diffs.map((d) => d.obj_id));
        for (const m of unchangedMarks) {
          assert.strictEqual(m.diff_id, null);
          assert.ok(pair.current.some((o) => o.x === m.x && o.y === m.y && !changed.has(o.id)));
          for (const d of pair.diffs) assert.ok(d2(m, d) >= 80 * 80, 'mark on unchanged object too close');
          for (const o of pp.marks) if (o !== m) assert.ok(d2(m, o) >= 60 * 60);
        }
      });
      assert.strictEqual(unmarked, k);
      assert.strictEqual(onUnchanged, k);
      assert.strictEqual(s.totals.decisions, 4 * n + k);
      assert.strictEqual(s.totals.unmatched, 2 * k);
      if (n === 4) {
        assert.strictEqual(s.totals.unmatched_share, 4 / 18);
        assert.deepStrictEqual(s.per_pair.slice(2).map((p) => [p.missed.length, p.n_unmatched]), [[1, 2], [1, 2]]);
      }
      assert.deepStrictEqual(Sch.getSchedule(set, n), s);
    });
  }
}

test('practice schedule: four correct marks on the second practice pair', () => {
  const ps = Sch.practiceSchedule();
  assert.strictEqual(ps.per_pair[0].pair_id, 'P02');
  assert.strictEqual(ps.per_pair[0].marks.length, 4);
  assert.ok(ps.per_pair[0].marks.every((m) => m.is_correct === 1));
  assert.deepStrictEqual(ps.per_pair[0].missed, []);
});

test('too many unmatched items for the eligible pairs throws', () => {
  assert.throws(() => Sch.getSchedule('A', 4, { N_UNMARKED: 3, N_UNCHANGED_MARKS: 3 }), /do not fit/);
});

'use strict';
// Image pair generator (js/stimuli.js): independent checks of every pair in
// the pools that the task can use (A x 12, B x 12, practice x 2).
// These checks do not call checkPair(), so they also guard the validator.

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const STIM_PATH = path.join(ROOT, 'js', 'stimuli.js');
const S = require(STIM_PATH);

const W = 480;
const H = 360;
const MARGIN = 28;
const MIN_GAP = 8;
const TOL = 40;
const TYPES = ['added', 'removed', 'shape', 'moved', 'size'];
const KINDS = ['circle', 'rrect', 'triangle', 'star', 'house', 'tree'];

const POOLS = {
  A: S.getPairs('A', 12),
  B: S.getPairs('B', 12),
  practice: S.getPairs('practice')
};
const ALL = [].concat(POOLS.A, POOLS.B, POOLS.practice);

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const radius = (o) => o.size * o.scale;
const byId = (list) => Object.fromEntries(list.map((o) => [o.id, o]));

/** Attributes that make an object look different (everything but the id). */
function visualDelta(a, b) {
  const out = [];
  if (a.kind !== b.kind) out.push('shape');
  if (a.x !== b.x || a.y !== b.y) out.push('moved');
  if (a.size * a.scale !== b.size * b.scale) out.push('size');
  if (a.fill !== b.fill) out.push('colour');
  return out;
}

/**
 * Minimal XML well-formedness check: balanced tags, quoted attributes,
 * no duplicate attributes, nothing outside the root element.
 */
function xmlProblems(src) {
  const problems = [];
  const stack = [];
  const re = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[\w:-]+\s*=\s*"[^"<]*")*)\s*(\/?)>/g;
  let pos = 0;
  let m;
  let roots = 0;
  while ((m = re.exec(src)) !== null) {
    const between = src.slice(pos, m.index);
    if (/[<>]/.test(between)) problems.push('stray < or > near ' + JSON.stringify(src.slice(pos, pos + 40)));
    if (stack.length === 0 && between.trim()) problems.push('text outside the root element');
    pos = m.index + m[0].length;
    const [, closing, name, attrs, selfClose] = m;
    if (!closing) {
      const names = [...attrs.matchAll(/([\w:-]+)\s*=/g)].map((a) => a[1]);
      if (new Set(names).size !== names.length) problems.push('duplicate attribute in <' + name + '>');
      if (stack.length === 0) roots++;
      if (!selfClose) stack.push(name);
    } else {
      const open = stack.pop();
      if (open !== name) problems.push('</' + name + '> closes <' + open + '>');
    }
  }
  if (src.slice(pos).trim()) problems.push('trailing text after the root element');
  if (stack.length) problems.push('unclosed: ' + stack.join(','));
  if (roots !== 1) problems.push(roots + ' root elements');
  return problems;
}

test('pool sizes and pair ids', () => {
  assert.strictEqual(POOLS.A.length, 12);
  assert.strictEqual(POOLS.B.length, 12);
  assert.strictEqual(POOLS.practice.length, 2);
  for (const [set, prefix] of [['A', 'A'], ['B', 'B'], ['practice', 'P']]) {
    POOLS[set].forEach((p, i) => {
      assert.strictEqual(p.pair_id, prefix + String(i + 1).padStart(2, '0'));
      assert.strictEqual(p.set, set);
      assert.strictEqual(p.index, i);
      assert.strictEqual(p.pair_number, i + 1);
      assert.strictEqual(p.width, W);
      assert.strictEqual(p.height, H);
    });
  }
});

test('the first n pairs do not depend on n (block size 4, 6 or 12)', () => {
  for (const set of ['A', 'B']) {
    for (const n of [1, 4, 6]) {
      assert.deepStrictEqual(S.getPairs(set, n), POOLS[set].slice(0, n));
    }
  }
});

test('sets A, B and practice are different images', () => {
  const sig = (p) => JSON.stringify(p.reference.map((o) => [o.kind, o.x, o.y]));
  const seen = new Set(ALL.map(sig));
  assert.strictEqual(seen.size, ALL.length);
});

for (const pair of ALL) {
  test(`pair ${pair.pair_id}: objects`, () => {
    for (const side of ['reference', 'current']) {
      const objs = pair[side];
      assert.ok(objs.length >= 14 && objs.length <= 18, `${side}: ${objs.length} objects (expected 14-18)`);
      assert.strictEqual(new Set(objs.map((o) => o.id)).size, objs.length, side + ': object ids unique');
      for (const o of objs) {
        assert.ok(KINDS.includes(o.kind), 'kind ' + o.kind);
        assert.ok(Number.isInteger(o.x) && Number.isInteger(o.y) && Number.isInteger(o.size), o.id + ' integer geometry');
        assert.match(o.fill, /^#[0-9a-f]{6}$/);
        const r = radius(o);
        assert.ok(o.x - r >= MARGIN - 1e-9 && o.y - r >= MARGIN - 1e-9 &&
          o.x + r <= W - MARGIN + 1e-9 && o.y + r <= H - MARGIN + 1e-9, `${side} ${o.id} inside the ${MARGIN} px margin`);
      }
      for (let i = 0; i < objs.length; i++) {
        for (let j = 0; j < i; j++) {
          const need = radius(objs[i]) + radius(objs[j]) + MIN_GAP;
          assert.ok(dist(objs[i], objs[j]) >= need - 1e-9,
            `${side}: ${objs[i].id} and ${objs[j].id} overlap (${dist(objs[i], objs[j]).toFixed(1)} < ${need})`);
        }
      }
    }
  });

  test(`pair ${pair.pair_id}: exactly 4 differences, each a single visible change`, () => {
    assert.strictEqual(pair.diffs.length, 4);
    assert.deepStrictEqual(pair.diffs.map((d) => d.diff_id), ['D1', 'D2', 'D3', 'D4']);
    const ref = byId(pair.reference);
    const cur = byId(pair.current);
    const changed = new Map();
    for (const id of new Set([...Object.keys(ref), ...Object.keys(cur)])) {
      const a = ref[id];
      const b = cur[id];
      if (!a) changed.set(id, ['added']);
      else if (!b) changed.set(id, ['removed']);
      else {
        const delta = visualDelta(a, b);
        assert.ok(!delta.includes('colour'), `${id}: colour changes between the images`);
        if (delta.length) changed.set(id, delta);
      }
    }
    // Every visible change is one of the four differences, and vice versa.
    assert.deepStrictEqual([...changed.keys()].sort(), pair.diffs.map((d) => d.obj_id).sort(),
      'changed objects = objects named by the differences');
    for (const d of pair.diffs) {
      assert.ok(TYPES.includes(d.type), 'type ' + d.type);
      assert.deepStrictEqual(changed.get(d.obj_id), [d.type], `${d.diff_id} changes exactly one property (${d.type})`);
      assert.ok(Number.isInteger(d.x) && Number.isInteger(d.y), d.diff_id + ' integer centre');
      assert.ok(d.x >= 0 && d.x <= W && d.y >= 0 && d.y <= H, d.diff_id + ' centre inside the image');
      assert.ok(['easy', 'medium', 'hard'].includes(d.difficulty));
      const a = ref[d.obj_id];
      const b = cur[d.obj_id];
      if (d.type === 'added') assert.deepStrictEqual([d.x, d.y], [b.x, b.y], 'added: centre of the new object');
      if (d.type === 'removed') assert.deepStrictEqual([d.x, d.y], [a.x, a.y], 'removed: centre of the old object');
      if (d.type === 'shape' || d.type === 'size') assert.deepStrictEqual([d.x, d.y], [a.x, a.y], d.type + ': object centre');
      if (d.type === 'moved') {
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        assert.ok(len >= 25 && len <= 70, `${d.diff_id} moved ${len.toFixed(1)} px (expected 25-70)`);
        assert.ok(Math.abs(d.x * 2 - (a.x + b.x)) <= 1 && Math.abs(d.y * 2 - (a.y + b.y)) <= 1, 'moved: centre is the midpoint');
        assert.ok(dist(d, a) <= TOL && dist(d, b) <= TOL, 'moved: both positions within the hit radius of the centre');
      }
      if (d.type === 'size') {
        const ratio = (b.size * b.scale) / (a.size * a.scale);
        assert.ok(Math.abs(ratio - 1) >= 0.35 - 1e-9, `${d.diff_id} size ratio ${ratio.toFixed(2)} (needs a change of 35% or more)`);
      }
      if (d.type === 'shape') assert.notStrictEqual(a.kind, b.kind);
    }
  });

  test(`pair ${pair.pair_id}: differences at least 60 px apart, at least 2 medium`, () => {
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < i; j++) {
        const d = dist(pair.diffs[i], pair.diffs[j]);
        assert.ok(d >= 60, `${pair.diffs[j].diff_id}-${pair.diffs[i].diff_id} only ${d.toFixed(1)} px apart`);
      }
    }
    assert.ok(pair.diffs.filter((d) => d.difficulty === 'medium').length >= 2);
    assert.ok(new Set(pair.diffs.map((d) => d.type)).size >= 3, 'at least 3 difference types');
  });

  test(`pair ${pair.pair_id}: SVG is well formed and draws every object once`, () => {
    for (const side of ['reference', 'current']) {
      const svg = S.renderSvg(pair, side, { id: 'vs-img-' + side });
      assert.deepStrictEqual(xmlProblems(svg), [], side);
      assert.ok(svg.includes('viewBox="0 0 480 360"'));
      assert.ok(svg.includes('id="vs-img-' + side + '"'));
      const ids = [...svg.matchAll(/data-oid="([^"]+)"/g)].map((m) => m[1]);
      assert.deepStrictEqual(ids, pair[side].map((o) => o.id), side + ': one group per object, in draw order');
      assert.ok(!/NaN|undefined|null/.test(svg), side + ': no NaN/undefined in the markup');
    }
  });
}

test('generator output is identical in a fresh node process', () => {
  const expr = (s) => JSON.stringify({
    pairs: [s.getPairs('A', 12), s.getPairs('B', 12), s.getPairs('practice')],
    svg: ALL.map((p) => s.renderSvg(p, 'reference') + s.renderSvg(p, 'current'))
  });
  const code = 'const S=require(' + JSON.stringify(STIM_PATH) + ');' +
    'const ALL=[].concat(S.getPairs("A",12),S.getPairs("B",12),S.getPairs("practice"));' +
    'process.stdout.write((' + expr.toString() + ')(S))';
  const other = execFileSync(process.execPath, ['-e', code], { encoding: 'utf8', maxBuffer: 1 << 27 });
  assert.strictEqual(other, expr(S));
});

test('analysis fixture (analysis/fixtures/truth.json) matches the generator', () => {
  // export-truth.js --check exits 1 if the committed fixture is out of date.
  execFileSync(process.execPath, [path.join(ROOT, 'tests', 'export-truth.js'), '--check'], { stdio: 'pipe' });
});

test('practice pairs are easier: no hard differences, at least one easy one', () => {
  for (const p of POOLS.practice) {
    const levels = p.diffs.map((d) => d.difficulty);
    assert.ok(!levels.includes('hard'), p.pair_id + ' ' + levels);
    assert.ok(levels.includes('easy'), p.pair_id + ' ' + levels);
  }
});

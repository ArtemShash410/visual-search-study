'use strict';
// Smoke tests for the image pair generator (js/stimuli.js).

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { execFileSync } = require('child_process');

const STIM_PATH = path.join(__dirname, '..', '..', 'js', 'stimuli.js');
const S = require(STIM_PATH);

const ALL = [].concat(S.getPairs('A', 12), S.getPairs('B', 12), S.getPairs('practice'));
const TYPES = ['added', 'removed', 'shape', 'moved', 'size'];

function d2(a, b) { return (a.x - b.x) ** 2 + (a.y - b.y) ** 2; }

test('pool sizes and ids', () => {
  assert.strictEqual(ALL.length, 26);
  assert.deepStrictEqual(S.getPairs('A', 12).map((p) => p.pair_id).slice(0, 3), ['A01', 'A02', 'A03']);
  assert.deepStrictEqual(S.getPairs('practice').map((p) => p.pair_id), ['P01', 'P02']);
  assert.deepStrictEqual(S.getPairs('A', 4), S.getPairs('A', 12).slice(0, 4));
});

test('every pair passes checkPair', () => {
  for (const p of ALL) {
    const c = S.checkPair(p);
    assert.ok(c.ok, c.errors.join('; '));
  }
});

test('four differences, allowed types, at least 60 px apart', () => {
  for (const p of ALL) {
    assert.strictEqual(p.diffs.length, 4, p.pair_id);
    assert.deepStrictEqual(p.diffs.map((d) => d.diff_id), ['D1', 'D2', 'D3', 'D4']);
    for (const d of p.diffs) assert.ok(TYPES.includes(d.type), d.type);
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < i; j++) assert.ok(d2(p.diffs[i], p.diffs[j]) >= 3600, p.pair_id);
    }
    assert.ok(p.diffs.filter((d) => d.difficulty === 'medium').length >= 2, p.pair_id);
  }
});

test('objects: 14-18 per image, inside the frame, no overlap, colour never changes', () => {
  for (const p of ALL) {
    for (const side of ['reference', 'current']) {
      const objs = p[side];
      assert.ok(objs.length >= 14 && objs.length <= 18, p.pair_id + ' ' + side + ' ' + objs.length);
      for (let i = 0; i < objs.length; i++) {
        const a = objs[i];
        const ra = a.size * a.scale;
        assert.ok(a.x - ra >= 28 - 1e-9 && a.y - ra >= 28 - 1e-9 && a.x + ra <= 452 + 1e-9 && a.y + ra <= 332 + 1e-9, a.id);
        for (let j = 0; j < i; j++) {
          const b = objs[j];
          const need = ra + b.size * b.scale + 8;
          assert.ok(d2(a, b) >= need * need - 1e-6, p.pair_id + ' overlap ' + a.id + '/' + b.id);
        }
      }
    }
    const cur = Object.fromEntries(p.current.map((o) => [o.id, o]));
    const changed = new Set(p.diffs.map((d) => d.obj_id));
    for (const a of p.reference) {
      const b = cur[a.id];
      if (!b) continue;
      assert.strictEqual(a.fill, b.fill, 'colour changed on ' + a.id);
      if (!changed.has(a.id)) assert.deepStrictEqual(a, b, 'unchanged object differs: ' + a.id);
    }
  }
});

test('moved and size differences meet the minimum change', () => {
  for (const p of ALL) {
    for (const d of p.diffs) {
      if (d.type === 'moved') {
        const len2 = d.detail.dx ** 2 + d.detail.dy ** 2;
        assert.ok(len2 >= 625 && len2 <= 4900, p.pair_id + ' ' + d.diff_id);
      }
      if (d.type === 'size') assert.ok(Math.abs(d.detail.scale - 1) >= 0.35 - 1e-9, p.pair_id + ' ' + d.diff_id);
    }
  }
});

test('svg has one group per object', () => {
  for (const p of ALL) {
    for (const side of ['reference', 'current']) {
      const svg = S.renderSvg(p, side);
      assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'));
      assert.ok(svg.includes('viewBox="0 0 480 360"'));
      assert.strictEqual((svg.match(/<g /g) || []).length, p[side].length);
    }
  }
});

test('same output in a fresh process', () => {
  const code = 'const S=require(' + JSON.stringify(STIM_PATH) + ');' +
    'process.stdout.write(JSON.stringify([S.getPairs("A",12),S.getPairs("B",12),S.getPairs("practice")]))';
  const other = execFileSync(process.execPath, ['-e', code], { encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.strictEqual(other, JSON.stringify([S.getPairs('A', 12), S.getPairs('B', 12), S.getPairs('practice')]));
});

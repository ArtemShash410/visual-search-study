/*
 * Seeded procedural image pairs for the visual search task.
 *
 * Every pair is built from integers only (seeded mulberry32 + Math.imul
 * hashing), so the same seeds give the same pictures on every machine.
 * Geometry never uses Math.random, Math.sin or Math.cos.
 *
 * Browser: window.VS.Stimuli and window.VS.rng.  Node: module.exports.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    var api = factory();
    root.VS = root.VS || {};
    root.VS.Stimuli = api;
    root.VS.rng = api.rng;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Seeded random numbers                                              */
  /* ------------------------------------------------------------------ */

  // Standard mulberry32; returns floats in [0, 1).
  function mulberry32(seed) {
    var a = seed | 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Mixes any number of integers into one unsigned 32-bit value.
  function hash() {
    var h = 0x9E3779B9 | 0;
    for (var i = 0; i < arguments.length; i++) {
      var k = arguments[i] | 0;
      k = Math.imul(k, 0xCC9E2D51);
      k = (k << 15) | (k >>> 17);
      k = Math.imul(k, 0x1B873593);
      h ^= k;
      h = (h << 13) | (h >>> 19);
      h = (Math.imul(h, 5) + 0xE6546B64) | 0;
    }
    h ^= arguments.length;
    h ^= h >>> 16;
    h = Math.imul(h, 0x85EBCA6B);
    h ^= h >>> 13;
    h = Math.imul(h, 0xC2B2AE35);
    h ^= h >>> 16;
    return h >>> 0;
  }

  function randInt(r, lo, hi) {
    return lo + Math.floor(r() * (hi - lo + 1));
  }

  function pick(r, arr) {
    return arr[Math.floor(r() * arr.length)];
  }

  function shuffle(r, arr) {
    var out = arr.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(r() * (i + 1));
      var tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  var rng = { mulberry32: mulberry32, hash: hash, int: randInt, pick: pick, shuffle: shuffle };

  /* ------------------------------------------------------------------ */
  /* Parameters and configuration                                       */
  /* ------------------------------------------------------------------ */

  var DEFAULT_PARAMS = {
    width: 480, height: 360, margin: 28,
    nObjects: [14, 18], objSize: [18, 34], minGap: 8,
    diffMinDist: 60, moveRange: [25, 70], sizeDelta: [0.35, 0.55],
    maxSameType: 2, minDistinctTypes: 3, minMedium: 2,
    // at most this many differences in one quarter of the image
    maxPerQuadrant: 2,
    // levels drawn for the differences beyond the required medium ones
    extraLevels: ['easy', 'medium', 'hard'],
    // the same for the practice pairs (easier: no hard differences)
    practiceExtraLevels: ['easy'],
    // largest radius an enlarged object may reach (keeps it clickable)
    maxGrownRadius: 46,
    // smallest radius a shrunk object may reach
    minShrunkRadius: 9
  };

  var DEFAULT_SEEDS = { A: 1101, B: 2202, practice: 3303, schedule: 4404 };
  var SET_PREFIX = { A: 'A', B: 'B', practice: 'P' };
  var KINDS = ['circle', 'rrect', 'triangle', 'star', 'house', 'tree'];
  var TYPES = ['added', 'removed', 'shape', 'moved', 'size'];
  var PALETTE = ['#e4572e', '#f2a541', '#2a9d8f', '#3d5a80', '#8e5bd6',
    '#5cae4a', '#e0607e', '#b07d48', '#1f9bd1', '#c9b21c'];

  // Kind pairs that look alike; a change between them is harder to see.
  var SIMILAR = {
    circle: ['tree'], tree: ['circle'],
    rrect: ['house'], house: ['rrect', 'triangle'],
    triangle: ['star', 'house'], star: ['triangle']
  };

  function globalConfig() {
    try {
      // eslint-disable-next-line no-undef
      if (typeof CONFIG !== 'undefined' && CONFIG) return CONFIG;
    } catch (e) { /* not defined */ }
    var g = typeof globalThis !== 'undefined' ? globalThis : {};
    return g.CONFIG || null;
  }

  function resolveConfig(cfg) {
    var c = cfg || globalConfig() || {};
    return {
      seeds: Object.assign({}, DEFAULT_SEEDS, c.SEEDS || {}),
      poolSize: c.POOL_SIZE || 12,
      nPractice: c.N_PRACTICE_PAIRS || 2,
      stim: c.STIM || {}
    };
  }

  function resolveParams(params, cfg) {
    return Object.assign({}, DEFAULT_PARAMS, resolveConfig(cfg).stim, params || {});
  }

  /* ------------------------------------------------------------------ */
  /* Integer geometry helpers                                           */
  /* ------------------------------------------------------------------ */

  // Effective radius in hundredths of a pixel (size * scale), integer.
  function radius100(obj) {
    return obj.size * Math.round(obj.scale * 100);
  }

  function dist2(ax, ay, bx, by) {
    var dx = ax - bx, dy = ay - by;
    return dx * dx + dy * dy;
  }

  // True when two bounding circles keep at least `gap` px between them.
  function clearOf(ax, ay, ar100, bx, by, br100, gap) {
    var need = ar100 + br100 + gap * 100;
    return dist2(ax, ay, bx, by) * 10000 >= need * need;
  }

  function quadrant(x, y, p) {
    return (x * 2 < p.width ? 0 : 1) + (y * 2 < p.height ? 0 : 2);
  }

  function insideMargin(x, y, r100, p) {
    var m = p.margin * 100;
    return x * 100 - r100 >= m && y * 100 - r100 >= m &&
      (p.width - x) * 100 - r100 >= m && (p.height - y) * 100 - r100 >= m;
  }

  /* ------------------------------------------------------------------ */
  /* Difficulty                                                         */
  /* ------------------------------------------------------------------ */

  function isSimilar(a, b) {
    return (SIMILAR[a] || []).indexOf(b) >= 0;
  }

  // Integer measures of a difference, used for labels and scores.
  function diffMeasure(diff) {
    var d = diff.detail || {};
    switch (diff.type) {
      case 'added':
      case 'removed':
        return { size: d.size };
      case 'moved':
        return { d2: d.dx * d.dx + d.dy * d.dy };
      case 'size':
        return { pct: Math.abs(Math.round(d.scale * 100) - 100) };
      case 'shape':
        return { similar: isSimilar(d.from_kind, d.to_kind) };
    }
    return {};
  }

  function classifyDiff(diff) {
    var m = diffMeasure(diff);
    switch (diff.type) {
      case 'added':
      case 'removed':
        if (m.size >= 28) return 'easy';
        if (m.size <= 20) return 'hard';
        return 'medium';
      case 'moved':
        if (m.d2 >= 2500) return 'easy';
        if (m.d2 < 1225) return 'hard';
        return 'medium';
      case 'size':
        if (m.pct >= 50) return 'easy';
        if (m.pct < 42) return 'hard';
        return 'medium';
      case 'shape':
        return m.similar ? 'medium' : 'easy';
    }
    return 'medium';
  }

  // Score in [0, 1]: easy 0-0.32, medium 0.34-0.66, hard 0.68-1.
  function difficultyScore(diff, level) {
    var m = diffMeasure(diff);
    var f = 0.5;
    function frac(v, best, worst) {
      if (best === worst) return 0.5;
      var x = (best - v) / (best - worst);
      return x < 0 ? 0 : (x > 1 ? 1 : x);
    }
    if (diff.type === 'added' || diff.type === 'removed') {
      f = level === 'easy' ? frac(m.size, 34, 28) : level === 'medium' ? frac(m.size, 27, 21) : frac(m.size, 20, 18);
    } else if (diff.type === 'moved') {
      f = level === 'easy' ? frac(m.d2, 4900, 2500) : level === 'medium' ? frac(m.d2, 2496, 1225) : frac(m.d2, 1224, 625);
    } else if (diff.type === 'size') {
      f = level === 'easy' ? frac(m.pct, 55, 50) : level === 'medium' ? frac(m.pct, 49, 42) : frac(m.pct, 41, 35);
    }
    var base = level === 'easy' ? 0 : level === 'medium' ? 0.34 : 0.68;
    return Math.round((base + f * 0.32) * 100) / 100;
  }

  // Integer ranges that produce each level, per difference type.
  function sizeBand(level, p) {
    var lo = p.objSize[0], hi = p.objSize[1];
    if (level === 'easy') return [Math.max(lo, 28), hi];
    if (level === 'hard') return [lo, Math.min(hi, 20)];
    return [Math.max(lo, 21), Math.min(hi, 27)];
  }

  function moveBand2(level, p) {
    var lo = p.moveRange[0] * p.moveRange[0], hi = p.moveRange[1] * p.moveRange[1];
    if (level === 'easy') return [Math.max(lo, 2500), hi];
    if (level === 'hard') return [lo, Math.min(hi, 1224)];
    return [Math.max(lo, 1225), Math.min(hi, 2499)];
  }

  function scaleBandPct(level, p) {
    var lo = Math.round(p.sizeDelta[0] * 100), hi = Math.round(p.sizeDelta[1] * 100);
    if (level === 'easy') return [Math.max(lo, 50), hi];
    if (level === 'hard') return [lo, Math.min(hi, 41)];
    return [Math.max(lo, 42), Math.min(hi, 49)];
  }

  /* ------------------------------------------------------------------ */
  /* Pair generation                                                    */
  /* ------------------------------------------------------------------ */

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function planDiffs(r, p) {
    var types, counts, distinct, tries = 0;
    do {
      types = [];
      for (var i = 0; i < 4; i++) types.push(pick(r, TYPES));
      counts = {};
      distinct = 0;
      var maxSame = 0;
      for (i = 0; i < 4; i++) {
        counts[types[i]] = (counts[types[i]] || 0) + 1;
        if (counts[types[i]] === 1) distinct++;
        if (counts[types[i]] > maxSame) maxSame = counts[types[i]];
      }
      tries++;
    } while ((maxSame > p.maxSameType || distinct < p.minDistinctTypes) && tries < 200);

    var levels = [];
    for (var k = 0; k < 4; k++) levels.push(k < p.minMedium ? 'medium' : pick(r, p.extraLevels));
    // shape changes cannot be 'hard': reshuffle until none is
    var plan;
    for (var t = 0; t < 30; t++) {
      var lv = shuffle(r, levels);
      plan = types.map(function (ty, idx) { return { type: ty, level: lv[idx] }; });
      var bad = plan.some(function (d) { return d.type === 'shape' && d.level === 'hard'; });
      if (!bad) return plan;
    }
    plan.forEach(function (d) { if (d.type === 'shape' && d.level === 'hard') d.level = 'medium'; });
    return plan;
  }

  function placeScene(r, p, nRef) {
    var objs = [];
    var bag = [];
    for (var i = 0; i < nRef; i++) {
      if (bag.length === 0) bag = shuffle(r, KINDS);
      var kind = bag.pop();
      var size = randInt(r, p.objSize[0], p.objSize[1]);
      var placed = false;
      for (var t = 0; t < 400 && !placed; t++) {
        var x = randInt(r, p.margin + size, p.width - p.margin - size);
        var y = randInt(r, p.margin + size, p.height - p.margin - size);
        var ok = true;
        for (var j = 0; j < objs.length; j++) {
          if (!clearOf(x, y, size * 100, objs[j].x, objs[j].y, radius100(objs[j]), p.minGap)) { ok = false; break; }
        }
        if (ok) {
          objs.push({ id: 'o' + (i + 1), kind: kind, x: x, y: y, size: size, scale: 1, fill: pick(r, PALETTE) });
          placed = true;
        }
      }
      if (!placed) return null;
    }
    return objs;
  }

  // Tries to build one pair from one random stream; returns null if that does not work out.
  function buildPair(r, setName, index0, p) {
    var plan = planDiffs(r, p);
    var nAdd = 0, nRem = 0;
    plan.forEach(function (d) { if (d.type === 'added') nAdd++; if (d.type === 'removed') nRem++; });
    var lo = p.nObjects[0] + Math.max(0, nRem - nAdd);
    var hi = p.nObjects[1] - Math.max(0, nAdd - nRem);
    if (lo > hi) return null;
    var nRef = randInt(r, lo, hi);

    var ref = placeScene(r, p, nRef);
    if (!ref) return null;

    // Circles that new or changed objects must keep clear of: every
    // reference object plus every changed state placed so far.
    var occupants = ref.map(function (o) { return { x: o.x, y: o.y, r100: radius100(o), owner: o.id }; });
    var used = {};
    var centres = [];
    var diffs = [];
    var nextId = nRef + 1;

    function freeAt(x, y, r100, owner) {
      if (!insideMargin(x, y, r100, p)) return false;
      for (var i = 0; i < occupants.length; i++) {
        var c = occupants[i];
        if (c.owner === owner) continue;
        if (!clearOf(x, y, r100, c.x, c.y, c.r100, p.minGap)) return false;
      }
      return true;
    }
    function farFromDiffs(x, y) {
      var md2 = p.diffMinDist * p.diffMinDist;
      var sameQuadrant = 0;
      for (var i = 0; i < centres.length; i++) {
        if (dist2(x, y, centres[i][0], centres[i][1]) < md2) return false;
        if (quadrant(centres[i][0], centres[i][1], p) === quadrant(x, y, p)) sameQuadrant++;
      }
      return sameQuadrant < p.maxPerQuadrant;
    }
    function candidates(filter) {
      return shuffle(r, ref.filter(function (o) { return !used[o.id] && filter(o); }));
    }

    var order = shuffle(r, plan);
    for (var di = 0; di < order.length; di++) {
      var spec = order[di];
      var diff = null;
      var list, k, o;

      if (spec.type === 'removed') {
        var sb = sizeBand(spec.level, p);
        list = candidates(function (o) { return o.size >= sb[0] && o.size <= sb[1]; });
        for (k = 0; k < list.length && !diff; k++) {
          o = list[k];
          if (!farFromDiffs(o.x, o.y)) continue;
          diff = { type: 'removed', x: o.x, y: o.y, obj_id: o.id, detail: { kind: o.kind, size: o.size } };
          used[o.id] = true;
        }
      } else if (spec.type === 'added') {
        var ab = sizeBand(spec.level, p);
        if (ab[0] > ab[1]) return null;
        var size = randInt(r, ab[0], ab[1]);
        var kind = pick(r, KINDS);
        for (k = 0; k < 600 && !diff; k++) {
          var x = randInt(r, p.margin + size, p.width - p.margin - size);
          var y = randInt(r, p.margin + size, p.height - p.margin - size);
          if (!farFromDiffs(x, y) || !freeAt(x, y, size * 100, null)) continue;
          var nid = 'o' + (nextId++);
          var added = { id: nid, kind: kind, x: x, y: y, size: size, scale: 1, fill: pick(r, PALETTE) };
          occupants.push({ x: x, y: y, r100: size * 100, owner: nid });
          diff = { type: 'added', x: x, y: y, obj_id: nid, detail: { kind: kind, size: size }, obj: added };
        }
      } else if (spec.type === 'shape') {
        list = candidates(function () { return true; });
        for (k = 0; k < list.length && !diff; k++) {
          o = list[k];
          if (!farFromDiffs(o.x, o.y)) continue;
          var sim = SIMILAR[o.kind];
          var options = spec.level === 'medium' ? sim : KINDS.filter(function (kd) { return kd !== o.kind && sim.indexOf(kd) < 0; });
          if (!options.length) continue;
          var to = pick(r, options);
          diff = { type: 'shape', x: o.x, y: o.y, obj_id: o.id, detail: { from_kind: o.kind, to_kind: to } };
          used[o.id] = true;
        }
      } else if (spec.type === 'moved') {
        var mb = moveBand2(spec.level, p);
        if (mb[0] > mb[1]) return null;
        var maxD = p.moveRange[1];
        list = candidates(function () { return true; });
        for (k = 0; k < list.length && !diff; k++) {
          o = list[k];
          for (var t = 0; t < 40 && !diff; t++) {
            // even offsets keep the midpoint on whole pixels
            var dx = 2 * randInt(r, -(maxD >> 1), maxD >> 1);
            var dy = 2 * randInt(r, -(maxD >> 1), maxD >> 1);
            var d2 = dx * dx + dy * dy;
            if (d2 < mb[0] || d2 > mb[1]) continue;
            var nx = o.x + dx, ny = o.y + dy;
            var mx = o.x + dx / 2, my = o.y + dy / 2;
            if (!farFromDiffs(mx, my) || !freeAt(nx, ny, radius100(o), o.id)) continue;
            occupants.push({ x: nx, y: ny, r100: radius100(o), owner: o.id });
            diff = { type: 'moved', x: mx, y: my, obj_id: o.id,
              detail: { dx: dx, dy: dy, from_x: o.x, from_y: o.y, to_x: nx, to_y: ny } };
            used[o.id] = true;
          }
        }
      } else if (spec.type === 'size') {
        var pb = scaleBandPct(spec.level, p);
        if (pb[0] > pb[1]) return null;
        list = candidates(function () { return true; });
        for (k = 0; k < list.length && !diff; k++) {
          o = list[k];
          if (!farFromDiffs(o.x, o.y)) continue;
          var pct = randInt(r, pb[0], pb[1]);
          var grow = r() < 0.5;
          var tries = [grow ? 100 + pct : 100 - pct, grow ? 100 - pct : 100 + pct];
          for (var q = 0; q < 2 && !diff; q++) {
            var sc = tries[q];
            var r100 = o.size * sc;
            if (sc > 100 && (r100 > p.maxGrownRadius * 100 || !freeAt(o.x, o.y, r100, o.id))) continue;
            if (sc < 100 && r100 < p.minShrunkRadius * 100) continue;
            if (sc > 100) occupants.push({ x: o.x, y: o.y, r100: r100, owner: o.id });
            diff = { type: 'size', x: o.x, y: o.y, obj_id: o.id, detail: { scale: sc / 100, from_size: o.size } };
            used[o.id] = true;
          }
        }
      }

      if (!diff) return null;
      diff.difficulty = classifyDiff(diff);
      if (diff.difficulty !== spec.level) return null;
      diff.difficulty_score = difficultyScore(diff, diff.difficulty);
      centres.push([diff.x, diff.y]);
      diffs.push(diff);
    }

    // Current image: reference objects with the changes applied.
    var byObj = {};
    diffs.forEach(function (d) { byObj[d.obj_id] = d; });
    var current = [];
    ref.forEach(function (o) {
      var d = byObj[o.id];
      if (!d) { current.push(Object.assign({}, o)); return; }
      if (d.type === 'removed') return;
      var c = Object.assign({}, o);
      if (d.type === 'shape') c.kind = d.detail.to_kind;
      if (d.type === 'moved') { c.x = d.detail.to_x; c.y = d.detail.to_y; }
      if (d.type === 'size') c.scale = d.detail.scale;
      current.push(c);
    });
    diffs.forEach(function (d) { if (d.type === 'added') current.push(d.obj); });

    var number = index0 + 1;
    return {
      pair_id: SET_PREFIX[setName] + pad2(number),
      set: setName,
      index: index0,
      pair_number: number,
      width: p.width,
      height: p.height,
      reference: ref,
      current: current,
      diffs: diffs.map(function (d, i) {
        return {
          diff_id: 'D' + (i + 1), type: d.type, x: d.x, y: d.y, obj_id: d.obj_id,
          difficulty: d.difficulty, difficulty_score: d.difficulty_score, detail: d.detail
        };
      })
    };
  }

  function generatePair(setName, index0, params, cfg) {
    if (!SET_PREFIX[setName]) throw new Error('Unknown image set: ' + setName);
    var p = resolveParams(params, cfg);
    if (setName === 'practice') p = Object.assign({}, p, { extraLevels: p.practiceExtraLevels });
    var seeds = resolveConfig(cfg).seeds;
    var pairSeed = hash(seeds[setName], index0);
    for (var attempt = 0; attempt < 500; attempt++) {
      var r = mulberry32(attempt === 0 ? pairSeed : hash(pairSeed, attempt));
      var pair = buildPair(r, setName, index0, p);
      if (pair && checkPair(pair, p).ok) return pair;
    }
    throw new Error('Could not generate pair ' + setName + ' #' + (index0 + 1) + ' with these parameters');
  }

  var cache = {};

  function getPairs(setName, n, cfg) {
    var c = resolveConfig(cfg);
    var limit = setName === 'practice' ? c.nPractice : c.poolSize;
    if (n === undefined || n === null) n = limit;
    if (!(n >= 1 && n <= limit && n === Math.floor(n))) {
      throw new Error('getPairs: n must be an integer from 1 to ' + limit + ' for set ' + setName);
    }
    var p = resolveParams(null, cfg);
    var key = setName + '|' + c.seeds[setName] + '|' + JSON.stringify(p);
    var list = cache[key] || (cache[key] = []);
    for (var i = 0; i < n; i++) {
      if (!list[i]) list[i] = generatePair(setName, i, null, cfg);
    }
    return list.slice(0, n);
  }

  /* ------------------------------------------------------------------ */
  /* Validation                                                         */
  /* ------------------------------------------------------------------ */

  function isInt(v) { return typeof v === 'number' && v === Math.floor(v) && isFinite(v); }

  function checkPair(pair, params) {
    var p = Object.assign({}, DEFAULT_PARAMS, params || {});
    var errors = [];
    function err(msg) { errors.push(pair.pair_id + ': ' + msg); }

    if (pair.width !== p.width || pair.height !== p.height) err('wrong image size');
    if (!/^[ABP]\d\d$/.test(pair.pair_id)) err('bad pair_id');

    ['reference', 'current'].forEach(function (side) {
      var objs = pair[side] || [];
      if (objs.length < p.nObjects[0] || objs.length > p.nObjects[1]) err(side + ' has ' + objs.length + ' objects');
      var seen = {};
      objs.forEach(function (o, i) {
        if (seen[o.id]) err(side + ' duplicate id ' + o.id);
        seen[o.id] = true;
        if (KINDS.indexOf(o.kind) < 0) err('unknown kind ' + o.kind);
        if (!isInt(o.x) || !isInt(o.y) || !isInt(o.size)) err(o.id + ' has non-integer geometry');
        if (!/^#[0-9a-f]{6}$/.test(o.fill)) err(o.id + ' bad fill');
        if (!insideMargin(o.x, o.y, radius100(o), p)) err(side + ' ' + o.id + ' outside margin');
        for (var j = 0; j < i; j++) {
          var q = objs[j];
          if (!clearOf(o.x, o.y, radius100(o), q.x, q.y, radius100(q), p.minGap)) err(side + ' overlap ' + q.id + '/' + o.id);
        }
      });
    });

    var diffs = pair.diffs || [];
    if (diffs.length !== 4) err('has ' + diffs.length + ' differences');
    var typeCount = {}, distinct = 0, nMedium = 0, byObj = {};
    diffs.forEach(function (d, i) {
      if (d.diff_id !== 'D' + (i + 1)) err('diff id ' + d.diff_id + ' out of order');
      if (TYPES.indexOf(d.type) < 0) err('unknown diff type ' + d.type);
      if (!isInt(d.x) || !isInt(d.y)) err(d.diff_id + ' centre not integer');
      typeCount[d.type] = (typeCount[d.type] || 0) + 1;
      if (typeCount[d.type] === 1) distinct++;
      if (d.difficulty === 'medium') nMedium++;
      if (classifyDiff(d) !== d.difficulty) err(d.diff_id + ' difficulty label mismatch');
      if (byObj[d.obj_id]) err('two differences on ' + d.obj_id);
      byObj[d.obj_id] = d;
      for (var j = 0; j < i; j++) {
        if (dist2(d.x, d.y, diffs[j].x, diffs[j].y) < p.diffMinDist * p.diffMinDist) {
          err(diffs[j].diff_id + ' and ' + d.diff_id + ' closer than ' + p.diffMinDist + ' px');
        }
      }
    });
    Object.keys(typeCount).forEach(function (t) { if (typeCount[t] > p.maxSameType) err('too many ' + t); });
    var perQuadrant = [0, 0, 0, 0];
    diffs.forEach(function (d) { perQuadrant[quadrant(d.x, d.y, p)]++; });
    if (Math.max.apply(null, perQuadrant) > p.maxPerQuadrant) err('too many differences in one quarter of the image');
    if (distinct < p.minDistinctTypes) err('only ' + distinct + ' difference types');
    if (nMedium < p.minMedium) err('only ' + nMedium + ' medium differences');

    // Every object that differs between the images must belong to exactly
    // one difference, and colour never changes.
    var refMap = {}, curMap = {};
    (pair.reference || []).forEach(function (o) { refMap[o.id] = o; });
    (pair.current || []).forEach(function (o) { curMap[o.id] = o; });
    var ids = Object.keys(refMap).concat(Object.keys(curMap).filter(function (id) { return !refMap[id]; }));
    ids.forEach(function (id) {
      var a = refMap[id], b = curMap[id], d = byObj[id];
      if (a && !b) {
        if (!d || d.type !== 'removed') err(id + ' missing from current without a removed difference');
        else if (d.x !== a.x || d.y !== a.y || d.detail.size !== a.size) err(d.diff_id + ' removed centre/size mismatch');
        return;
      }
      if (!a && b) {
        if (!d || d.type !== 'added') err(id + ' only in current without an added difference');
        else if (d.x !== b.x || d.y !== b.y || d.detail.size !== b.size) err(d.diff_id + ' added centre/size mismatch');
        return;
      }
      if (a.fill !== b.fill) err(id + ' colour differs');
      var changed = [];
      if (a.kind !== b.kind) changed.push('shape');
      if (a.x !== b.x || a.y !== b.y) changed.push('moved');
      if (a.scale !== b.scale || a.size !== b.size) changed.push('size');
      if (!d) {
        if (changed.length) err(id + ' changed without a difference');
        return;
      }
      if (changed.length !== 1 || changed[0] !== d.type) {
        err(d.diff_id + ' (' + d.type + ') does not match object change [' + changed.join(',') + ']');
        return;
      }
      if (d.type === 'moved') {
        var dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
        var lo = p.moveRange[0], hi = p.moveRange[1];
        if (d2 < lo * lo || d2 > hi * hi) err(d.diff_id + ' displacement out of range');
        if (d.x * 2 !== a.x + b.x || d.y * 2 !== a.y + b.y) err(d.diff_id + ' centre is not the midpoint');
        if (d.detail.dx !== dx || d.detail.dy !== dy) err(d.diff_id + ' detail mismatch');
      } else {
        if (d.x !== a.x || d.y !== a.y) err(d.diff_id + ' centre mismatch');
      }
      if (d.type === 'size') {
        var pct = Math.abs(Math.round(b.scale * 100) - 100);
        if (pct < Math.round(p.sizeDelta[0] * 100) || pct > Math.round(p.sizeDelta[1] * 100)) err(d.diff_id + ' size ratio out of range');
        if (a.scale !== 1) err(d.diff_id + ' reference scale must be 1');
        if (Math.round(d.detail.scale * 100) !== Math.round(b.scale * 100)) err(d.diff_id + ' detail mismatch');
      }
      if (d.type === 'shape' && (d.detail.from_kind !== a.kind || d.detail.to_kind !== b.kind)) err(d.diff_id + ' detail mismatch');
    });

    return { ok: errors.length === 0, errors: errors };
  }

  /* ------------------------------------------------------------------ */
  /* SVG rendering                                                      */
  /* ------------------------------------------------------------------ */

  var STROKE = ' stroke="#333333" stroke-width="1.5" stroke-linejoin="round"';
  var TRUNK = '#7a5534';
  var ROOF = '#8a3b2e';
  // Unit 5-point star, outer radius 1 then inner radius 0.45 (constant table).
  var STAR = [[0, -1], [0.264503, -0.364058], [0.951057, -0.309017], [0.427975, 0.139058],
    [0.587785, 0.809017], [0, 0.45], [-0.587785, 0.809017], [-0.427975, 0.139058],
    [-0.951057, -0.309017], [-0.264503, -0.364058]];

  function f1(v) { return Math.round(v * 10) / 10; }

  function points(cx, cy, s, list) {
    return list.map(function (pt) { return f1(cx + pt[0] * s) + ',' + f1(cy + pt[1] * s); }).join(' ');
  }

  function rect(x0, y0, x1, y1, fill, extra) {
    return '<rect x="' + f1(x0) + '" y="' + f1(y0) + '" width="' + f1(x1 - x0) + '" height="' + f1(y1 - y0) +
      '" fill="' + fill + '"' + (extra || '') + '/>';
  }

  function drawObject(o) {
    var s = o.size * Math.round(o.scale * 100) / 100;
    var x = o.x, y = o.y, body;
    switch (o.kind) {
      case 'circle':
        body = '<circle cx="' + x + '" cy="' + y + '" r="' + f1(0.82 * s) + '" fill="' + o.fill + '"' + STROKE + '/>';
        break;
      case 'rrect':
        body = rect(x - 0.8 * s, y - 0.6 * s, x + 0.8 * s, y + 0.6 * s, o.fill,
          ' rx="' + f1(0.2 * s) + '"' + STROKE);
        break;
      case 'triangle':
        body = '<polygon points="' + points(x, y, s, [[0, -1], [0.866025, 0.5], [-0.866025, 0.5]]) +
          '" fill="' + o.fill + '"' + STROKE + '/>';
        break;
      case 'star':
        body = '<polygon points="' + points(x, y, s, STAR) + '" fill="' + o.fill + '"' + STROKE + '/>';
        break;
      case 'house':
        body = rect(x - 0.62 * s, y - 0.12 * s, x + 0.62 * s, y + 0.72 * s, o.fill, STROKE) +
          '<polygon points="' + points(x, y, s, [[-0.8, -0.12], [0, -0.82], [0.8, -0.12]]) +
          '" fill="' + ROOF + '"' + STROKE + '/>' +
          rect(x - 0.14 * s, y + 0.3 * s, x + 0.14 * s, y + 0.72 * s, '#ffffff', ' fill-opacity="0.75"');
        break;
      case 'tree':
        body = rect(x - 0.13 * s, y + 0.1 * s, x + 0.13 * s, y + 0.9 * s, TRUNK, STROKE) +
          '<circle cx="' + x + '" cy="' + f1(y - 0.3 * s) + '" r="' + f1(0.6 * s) + '" fill="' + o.fill + '"' + STROKE + '/>';
        break;
      default:
        body = '';
    }
    return '<g data-oid="' + o.id + '" data-kind="' + o.kind + '">' + body + '</g>';
  }

  function renderSvg(pair, side, opts) {
    opts = opts || {};
    var w = pair.width, h = pair.height;
    var objs = side === 'current' ? pair.current : pair.reference;
    var id = opts.id || (opts.idPrefix ? opts.idPrefix + side : '');
    var out = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h + '"' +
      ' width="' + (opts.width || w) + '" height="' + (opts.height || h) + '"' +
      (id ? ' id="' + id + '"' : '') +
      ' class="vs-img vs-img-' + side + (opts.className ? ' ' + opts.className : '') + '"' +
      ' data-pair-id="' + pair.pair_id + '" data-side="' + side + '">' +
      '<rect x="0" y="0" width="' + w + '" height="' + h + '" fill="#fbf8f1" stroke="#8c8c8c" stroke-width="2"/>';
    for (var i = 0; i < objs.length; i++) out += drawObject(objs[i]);
    return out + '</svg>';
  }

  // Compact ground-truth record used in trial data.
  function truthOf(pair) {
    return {
      pair_id: pair.pair_id,
      diffs: pair.diffs.map(function (d) { return { diff_id: d.diff_id, type: d.type, x: d.x, y: d.y }; })
    };
  }

  return {
    rng: rng,
    DEFAULT_PARAMS: DEFAULT_PARAMS,
    DEFAULT_SEEDS: DEFAULT_SEEDS,
    KINDS: KINDS,
    TYPES: TYPES,
    getPairs: getPairs,
    generatePair: generatePair,
    checkPair: checkPair,
    classifyDiff: classifyDiff,
    renderSvg: renderSvg,
    truthOf: truthOf
  };
});

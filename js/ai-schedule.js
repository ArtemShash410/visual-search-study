/*
 * Mark schedule for the assistant marks: which differences get a mark,
 * which differences stay unmarked, and which unchanged objects get a mark.
 * Fully deterministic (seeded); the same for every participant.
 *
 * Pairs and settings are passed in as arguments. When pairs are omitted,
 * VS.Stimuli is looked up at call time (not at load time).
 *
 * Browser: window.VS.Schedule.  Node: module.exports.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(function () { return require('./stimuli.js'); });
  } else {
    root.VS = root.VS || {};
    root.VS.Schedule = factory(function () { return root.VS && root.VS.Stimuli; });
  }
})(typeof self !== 'undefined' ? self : this, function (getStimuli) {
  'use strict';

  var DEFAULTS = {
    SEEDS: { A: 1101, B: 2202, practice: 3303, schedule: 4404 },
    POOL_SIZE: 12,
    N_ERROR_FREE_AI_PAIRS: 2,
    MAX_ERRORS_PER_PAIR: 2,
    ERRORS_PER_12_PAIRS: 5,
    N_MISS: null,
    N_FALSE: null,
    FALSE_MARK_MIN_DIST_PX: 80
  };
  var HARD_MIN_DIST = 60;   // floor for marks on unchanged objects
  var MARK_MIN_GAP = 60;    // between any two marks
  var SET_ID = { A: 1, B: 2, practice: 3 };

  function globalConfig() {
    try {
      // eslint-disable-next-line no-undef
      if (typeof CONFIG !== 'undefined' && CONFIG) return CONFIG;
    } catch (e) { /* not defined */ }
    var g = typeof globalThis !== 'undefined' ? globalThis : {};
    return g.CONFIG || null;
  }

  function resolve(cfg) {
    var c = cfg || globalConfig() || {};
    var out = {};
    Object.keys(DEFAULTS).forEach(function (k) {
      out[k] = (c[k] === undefined) ? DEFAULTS[k] : c[k];
    });
    out.SEEDS = Object.assign({}, DEFAULTS.SEEDS, c.SEEDS || {});
    out._raw = c;
    return out;
  }

  function rngApi() {
    var S = getStimuli();
    if (!S || !S.rng) throw new Error('VS.Stimuli must be loaded before a mark schedule is built');
    return S.rng;
  }

  function isInt(v) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v; }

  // n_miss = n_false = round(ERRORS_PER_12_PAIRS * n / 12), half rounded up,
  // computed with integers only. N_MISS / N_FALSE override when set.
  function errorCounts(n, cfg) {
    var c = resolve(cfg);
    var e = c.ERRORS_PER_12_PAIRS;
    var formula = Math.floor((2 * e * n + 12) / 24);
    return {
      n_miss: isInt(c.N_MISS) ? c.N_MISS : formula,
      n_false: isInt(c.N_FALSE) ? c.N_FALSE : formula
    };
  }

  function dist2(ax, ay, bx, by) {
    var dx = ax - bx, dy = ay - by;
    return dx * dx + dy * dy;
  }

  // Splits the error slots over the eligible pairs: counts differ by at
  // most one, and a pair with two slots gets one of each kind if possible.
  function dealErrors(r, R, eligible, nMiss, nFalse, maxPer) {
    var total = nMiss + nFalse;
    var E = eligible.length;
    if (total > 0 && E === 0) {
      throw new Error('Mark schedule: no eligible pairs for ' + total + ' errors (all pairs are error-free)');
    }
    if (total > maxPer * E) {
      throw new Error('Mark schedule: ' + total + ' errors do not fit into ' + E +
        ' eligible pairs with at most ' + maxPer + ' per pair');
    }
    var order = R.shuffle(r, eligible);
    var base = E ? Math.floor(total / E) : 0;
    var extra = E ? total % E : 0;
    var left = { miss: nMiss, false: nFalse };
    var toggle = 'miss';
    var plan = {};
    order.forEach(function (idx, pos) {
      var count = base + (pos < extra ? 1 : 0);
      var kinds = [];
      for (var s = 0; s < count; s++) {
        var kind;
        var prev = kinds[kinds.length - 1];
        var other = prev === 'miss' ? 'false' : 'miss';
        if (prev && left[other] > 0) kind = other;
        else if (left.miss > left.false) kind = 'miss';
        else if (left.false > left.miss) kind = 'false';
        else { kind = toggle; toggle = toggle === 'miss' ? 'false' : 'miss'; }
        if (left[kind] <= 0) kind = kind === 'miss' ? 'false' : 'miss';
        left[kind]--;
        kinds.push(kind);
      }
      plan[idx] = {
        miss: kinds.filter(function (k) { return k === 'miss'; }).length,
        false: kinds.filter(function (k) { return k === 'false'; }).length
      };
    });
    return plan;
  }

  // Unmarked differences: medium ones first (seeded order), then the
  // ones whose score is closest to 0.5.
  function chooseMissed(r, R, pair, k) {
    if (k <= 0) return [];
    var medium = R.shuffle(r, pair.diffs.filter(function (d) { return d.difficulty === 'medium'; }));
    var rest = pair.diffs.filter(function (d) { return d.difficulty !== 'medium'; }).slice()
      .sort(function (a, b) {
        var da = Math.round(Math.abs(a.difficulty_score - 0.5) * 100);
        var db = Math.round(Math.abs(b.difficulty_score - 0.5) * 100);
        return da - db || (a.diff_id < b.diff_id ? -1 : 1);
      });
    var pool = medium.concat(rest);
    if (k > pool.length) throw new Error('Mark schedule: pair ' + pair.pair_id + ' has too few differences to leave ' + k + ' unmarked');
    return pool.slice(0, k).map(function (d) { return d.diff_id; });
  }

  // Marks on unchanged objects: larger objects first (seeded tie-break),
  // far from every true difference and from every other mark.
  function chooseFalseMarks(r, R, pair, k, prefDist) {
    if (k <= 0) return [];
    var changed = {};
    pair.diffs.forEach(function (d) { changed[d.obj_id] = true; });
    var unchanged = pair.current.filter(function (o) { return !changed[o.id]; });
    var sizes = pair.current.map(function (o) { return o.size; }).sort(function (a, b) { return a - b; });
    var median = sizes[(sizes.length - 1) >> 1];
    var keyed = unchanged.map(function (o) { return { o: o, key: r() }; });
    keyed.sort(function (a, b) { return b.o.size - a.o.size || a.key - b.key; });
    var ranked = keyed.map(function (e) { return e.o; });

    var tiers = [
      { minSize: median, dist: prefDist },
      { minSize: median, dist: HARD_MIN_DIST },
      { minSize: 0, dist: prefDist },
      { minSize: 0, dist: HARD_MIN_DIST }
    ];
    var chosen = [];
    for (var t = 0; t < tiers.length && chosen.length < k; t++) {
      var tier = tiers[t];
      var d2min = tier.dist * tier.dist;
      for (var i = 0; i < ranked.length && chosen.length < k; i++) {
        var o = ranked[i];
        if (o.size < tier.minSize || chosen.indexOf(o) >= 0) continue;
        var ok = pair.diffs.every(function (d) { return dist2(o.x, o.y, d.x, d.y) >= d2min; }) &&
          chosen.every(function (c) { return dist2(o.x, o.y, c.x, c.y) >= MARK_MIN_GAP * MARK_MIN_GAP; });
        if (ok) chosen.push(o);
      }
    }
    if (chosen.length < k) {
      throw new Error('Mark schedule: pair ' + pair.pair_id + ' has no room for ' + k + ' marks on unchanged objects');
    }
    return chosen;
  }

  function buildPairMarks(r, R, pair, pairIndex1, nMiss, nFalse, prefDist) {
    var missed = chooseMissed(r, R, pair, nMiss);
    var falseObjs = chooseFalseMarks(r, R, pair, nFalse, prefDist);
    var raw = [];
    pair.diffs.forEach(function (d) {
      if (missed.indexOf(d.diff_id) < 0) raw.push({ x: d.x, y: d.y, is_correct: 1, diff_id: d.diff_id });
    });
    falseObjs.forEach(function (o) { raw.push({ x: o.x, y: o.y, is_correct: 0, diff_id: null }); });
    var marks = R.shuffle(r, raw).map(function (m, i) {
      return { mark_id: 'M' + (i + 1), x: m.x, y: m.y, is_correct: m.is_correct, diff_id: m.diff_id };
    });
    // keep the unmarked ids in D1..D4 order
    missed.sort();
    return {
      pair_id: pair.pair_id,
      pair_index: pairIndex1,
      marks: marks,
      missed: missed,
      n_errors: missed.length + falseObjs.length
    };
  }

  function totalsOf(perPair, nPairs, nFalse) {
    var t = { marks: 0, correct_marks: 0, false_marks: 0, missed: 0 };
    var nDiffs = 0;
    perPair.forEach(function (pp) {
      t.marks += pp.marks.length;
      pp.marks.forEach(function (m) { if (m.is_correct) t.correct_marks++; else t.false_marks++; });
      t.missed += pp.missed.length;
      nDiffs += pp.marks.filter(function (m) { return m.is_correct; }).length + pp.missed.length;
    });
    t.wrong_decisions = t.missed + t.false_marks;
    t.decisions = nDiffs + t.false_marks;
    t.wrong_share = t.decisions ? t.wrong_decisions / t.decisions : 0;
    return t;
  }

  var cache = {};

  function getSchedule(setName, n, cfg, pairs) {
    if (setName !== 'A' && setName !== 'B') throw new Error('getSchedule: set must be "A" or "B"');
    var c = resolve(cfg);
    if (!(isInt(n) && n >= 1 && n <= c.POOL_SIZE)) {
      throw new Error('getSchedule: n must be an integer from 1 to ' + c.POOL_SIZE);
    }
    var counts = errorCounts(n, cfg);
    var key = null;
    if (!pairs) {
      key = [setName, n, c.SEEDS.schedule, c.SEEDS[setName], counts.n_miss, counts.n_false,
        c.N_ERROR_FREE_AI_PAIRS, c.MAX_ERRORS_PER_PAIR, c.FALSE_MARK_MIN_DIST_PX,
        JSON.stringify(c._raw.STIM || {})].join('|');
      if (cache[key]) return JSON.parse(cache[key]);
      pairs = getStimuli().getPairs(setName, n, cfg);
    }
    if (pairs.length < n) throw new Error('getSchedule: only ' + pairs.length + ' pairs given for n = ' + n);
    pairs = pairs.slice(0, n);

    var R = rngApi();
    var r = R.mulberry32(R.hash(c.SEEDS.schedule, SET_ID[setName], n));
    var errFree = Math.min(c.N_ERROR_FREE_AI_PAIRS, n);
    var eligible = [];
    for (var i = errFree; i < n; i++) eligible.push(i);
    var plan = dealErrors(r, R, eligible, counts.n_miss, counts.n_false, c.MAX_ERRORS_PER_PAIR);

    var perPair = pairs.map(function (pair, idx) {
      var p = plan[idx] || { miss: 0, false: 0 };
      // a separate stream per pair, so one pair's choices do not shift another's
      var pr = R.mulberry32(R.hash(c.SEEDS.schedule, SET_ID[setName], n, idx + 1));
      return buildPairMarks(pr, R, pair, idx + 1, p.miss, p.false, c.FALSE_MARK_MIN_DIST_PX);
    });

    var schedule = {
      set: setName,
      n_pairs: n,
      n_miss: counts.n_miss,
      n_false: counts.n_false,
      error_free_pairs: errFree,
      per_pair: perPair,
      totals: totalsOf(perPair, n, counts.n_false)
    };
    if (key) cache[key] = JSON.stringify(schedule);
    return schedule;
  }

  // Assisted practice pair (second practice pair): four correct marks.
  function practiceSchedule(cfg, pairs) {
    var c = resolve(cfg);
    var R = rngApi();
    if (!pairs) pairs = getStimuli().getPairs('practice', undefined, cfg);
    var pair = pairs[1] || pairs[0];
    var r = R.mulberry32(R.hash(c.SEEDS.schedule, SET_ID.practice, 0));
    var pp = buildPairMarks(r, R, pair, pair.pair_number, 0, 0, c.FALSE_MARK_MIN_DIST_PX);
    return {
      set: 'practice',
      n_pairs: 1,
      n_miss: 0,
      n_false: 0,
      error_free_pairs: 1,
      per_pair: [pp],
      totals: totalsOf([pp], 1, 0)
    };
  }

  function validate(schedule, pairs, cfg) {
    var c = resolve(cfg);
    var errors = [];
    function err(m) { errors.push(m); }
    var n = schedule.n_pairs;
    var pp = schedule.per_pair || [];
    if (pp.length !== n) err('per_pair has ' + pp.length + ' entries, expected ' + n);
    if (!pairs || pairs.length < n) {
      err('not enough pairs to validate');
      return { ok: false, errors: errors };
    }
    if (schedule.set === 'A' || schedule.set === 'B') {
      var counts = errorCounts(n, cfg);
      if (schedule.n_miss !== counts.n_miss || schedule.n_false !== counts.n_false) err('error counts differ from settings');
    }
    var totMiss = 0, totFalse = 0;
    var errFree = schedule.error_free_pairs;
    pp.forEach(function (entry, idx) {
      var pair = pairs[idx];
      var tag = entry.pair_id + ': ';
      if (entry.pair_id !== pair.pair_id) err(tag + 'pair order mismatch (' + pair.pair_id + ')');
      if (entry.pair_index !== idx + 1 && schedule.set !== 'practice') err(tag + 'pair_index should be ' + (idx + 1));
      var marks = entry.marks || [];
      if (!marks.length) err(tag + 'no marks');
      var ids = marks.map(function (m) { return m.mark_id; });
      ids.forEach(function (id, i) { if (id !== 'M' + (i + 1)) err(tag + 'mark ids must be M1..Mk in order'); });
      var diffById = {};
      pair.diffs.forEach(function (d) { diffById[d.diff_id] = d; });
      var covered = {};
      var nFalse = 0;
      var changed = {};
      pair.diffs.forEach(function (d) { changed[d.obj_id] = true; });
      marks.forEach(function (m) {
        if (!isInt(m.x) || !isInt(m.y)) err(tag + m.mark_id + ' non-integer position');
        if (m.is_correct === 1) {
          var d = diffById[m.diff_id];
          if (!d) { err(tag + m.mark_id + ' points to unknown ' + m.diff_id); return; }
          if (d.x !== m.x || d.y !== m.y) err(tag + m.mark_id + ' not at the centre of ' + d.diff_id);
          if (covered[d.diff_id]) err(tag + d.diff_id + ' has two marks');
          covered[d.diff_id] = true;
        } else if (m.is_correct === 0) {
          nFalse++;
          if (m.diff_id !== null) err(tag + m.mark_id + ' unchanged-object mark must have diff_id null');
          var obj = pair.current.filter(function (o) { return o.x === m.x && o.y === m.y && !changed[o.id]; })[0];
          if (!obj) err(tag + m.mark_id + ' is not on an unchanged object');
          pair.diffs.forEach(function (d) {
            if (dist2(m.x, m.y, d.x, d.y) < HARD_MIN_DIST * HARD_MIN_DIST) err(tag + m.mark_id + ' closer than 60 px to ' + d.diff_id);
          });
        } else {
          err(tag + m.mark_id + ' is_correct must be 1 or 0');
        }
      });
      for (var i = 0; i < marks.length; i++) {
        for (var j = 0; j < i; j++) {
          if (dist2(marks[i].x, marks[i].y, marks[j].x, marks[j].y) < MARK_MIN_GAP * MARK_MIN_GAP) {
            err(tag + marks[j].mark_id + ' and ' + marks[i].mark_id + ' closer than 60 px');
          }
        }
      }
      var missed = entry.missed || [];
      var nMedium = pair.diffs.filter(function (d) { return d.difficulty === 'medium'; }).length;
      missed.forEach(function (id) {
        if (!diffById[id]) err(tag + 'unknown unmarked ' + id);
        else if (covered[id]) err(tag + id + ' is both marked and unmarked');
        else if (diffById[id].difficulty !== 'medium' && nMedium >= missed.length) err(tag + id + ' is not a medium difference');
      });
      pair.diffs.forEach(function (d) {
        if (!covered[d.diff_id] && missed.indexOf(d.diff_id) < 0) err(tag + d.diff_id + ' neither marked nor listed as unmarked');
      });
      var nErr = missed.length + nFalse;
      if (entry.n_errors !== nErr) err(tag + 'n_errors mismatch');
      if (nErr > c.MAX_ERRORS_PER_PAIR) err(tag + nErr + ' errors (max ' + c.MAX_ERRORS_PER_PAIR + ')');
      if (idx < errFree && nErr !== 0) err(tag + 'should be error-free');
      totMiss += missed.length;
      totFalse += nFalse;
    });
    if (totMiss !== schedule.n_miss) err('unmarked total ' + totMiss + ' != ' + schedule.n_miss);
    if (totFalse !== schedule.n_false) err('unchanged-object marks total ' + totFalse + ' != ' + schedule.n_false);
    return { ok: errors.length === 0, errors: errors };
  }

  return {
    errorCounts: errorCounts,
    getSchedule: getSchedule,
    practiceSchedule: practiceSchedule,
    validate: validate
  };
});

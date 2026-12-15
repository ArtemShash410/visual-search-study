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
    LEAD_IN_PAIRS: 2,
    MAX_UNMATCHED_PER_PAIR: 2,
    UNMATCHED_PER_12_PAIRS: 5,
    N_UNMARKED: null,
    N_UNCHANGED_MARKS: null,
    UNCHANGED_MARK_MIN_DIST_PX: 80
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

  // Unmarked differences and marks on unchanged objects per block, each
  // round(UNMATCHED_PER_12_PAIRS * n / 12), half rounded up, computed with
  // integers only. N_UNMARKED / N_UNCHANGED_MARKS override when set.
  function unmatchedCounts(n, cfg) {
    var c = resolve(cfg);
    var e = c.UNMATCHED_PER_12_PAIRS;
    var formula = Math.floor((2 * e * n + 12) / 24);
    return {
      n_unmarked: isInt(c.N_UNMARKED) ? c.N_UNMARKED : formula,
      n_unchanged_marks: isInt(c.N_UNCHANGED_MARKS) ? c.N_UNCHANGED_MARKS : formula
    };
  }

  function dist2(ax, ay, bx, by) {
    var dx = ax - bx, dy = ay - by;
    return dx * dx + dy * dy;
  }

  // Splits the unmatched items (unmarked differences and marks on unchanged
  // objects) over the eligible pairs: counts differ by at most one, and a
  // pair with two items gets one of each kind if possible.
  function assignUnmatched(r, R, eligible, nUnmarked, nUnchanged, maxPer) {
    var total = nUnmarked + nUnchanged;
    var E = eligible.length;
    if (total > 0 && E === 0) {
      throw new Error('Mark schedule: no eligible pairs for ' + total +
        ' unmatched items (every pair is a lead-in pair)');
    }
    if (total > maxPer * E) {
      throw new Error('Mark schedule: ' + total + ' unmatched items do not fit into ' + E +
        ' eligible pairs with at most ' + maxPer + ' per pair');
    }
    var order = R.shuffle(r, eligible);
    var base = E ? Math.floor(total / E) : 0;
    var extra = E ? total % E : 0;
    var left = { unmarked: nUnmarked, unchanged: nUnchanged };
    var toggle = 'unmarked';
    var plan = {};
    order.forEach(function (idx, pos) {
      var count = base + (pos < extra ? 1 : 0);
      var kinds = [];
      for (var s = 0; s < count; s++) {
        var kind;
        var prev = kinds[kinds.length - 1];
        var other = prev === 'unmarked' ? 'unchanged' : 'unmarked';
        if (prev && left[other] > 0) kind = other;
        else if (left.unmarked > left.unchanged) kind = 'unmarked';
        else if (left.unchanged > left.unmarked) kind = 'unchanged';
        else { kind = toggle; toggle = toggle === 'unmarked' ? 'unchanged' : 'unmarked'; }
        if (left[kind] <= 0) kind = kind === 'unmarked' ? 'unchanged' : 'unmarked';
        left[kind]--;
        kinds.push(kind);
      }
      plan[idx] = {
        unmarked: kinds.filter(function (k) { return k === 'unmarked'; }).length,
        unchanged: kinds.filter(function (k) { return k === 'unchanged'; }).length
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
  function chooseUnchangedMarks(r, R, pair, k, prefDist) {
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

  function buildPairMarks(r, R, pair, pairIndex1, nUnmarked, nUnchanged, prefDist) {
    var missed = chooseMissed(r, R, pair, nUnmarked);
    var unchangedObjs = chooseUnchangedMarks(r, R, pair, nUnchanged, prefDist);
    var raw = [];
    pair.diffs.forEach(function (d) {
      if (missed.indexOf(d.diff_id) < 0) raw.push({ x: d.x, y: d.y, is_correct: 1, diff_id: d.diff_id });
    });
    unchangedObjs.forEach(function (o) { raw.push({ x: o.x, y: o.y, is_correct: 0, diff_id: null }); });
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
      n_unmatched: missed.length + unchangedObjs.length
    };
  }

  function totalsOf(perPair) {
    var t = { marks: 0, correct_marks: 0, unchanged_marks: 0, unmarked: 0 };
    var nDiffs = 0;
    perPair.forEach(function (pp) {
      t.marks += pp.marks.length;
      pp.marks.forEach(function (m) { if (m.is_correct) t.correct_marks++; else t.unchanged_marks++; });
      t.unmarked += pp.missed.length;
      nDiffs += pp.marks.filter(function (m) { return m.is_correct; }).length + pp.missed.length;
    });
    t.unmatched = t.unmarked + t.unchanged_marks;
    t.decisions = nDiffs + t.unchanged_marks;
    t.unmatched_share = t.decisions ? t.unmatched / t.decisions : 0;
    return t;
  }

  // Number of unmatched items in a block of n pairs and how many fit.
  function fits(n, c, cfg) {
    var counts = unmatchedCounts(n, cfg);
    var total = counts.n_unmarked + counts.n_unchanged_marks;
    var eligible = n - Math.min(c.LEAD_IN_PAIRS, n);
    return total === 0 || (eligible > 0 && total <= c.MAX_UNMATCHED_PER_PAIR * eligible);
  }

  /**
   * Checks a block size against the mark settings before anything is
   * built. Returns null when it works, otherwise a message that names the
   * settings and the block sizes that do work.
   */
  function checkBlockSize(n, cfg) {
    var c = resolve(cfg);
    if (!(isInt(n) && n >= 1 && n <= c.POOL_SIZE)) {
      return 'config.js: N_PAIRS_PER_BLOCK must be a whole number from 1 to POOL_SIZE (' + c.POOL_SIZE + '), not ' + n + '.';
    }
    if (fits(n, c, cfg)) return null;
    var ok = [];
    for (var k = 1; k <= c.POOL_SIZE; k++) if (fits(k, c, cfg)) ok.push(k);
    var counts = unmatchedCounts(n, cfg);
    return 'config.js: N_PAIRS_PER_BLOCK = ' + n + ' does not work with LEAD_IN_PAIRS = ' + c.LEAD_IN_PAIRS +
      ' and MAX_UNMATCHED_PER_PAIR = ' + c.MAX_UNMATCHED_PER_PAIR + ' (' + counts.n_unmarked + ' + ' +
      counts.n_unchanged_marks + ' unmatched items, ' + (n - Math.min(c.LEAD_IN_PAIRS, n)) +
      ' pairs after the lead-in). Block sizes that work: ' + (ok.length ? ok.join(', ') : 'none') + '.';
  }

  var cache = {};

  function getSchedule(setName, n, cfg, pairs) {
    if (setName !== 'A' && setName !== 'B') throw new Error('getSchedule: set must be "A" or "B"');
    var c = resolve(cfg);
    if (!(isInt(n) && n >= 1 && n <= c.POOL_SIZE)) {
      throw new Error('getSchedule: n must be an integer from 1 to ' + c.POOL_SIZE);
    }
    var counts = unmatchedCounts(n, cfg);
    var key = null;
    if (!pairs) {
      key = [setName, n, c.SEEDS.schedule, c.SEEDS[setName], counts.n_unmarked, counts.n_unchanged_marks,
        c.LEAD_IN_PAIRS, c.MAX_UNMATCHED_PER_PAIR, c.UNCHANGED_MARK_MIN_DIST_PX,
        JSON.stringify(c._raw.STIM || {})].join('|');
      if (cache[key]) return JSON.parse(cache[key]);
      pairs = getStimuli().getPairs(setName, n, cfg);
    }
    if (pairs.length < n) throw new Error('getSchedule: only ' + pairs.length + ' pairs given for n = ' + n);
    pairs = pairs.slice(0, n);

    var R = rngApi();
    var r = R.mulberry32(R.hash(c.SEEDS.schedule, SET_ID[setName], n));
    var leadIn = Math.min(c.LEAD_IN_PAIRS, n);
    var eligible = [];
    for (var i = leadIn; i < n; i++) eligible.push(i);
    var plan = assignUnmatched(r, R, eligible, counts.n_unmarked, counts.n_unchanged_marks, c.MAX_UNMATCHED_PER_PAIR);

    var perPair = pairs.map(function (pair, idx) {
      var p = plan[idx] || { unmarked: 0, unchanged: 0 };
      // a separate stream per pair, so one pair's choices do not shift another's
      var pr = R.mulberry32(R.hash(c.SEEDS.schedule, SET_ID[setName], n, idx + 1));
      return buildPairMarks(pr, R, pair, idx + 1, p.unmarked, p.unchanged, c.UNCHANGED_MARK_MIN_DIST_PX);
    });

    var schedule = {
      set: setName,
      n_pairs: n,
      n_unmarked: counts.n_unmarked,
      n_unchanged_marks: counts.n_unchanged_marks,
      lead_in_pairs: leadIn,
      per_pair: perPair,
      totals: totalsOf(perPair)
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
    var pp = buildPairMarks(r, R, pair, pair.pair_number, 0, 0, c.UNCHANGED_MARK_MIN_DIST_PX);
    return {
      set: 'practice',
      n_pairs: 1,
      n_unmarked: 0,
      n_unchanged_marks: 0,
      lead_in_pairs: 1,
      per_pair: [pp],
      totals: totalsOf([pp])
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
      var counts = unmatchedCounts(n, cfg);
      if (schedule.n_unmarked !== counts.n_unmarked || schedule.n_unchanged_marks !== counts.n_unchanged_marks) {
        err('counts differ from settings');
      }
    }
    var totUnmarked = 0, totUnchanged = 0;
    var leadIn = schedule.lead_in_pairs;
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
      var nUnchanged = 0;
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
          nUnchanged++;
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
      var nUnmatched = missed.length + nUnchanged;
      if (entry.n_unmatched !== nUnmatched) err(tag + 'n_unmatched mismatch');
      if (nUnmatched > c.MAX_UNMATCHED_PER_PAIR) err(tag + nUnmatched + ' unmatched items (max ' + c.MAX_UNMATCHED_PER_PAIR + ')');
      if (idx < leadIn && nUnmatched !== 0) err(tag + 'lead-in pair has unmatched items');
      totUnmarked += missed.length;
      totUnchanged += nUnchanged;
    });
    if (totUnmarked !== schedule.n_unmarked) err('unmarked total ' + totUnmarked + ' != ' + schedule.n_unmarked);
    if (totUnchanged !== schedule.n_unchanged_marks) err('unchanged-object marks total ' + totUnchanged + ' != ' + schedule.n_unchanged_marks);
    return { ok: errors.length === 0, errors: errors };
  }

  return {
    unmatchedCounts: unmatchedCounts,
    checkBlockSize: checkBlockSize,
    getSchedule: getSchedule,
    practiceSchedule: practiceSchedule,
    validate: validate
  };
});

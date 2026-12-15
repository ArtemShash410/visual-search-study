#!/usr/bin/env node
/*
 * Writes analysis/fixtures/truth.json: the ground truth of every image pair
 * and the assistant mark schedules, so the Python analysis and simulation
 * can work without a browser.
 *
 *   node tests/export-truth.js           write the file
 *   node tests/export-truth.js --check   exit 1 if the file is out of date
 *
 * Uses config.js (seeds, pool size, generator overrides) when it exists.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'analysis', 'fixtures', 'truth.json');
const N_VALUES = [4, 6, 12];

let CONFIG = null;
try {
  CONFIG = require(path.join(ROOT, 'config.js'));
} catch (e) {
  CONFIG = null;
}
if (CONFIG) global.CONFIG = CONFIG;

const Stimuli = require(path.join(ROOT, 'js', 'stimuli.js'));
const Schedule = require(path.join(ROOT, 'js', 'ai-schedule.js'));

const cfg = CONFIG || {};
const seeds = Object.assign({}, Stimuli.DEFAULT_SEEDS, cfg.SEEDS || {});
const poolSize = cfg.POOL_SIZE || 12;

function pairEntry(pair) {
  return {
    pair_id: pair.pair_id,
    diffs: pair.diffs.map((d) => ({
      diff_id: d.diff_id,
      type: d.type,
      x: d.x,
      y: d.y,
      difficulty: d.difficulty,
      difficulty_score: d.difficulty_score
    }))
  };
}

function scheduleEntries(schedule) {
  return schedule.per_pair.map((p) => ({ pair_id: p.pair_id, marks: p.marks, missed: p.missed }));
}

function build() {
  const out = {
    version: 1,
    seeds: seeds,
    n_values: N_VALUES.filter((n) => n <= poolSize),
    sets: {},
    schedules: {},
    practice_schedule: []
  };
  const problems = [];

  ['A', 'B', 'practice'].forEach((set) => {
    const pairs = Stimuli.getPairs(set, undefined, CONFIG);
    pairs.forEach((p) => {
      const c = Stimuli.checkPair(p, Object.assign({}, Stimuli.DEFAULT_PARAMS, cfg.STIM || {}));
      if (!c.ok) problems.push.apply(problems, c.errors);
    });
    out.sets[set] = { pairs: pairs.map(pairEntry) };
  });

  ['A', 'B'].forEach((set) => {
    out.schedules[set] = {};
    out.n_values.forEach((n) => {
      const s = Schedule.getSchedule(set, n, CONFIG);
      const v = Schedule.validate(s, Stimuli.getPairs(set, n, CONFIG), CONFIG);
      if (!v.ok) problems.push.apply(problems, v.errors.map((e) => set + ' n=' + n + ': ' + e));
      out.schedules[set][String(n)] = scheduleEntries(s);
    });
  });

  const ps = Schedule.practiceSchedule(CONFIG);
  out.practice_schedule = scheduleEntries(ps);

  if (problems.length) {
    throw new Error('Pair or schedule checks failed:\n  ' + problems.join('\n  '));
  }
  return JSON.stringify(out, null, 1) + '\n';
}

function main() {
  const text = build();
  if (process.argv.includes('--check')) {
    const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (current !== text) {
      console.error('analysis/fixtures/truth.json is out of date. Run: node tests/export-truth.js');
      process.exit(1);
    }
    console.log('analysis/fixtures/truth.json is up to date.');
    return;
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, text);
  console.log('Wrote ' + path.relative(ROOT, OUT) + (CONFIG ? ' (settings from config.js)' : ' (default settings)'));
}

main();

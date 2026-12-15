#!/usr/bin/env node
'use strict';
/*
 * Session length check (about 15 minutes of wall-clock time).
 *
 * Plays one session with the real default settings (no debug mode, the
 * configured pair limits, practice limit and break) and a scripted
 * participant that works at a careful human pace:
 *   - uses 37 s of every 40 s pair and 28 s of every 30 s practice pair,
 *   - reads each text screen for the time in READ_S below,
 *   - passes the quiz at the first attempt.
 * Measures the time from page load to the end screen and fails if it is
 * longer than LIMIT_MIN. DataPipe is mocked (immediate success).
 *
 *   node tests/e2e/session-length.js            (takes about 14 minutes)
 *   node tests/e2e/session-length.js --scale 0.1   (quick dry run: all waits x0.1)
 */
const fs = require('fs');
const path = require('path');
const L = require('./lib');
const { play } = require('./participant');

const LIMIT_MIN = 15;
const scaleArg = process.argv.indexOf('--scale');
const SCALE = scaleArg > 0 ? Number(process.argv[scaleArg + 1]) : 1;

// Reading / answering time per screen in seconds (typical careful participant).
const READ_S = {
  consent: 45, fullscreen: 5, background: 50, tutorialPage: 15, quiz: 30,
  practice_intro: 5, feedback: 7, block_intro: 8, tlx: [55, 50], attn2: 15,
  breakClick: 5, trust: 75, debrief: 50
};
const PAIR_USE_S = 37;
const PRACTICE_USE_S = 28;

function scaled(v) {
  return Array.isArray(v) ? v.map(scaled) : Math.round(v * 1000 * SCALE);
}

(async () => {
  const server = await L.startServer();
  const browser = await L.launch();
  let code = 0;
  try {
    const config = { DATAPIPE_EXPERIMENT_ID: 'ABCDEFGHIJKL' };
    if (SCALE !== 1) {
      const C = require(path.join(L.ROOT, 'config.js'));
      Object.assign(config, {
        PAIR_TIME_LIMIT_S: Math.max(2, Math.round(C.PAIR_TIME_LIMIT_S * SCALE)),
        PRACTICE_TIME_LIMIT_S: Math.max(2, Math.round(C.PRACTICE_TIME_LIMIT_S * SCALE)),
        BREAK_SECONDS: Math.max(1, Math.round(C.BREAK_SECONDS * SCALE))
      });
    }
    const { context, page } = await L.newPage(browser, server, { config });
    const read = {};
    for (const [k, v] of Object.entries(READ_S)) read[k] = scaled(v);
    const t0 = Date.now();
    await page.goto(server.base + 'index.html?cell=1&pid=S01');
    const log = await play(page, {
      human: { pairMs: scaled(PAIR_USE_S), practiceMs: scaled(PRACTICE_USE_S), read },
      timeoutMs: 40 * 60 * 1000
    });
    const total = (Date.now() - t0) / 1000;
    const csv = await page.evaluate(() => window.VS_FINAL_CSV);
    const { rows } = L.parseCsv(csv);
    const se = rows.find((r) => r.task === 'session_end');
    const pairs = rows.filter((r) => r.task === 'pair');
    const phases = [];
    let prev = t0;
    for (const [task, t] of log.times) {
      phases.push({ task, start_s: Math.round((t - t0) / 100) / 10, since_prev_s: Math.round((t - prev) / 100) / 10 });
      prev = t;
    }
    const out = {
      scale: SCALE,
      wall_clock_s: Math.round(total * 10) / 10,
      wall_clock_min: Math.round(total / 6) / 10,
      limit_min: LIMIT_MIN,
      session_minutes_in_data: se ? Number(se.session_minutes) : null,
      mean_pair_s: pairs.reduce((a, r) => a + Number(r.duration_ms), 0) / pairs.length / 1000,
      save_status: await page.evaluate(() => VS.Experiment.state.saveStatus),
      read_s: READ_S, pair_use_s: PAIR_USE_S, practice_use_s: PRACTICE_USE_S,
      phases
    };
    L.ensureDir(L.OUT_DIR);
    fs.writeFileSync(path.join(L.OUT_DIR, 'session-length.json'), JSON.stringify(out, null, 1));
    fs.writeFileSync(path.join(L.OUT_DIR, 'session-length.csv'), csv);
    console.log(`Wall-clock from page load to end screen: ${out.wall_clock_s} s (${out.wall_clock_min} min), ` +
      `session_minutes in the data: ${out.session_minutes_in_data}, mean pair ${out.mean_pair_s.toFixed(1)} s, save: ${out.save_status}`);
    if (SCALE === 1) {
      const okLen = total <= LIMIT_MIN * 60;
      console.log(okLen ? `OK: within ${LIMIT_MIN} minutes` : `FAIL: longer than ${LIMIT_MIN} minutes`);
      if (!okLen) code = 1;
    }
    await context.close();
  } catch (e) {
    console.error(e);
    code = 2;
  } finally {
    await browser.close();
    await server.stop();
  }
  process.exit(code);
})();

'use strict';
/*
 * End-to-end tests of the full task (index.html) in Chromium.
 * Run with: node tests/e2e/run.js   (or node --test tests/e2e/site.e2e.js)
 *
 * The DataPipe service is always mocked. Raw CSV files of the scripted
 * sessions are written to data/test-output/raw-e2e/ (gitignored) for the
 * analysis check at the end.
 */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const L = require('./lib');
const { play } = require('./participant');

const CONFIG = require(path.join(L.ROOT, 'config.js'));
const Stim = require(path.join(L.ROOT, 'js', 'stimuli.js'));
const Sched = require(path.join(L.ROOT, 'js', 'ai-schedule.js'));

const RAW_DIR = path.join(L.OUT_DIR, 'raw-e2e');
const FAKE_ID = 'ABCDEFGHIJKL';
const ALLOWED_HOSTS = ['unpkg.com', 'cdn.jsdelivr.net', 'pipe.jspsych.org'];
const EVENT_KEYS = 't_ms,event,x,y,mark_id,mark_correct,diff_id,outcome';
const EVENTS = ['pair_onset', 'click_free', 'mark_open', 'mark_accept', 'mark_reject', 'click_decided_mark', 'repeat', 'pair_done', 'pair_timeout'];
const OUTCOMES = ['hit', 'false_alarm', 'correct_rejection', 'correct_mark_rejected', 'none'];
const CELLS = {
  1: { order: 'unassisted_first', ai_set: 'A', blocks: [['unassisted', 'B'], ['ai_assisted', 'A']] },
  2: { order: 'unassisted_first', ai_set: 'B', blocks: [['unassisted', 'A'], ['ai_assisted', 'B']] },
  3: { order: 'ai_first', ai_set: 'A', blocks: [['ai_assisted', 'A'], ['unassisted', 'B']] },
  4: { order: 'ai_first', ai_set: 'B', blocks: [['ai_assisted', 'B'], ['unassisted', 'A']] }
};

let server;
let browser;

before(async () => {
  fs.rmSync(RAW_DIR, { recursive: true, force: true });
  L.ensureDir(RAW_DIR);
  server = await L.startServer();
  browser = await L.launch();
});

after(async () => {
  if (browser) await browser.close();
  if (server) await server.stop();
});

async function withPage(opts, fn) {
  const { context, page } = await L.newPage(browser, server, opts);
  try {
    return await fn(page, context);
  } finally {
    await context.close();
  }
}

const finalCsv = (page) => page.evaluate(() => window.VS_FINAL_CSV);
const js = (s) => (s === '' || s === undefined ? undefined : JSON.parse(s));
const round1 = (x) => Math.round(x * 10) / 10;

function assertHosts(page) {
  const bad = [...page.vss.hosts].filter((h) => !h.startsWith('127.0.0.1:') && !ALLOWED_HOSTS.includes(h));
  assert.deepStrictEqual(bad, [], 'only the local server, the CDNs and DataPipe are contacted');
}

/** Checks one pair row of the CSV against the plugin contract and the participant's plan. */
function checkPairRow(r, rec, label) {
  const ev = js(r.events);
  assert.ok(ev.every((e) => Object.keys(e).join(',') === EVENT_KEYS), label + ': event keys');
  assert.ok(ev.every((e) => EVENTS.includes(e.event) && OUTCOMES.includes(e.outcome)), label + ': event vocabulary');
  assert.ok(ev.every((e, i) => i === 0 || e.t_ms >= ev[i - 1].t_ms), label + ': t_ms never decreases');
  assert.strictEqual(ev[0].event, 'pair_onset');
  assert.strictEqual(ev[0].t_ms, 0);
  const last = ev[ev.length - 1];
  assert.strictEqual(last.event, rec.expected.end === 'timeout' ? 'pair_timeout' : 'pair_done', label + ': last event');
  assert.strictEqual(String(last.t_ms), r.duration_ms, label + ': end t_ms = duration_ms');
  assert.strictEqual(r.rt, r.duration_ms, label + ': rt = duration_ms');
  assert.strictEqual(r.end_reason, rec.expected.end, label + ': end_reason');
  const hits = ev.filter((e) => e.outcome === 'hit').length;
  const fas = ev.filter((e) => e.outcome === 'false_alarm').length;
  assert.strictEqual(Number(r.n_hits), hits, label + ': n_hits = recount');
  assert.strictEqual(Number(r.n_false_alarms), fas, label + ': n_false_alarms = recount');
  assert.strictEqual(hits, rec.expected.hits, label + ': hits as played');
  assert.strictEqual(fas, rec.expected.false_alarms, label + ': false alarms as played');
  const marks = js(r.marks);
  const decisions = ev.filter((e) => e.event === 'mark_accept' || e.event === 'mark_reject');
  assert.strictEqual(Number(r.n_marks), marks.length);
  assert.strictEqual(Number(r.n_marks_decided), decisions.length, label + ': decided = decision events');
  assert.strictEqual(Number(r.n_marks_undecided), marks.length - decisions.length);
  assert.strictEqual(js(r.undecided_mark_ids).length, marks.length - decisions.length);
  if (decisions.length) assert.strictEqual(Number(r.t_last_mark_decision_ms), decisions[decisions.length - 1].t_ms);
  else assert.strictEqual(r.t_last_mark_decision_ms, '', label + ': no decision time without decisions');
  if (r.end_reason === 'timeout') {
    const d = Number(r.duration_ms);
    assert.ok(d >= Number(r.time_limit_s) * 1000 - 50 && d <= Number(r.time_limit_s) * 1000 + 1000, label + ': timeout duration ' + d);
  }
  // Click positions are inside the image, mark events carry the mark centre.
  for (const e of ev) {
    if (e.x !== null) assert.ok(e.x >= 0 && e.x <= 480 && e.y >= 0 && e.y <= 360, label + ': logical coordinates');
    if (/^mark_/.test(e.event)) {
      const m = marks.find((q) => q.mark_id === e.mark_id);
      assert.deepStrictEqual([e.x, e.y, e.mark_correct, e.diff_id], [m.x, m.y, m.is_correct, m.diff_id], label + ': mark event fields');
    }
  }
  const truth = js(r.truth);
  const pair = Stim.getPairs(r.image_set === 'practice' ? 'practice' : r.image_set).find((p) => p.pair_id === r.pair_id);
  assert.deepStrictEqual(truth, { pair_id: pair.pair_id, diffs: pair.diffs.map((d) => ({ diff_id: d.diff_id, type: d.type, x: d.x, y: d.y })) },
    label + ': truth equals the node generator');
}

// ---------------------------------------------------------------------------
// The four cells in debug mode
// ---------------------------------------------------------------------------

const CELL_RUNS = {
  1: { timeoutPair: { block: 2, pair: 4 }, skip: ['break'] },
  2: { timeoutPair: { block: 1, pair: 4 }, skip: ['break'], quizWrongFirst: true },
  3: { timeoutPair: { block: 2, pair: 3 }, attn2: 2, background: { attn1: 'often' } },
  4: { timeoutPair: { block: 1, pair: 3 }, skip: ['break'], attn3: 3, tlxValues: [[0, 5, 50, 100, 95, 45], [100, 100, 100, 100, 100, 100]] }
};

describe('four cells in debug mode', { concurrency: 4 }, () => {
  for (const cell of [1, 2, 3, 4]) {
    test(`cell ${cell}: order, image sets, marks, questionnaires and data`, async () => {
      await withPage({}, async (page) => {
        const pid = 'T0' + cell;
        await page.goto(server.base + `index.html?cell=${cell}&pid=${pid}&debug=1`);
        await page.waitForSelector('#vs-enter-debug');
        assert.strictEqual(await page.$('#jspsych-content'), null, 'nothing starts before Enter debug mode');
        assert.strictEqual(await page.$eval('#vs-debug-banner', (e) => e.textContent), 'DEBUG MODE: data are not uploaded');
        await page.click('#vs-enter-debug');
        const opts = CELL_RUNS[cell];
        const log = await play(page, opts);
        const csv = await finalCsv(page);
        fs.writeFileSync(path.join(RAW_DIR, `${pid}_debug_cell${cell}.csv`), csv);
        const { rows } = L.parseCsv(csv);
        const e = CELLS[cell];

        // Every row carries the static fields.
        for (const r of rows) {
          assert.deepStrictEqual([r.participant_id, r.cell, r.cell_source, r.order, r.ai_set, r.debug, r.profile],
            [pid, String(cell), 'url', e.order, e.ai_set, '1', 'short15'], 'static fields on ' + r.task);
          assert.ok(r.trial_type && r.task && r.block_number !== '', 'trial_type, task, block_number on ' + r.task);
        }
        assert.ok(!rows.some((r) => Object.values(r).includes('null')), 'no "null" cells');

        // Order of screens.
        const tasks = rows.map((r) => r.task).filter((t, i, a) => t !== a[i - 1]);
        const want = ['consent', 'fullscreen', 'background', 'tutorial', 'quiz'];
        if (opts.quizWrongFirst) want.push('tutorial', 'quiz');
        want.push('practice_intro', 'practice_pair', 'block_intro', 'pair', 'block_summary', 'tlx', 'attn2', 'break',
          'block_intro', 'pair', 'block_summary', 'tlx', 'trust', 'session_end');
        assert.deepStrictEqual(tasks, want);

        // Blocks: condition and image set per cell; fixed pair order.
        for (const b of [1, 2]) {
          const [cond, set] = e.blocks[b - 1];
          const pr = rows.filter((r) => r.task === 'pair' && r.block_number === String(b));
          assert.deepStrictEqual(pr.map((r) => r.pair_id), [1, 2, 3, 4].map((k) => set + '0' + k), `block ${b} pairs`);
          assert.ok(pr.every((r) => r.condition === cond && r.image_set === set && r.time_limit_s === '10'), `block ${b} = ${cond}/${set}, 10 s`);
          const schedule = Sched.getSchedule(set, 4, CONFIG);
          pr.forEach((r, i) => {
            if (cond === 'ai_assisted') {
              assert.deepStrictEqual(js(r.marks), schedule.per_pair[i].marks, `${r.pair_id} marks = mark schedule`);
              assert.deepStrictEqual(js(r.missed_ids), schedule.per_pair[i].missed, `${r.pair_id} unmarked differences`);
              if (i < 2) assert.ok(js(r.marks).length === 4 && js(r.marks).every((m) => m.is_correct === 1) && js(r.missed_ids).length === 0, 'first 2 assisted pairs have only correct marks');
            } else {
              assert.deepStrictEqual([js(r.marks), js(r.missed_ids), r.n_marks], [[], [], '0'], r.pair_id + ' no marks');
            }
          });
          for (const t of ['block_intro', 'block_summary', 'tlx']) {
            const row = rows.find((r) => r.task === t && r.block_number === String(b));
            assert.deepStrictEqual([row.condition, row.image_set], [cond, set], `${t} ${b} tags`);
          }
          const intro = log.blockIntros[b - 1];
          assert.ok(intro.includes(`Block ${b} of 2`));
          assert.strictEqual(intro.includes('It may make mistakes.'), cond === 'ai_assisted', 'block intro wording');
        }

        // Pairs on screen and in the data.
        const pairRows = rows.filter((r) => r.task === 'pair' || r.task === 'practice_pair');
        assert.strictEqual(log.pairs.length, 10);
        log.pairs.forEach((rec, i) => {
          const r = pairRows[i];
          const label = `${r.pair_id}`;
          assert.strictEqual(rec.pair_id, r.pair_id);
          assert.deepStrictEqual(rec.dom.header.slice(0, 2), [`Pair ${rec.pairNumber} of ${rec.task === 'pair' ? 4 : 2}`, '4 differences in every pair'], label);
          assert.match(rec.dom.header[2], /0:10$/, label + ' timer starts at 0:10');
          assert.deepStrictEqual(rec.dom.captions, ['Reference image', 'Current image: click each difference']);
          assert.ok(rec.dom.debugOverlay, label + ' debug overlay');
          const ai = rec.condition === 'ai_assisted';
          assert.strictEqual(rec.dom.hasCounter, ai, label + ' counter only with marks');
          assert.strictEqual(rec.dom.hasPopup, ai, label + ' popup only with marks');
          assert.strictEqual(rec.dom.doneDisabled, ai, label + ' Done locked while marks are undecided');
          if (ai) {
            assert.ok(rec.dom.status.includes('Assistant marks still to check: ' + rec.marks.length), label + ' counter text');
            assert.ok(rec.dom.status.includes('Done unlocks when every mark is decided'));
            assert.deepStrictEqual(rec.dom.marks.map((m) => [m.mark_id, m.x, m.y, m.state]), rec.marks.map((m) => [m.mark_id, m.x, m.y, 'undecided']));
          } else {
            assert.strictEqual(rec.dom.status, '', label + ' no status text without marks');
            assert.strictEqual(rec.dom.marks.length, 0);
          }
          if (rec.expected.end === 'timeout' && ai) assert.strictEqual(rec.doneDisabledAtTimeout, true, 'Done still locked with an undecided mark');
          checkPairRow(r, rec, label);
        });

        // Practice: P01 alone, P02 with 4 correct marks, both with feedback.
        const [p1, p2] = log.pairs;
        assert.deepStrictEqual([p1.pair_id, p1.condition, p1.marks.length, p2.pair_id, p2.condition, p2.marks.length],
          ['P01', 'unassisted', 0, 'P02', 'ai_assisted', 4]);
        assert.ok(p2.marks.every((m) => m.is_correct === 1));
        assert.deepStrictEqual([p1.feedback.found, p1.feedback.missed, p1.feedback.nextDisabled], [2, 2, true]);
        assert.deepStrictEqual([p2.feedback.found, p2.feedback.missed], [4, 0]);
        assert.ok(log.pairs.slice(2).every((p) => !p.feedback), 'no feedback in the blocks');
        const pr = rows.filter((r) => r.task === 'practice_pair');
        assert.ok(pr.every((r) => r.block_number === '0' && r.image_set === 'practice' && Number(r.feedback_ms) >= 1500));

        // Task load ratings.
        const tlxRows = rows.filter((r) => r.task === 'tlx');
        assert.strictEqual(tlxRows.length, 2);
        log.tlx.forEach((c, i) => {
          assert.strictEqual(c.checked, 0, 'no scale is pre-set');
          assert.strictEqual(c.disabled, true, 'Continue locked at start');
          assert.strictEqual(c.disabledAfter5, true, 'Continue locked with 5 of 6');
          assert.strictEqual(c.disabledAfter6, false, 'Continue unlocked with 6 of 6');
          assert.strictEqual(c.instruction, 'Rate the block of image pairs you just completed.');
          const up = Array.from({ length: 21 }, (_, k) => k * 5);
          c.radios.forEach((vals, k) => assert.deepStrictEqual(vals, k === 3 ? up.slice().reverse() : up));
          assert.deepStrictEqual(c.anchors[3], ['Failure', 'Perfect'], 'Perfect at the right end');
          assert.strictEqual(tlxRows[i].tlx_reversed, 'pf');
          assert.ok(c.anchors.filter((a, k) => k !== 3).every((a) => a[0] === 'Very low' && a[1] === 'Very high'));
          const r = tlxRows[i];
          const got = ['md', 'pd', 'td', 'pf', 'ef', 'fr'].map((k) => Number(r['tlx_' + k]));
          assert.deepStrictEqual(got, c.values, 'stored values = clicked values');
          assert.ok(got.every((v) => v % 5 === 0 && v >= 0 && v <= 100));
          assert.strictEqual(Number(r.tlx_raw), round1(got.reduce((a, b) => a + b, 0) / 6), 'tlx_raw = mean, 1 decimal');
        });

        // Attention checks and trust.
        const bg = rows.find((r) => r.task === 'background');
        const a2 = rows.find((r) => r.task === 'attn2');
        const tr = rows.find((r) => r.task === 'trust');
        assert.strictEqual(bg.attn1_passed, opts.background && opts.background.attn1 !== 'rarely' ? '0' : '1');
        assert.strictEqual(a2.attn2_passed, opts.attn2 && opts.attn2 !== 1 ? '0' : '1');
        assert.strictEqual(tr.attn3_passed, opts.attn3 && opts.attn3 !== 4 ? '0' : '1');
        assert.strictEqual(a2.block_number, '1');
        assert.deepStrictEqual(log.trustRows.map((x) => x[0]),
          ['trust_1', 'trust_2', 'trust_3', 'trust_4', 'trust_5', 'trust_6', 'trust_7', 'attn3', 'trust_8', 'trust_9', 'trust_10', 'trust_11', 'trust_12'],
          'attention check 3 comes after trust item 7');
        const items = Array.from({ length: 12 }, (_, k) => Number(tr['trust_' + (k + 1)]));
        assert.deepStrictEqual(items, [2, 2, 3, 3, 2, 5, 5, 6, 5, 5, 6, 4], 'raw trust items stored un-reversed');
        const expMean = Math.round(items.reduce((a, v, k) => a + (k < 5 ? 8 - v : v), 0) / 12 * 100) / 100;
        assert.strictEqual(Number(tr.trust_mean), expMean, 'trust_mean reverses items 1-5');

        // Quiz loop.
        const quiz = rows.filter((r) => r.task === 'quiz');
        if (opts.quizWrongFirst) {
          assert.deepStrictEqual(quiz.map((q) => [q.quiz_attempt, q.quiz_correct]), [['1', '0'], ['2', '1']]);
          assert.strictEqual(log.quizAttempts, 2);
        } else {
          assert.deepStrictEqual(quiz.map((q) => [q.quiz_attempt, q.quiz_correct]), [['1', '1']]);
        }

        // Break (waited out in cell 3, skipped elsewhere).
        if (!opts.skip || !opts.skip.includes('break')) {
          assert.strictEqual(log.break.disabledAtStart, true);
          assert.match(log.break.text0, /^You can continue in (20|19) s\.$/);
          assert.strictEqual(log.break.textEnd, 'You can continue now.');
          assert.ok(log.break.enabledAfterMs >= 19000 && log.break.enabledAfterMs < 23000, 'break ' + log.break.enabledAfterMs);
        } else {
          assert.strictEqual(rows.find((r) => r.task === 'break').skipped, '1');
        }

        // Data quality counters per block.
        const bs = rows.filter((r) => r.task === 'block_summary');
        assert.ok(bs.every((r) => Number(r.screen_w) > 0 && Number(r.screen_h) > 0 && r.fullscreen_exits !== '' && r.focus_losses !== ''));
        const se = rows.find((r) => r.task === 'session_end');
        assert.deepStrictEqual([se.complete, se.n_pair_trials], ['1', '8']);

        // Debug: nothing uploaded, end screen says so.
        assert.strictEqual(page.vss.pipe.length, 0, 'no DataPipe request in debug mode');
        assert.strictEqual(await page.evaluate(() => VS.Experiment.state.saveStatus), 'debug');
        assert.match(log.endText, /Debug mode: nothing was uploaded\./);
        assert.ok(log.debriefText.includes(pid), 'debrief shows the participant ID');
        assert.deepStrictEqual(page.vss.errors, []);
        assertHosts(page);
      });
    });
  }
});

// ---------------------------------------------------------------------------
// One session without debug mode (short limits, mocked DataPipe)
// ---------------------------------------------------------------------------

const FAST = { PAIR_TIME_LIMIT_S: 8, PRACTICE_TIME_LIMIT_S: 8, BREAK_SECONDS: 3, DATAPIPE_EXPERIMENT_ID: FAKE_ID, SAVE_RETRY_DELAY_MS: 300 };

test('non-debug session: upload, flags, real timeout and break', async () => {
  await withPage({ config: FAST }, async (page) => {
    await page.goto(server.base + 'index.html?cell=3&pid=Q12');
    const seen = {};
    const log = await play(page, {
      onPairStart: async (pg, rec) => {
        if (rec.task !== 'pair' || rec.pairNumber !== 2) return;
        // Two focus losses and one exit from full screen in block 1; none in block 2.
        seen['leave' + rec.block] = await pg.evaluate(() => VS.Experiment.state.leaveWarning);
        if (rec.block === 1) {
          seen.fullscreenBefore = await pg.evaluate(() => !!document.fullscreenElement);
          await pg.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('blur')); });
          await pg.evaluate(() => document.fullscreenElement ? document.exitFullscreen() : null);
          await L.sleep(300);
        }
      },
      timeoutPair: { block: 1, pair: 4 },
      background: { imaging_experience: 'yes', vision_ok: 'no', attn1: 'often' },
      attn3: 3,
      tlxValues: [[0, 5, 50, 100, 95, 45], [20, 25, 30, 35, 40, 45]],
      trust: [1, 2, 3, 4, 5, 6, 7, 1, 2, 3, 4, 5]
    });
    const csv = await finalCsv(page);
    fs.writeFileSync(path.join(RAW_DIR, 'Q12_cell3.csv'), csv);
    const { head, rows } = L.parseCsv(csv);
    assert.ok(rows.every((r) => r.debug === '0' && r.participant_id === 'Q12' && r.pid_source === 'url'));
    assert.ok(!head.some((h) => /(^|_)(name|email|e_mail|ip|ip_address)$/i.test(h)), 'no name, e-mail or IP column');
    assert.ok(log.consentDisabledBefore && !log.consentDisabledAfter, 'consent button unlocks with the checkbox');

    // Upload: one gzip request with the exact CSV.
    assert.strictEqual(page.vss.pipe.length, 1);
    const req = page.vss.pipe[0];
    assert.strictEqual(req.url, 'https://pipe.jspsych.org/api/data/');
    assert.strictEqual(req.method, 'POST');
    assert.strictEqual(req.json.experimentID, FAKE_ID);
    assert.match(req.json.filename, /^Q12_\d{8}T\d{6}Z\.csv$/);
    assert.strictEqual(req.json.data, csv, 'uploaded data = final CSV');
    assert.strictEqual(await page.evaluate(() => VS.Experiment.state.saveStatus), 'saved');
    assert.match(log.endText, /Your responses have been saved\./);
    assert.ok(!log.screens.includes('save_fallback'));
    assert.strictEqual(await page.evaluate(() => VS.Experiment.state.leaveWarning), false, 'leave warning off after saving');
    assert.strictEqual(rows[rows.length - 1].task, 'session_end', 'the CSV ends with session_end');

    // Background flags.
    const bg = rows.find((r) => r.task === 'background');
    assert.deepStrictEqual([bg.vision_ok, bg.imaging_experience, bg.attn1_passed, bg.excluded_reason], ['0', '1', '0', 'imaging_experience;vision_not_ok']);

    // Pairs use the configured limits; the timeout pair ran for the full 8 s.
    const pairRows = rows.filter((r) => r.task === 'pair' || r.task === 'practice_pair');
    assert.ok(pairRows.every((r) => r.time_limit_s === '8'));
    log.pairs.forEach((rec, i) => checkPairRow(pairRows[i], rec, rec.pair_id));
    assert.strictEqual(pairRows.find((r) => r.pair_id === 'A04').end_reason, 'timeout');

    // Break countdown.
    assert.strictEqual(log.break.disabledAtStart, true);
    assert.match(log.break.text0, /^You can continue in [23] s\.$/);
    assert.strictEqual(log.break.textEnd, 'You can continue now.');
    assert.ok(log.break.enabledAfterMs >= 2800 && log.break.enabledAfterMs < 5000, 'break length ' + log.break.enabledAfterMs);

    // Leave warning during the session; data quality counters per block.
    assert.deepStrictEqual([seen.leave1, seen.leave2], [true, true], 'leave warning on during the blocks');
    const bs = rows.filter((r) => r.task === 'block_summary');
    assert.deepStrictEqual(bs.map((r) => [r.block_number, r.focus_losses, r.focus_losses_total]), [['1', '2', '2'], ['2', '0', '2']]);
    if (seen.fullscreenBefore) {
      assert.deepStrictEqual(bs.map((r) => [r.fullscreen_exits, r.fullscreen_exits_total]), [['1', '1'], ['0', '1']], 'full screen exits');
    }
    assert.match(rows[0].start_time_local, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
    assert.match(rows[0].user_agent_short, /^Chrome \d+ \/ (Linux|macOS|Windows)$/);
    const tr = rows.find((r) => r.task === 'trust');
    assert.strictEqual(tr.trust_mean, '4.42');   // (7+6+5+4+3+6+7+1+2+3+4+5)/12
    assert.strictEqual(tr.attn3_passed, '0');
    const se = rows.find((r) => r.task === 'session_end');
    assert.ok(Number(se.session_minutes) > 0 && Number(se.session_minutes) < 10);
    assert.deepStrictEqual(page.vss.errors, []);
    assertHosts(page);
  });
});

test('text screens keep lines to about 70 characters (wide window)', async () => {
  const widths = {};
  await withPage({ viewport: { width: 1920, height: 1080 }, config: Object.assign({}, FAST, { N_PAIRS_PER_BLOCK: 1, BREAK_SECONDS: 1 }) }, async (page) => {
    await page.goto(server.base + 'index.html?cell=1&pid=T05');
    await play(page, {
      onScreen: async (pg, task) => {
        if (['pair', 'practice_pair', 'block_summary', 'session_end', 'save'].includes(task)) return;
        await L.sleep(200);
        widths[task] = await L.longestLine(pg);
      }
    });
    widths.end = await L.longestLine(page);
  });
  const long = Object.entries(widths).filter(([, w]) => w.n > 75).map(([t, w]) => `${t}: ${w.n} chars: "${w.text}"`);
  assert.deepStrictEqual(long, [], 'lines longer than about 70 characters');
  assert.ok(widths.consent.n > 30, 'measured the information letter');
});

// ---------------------------------------------------------------------------
// Saving paths (1 pair per block to keep the runs short)
// ---------------------------------------------------------------------------

const SAVE_CFG = Object.assign({}, FAST, { N_PAIRS_PER_BLOCK: 1, BREAK_SECONDS: 1, SAVE_TIMEOUT_MS: 1500 });
const ok = () => ({ status: 201, body: { message: 'Success' } });

async function saveRun(pipe, cfg, onFallback) {
  return withPage({ config: Object.assign({}, SAVE_CFG, cfg || {}), pipe }, async (page, context) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.base.slice(0, -1) });
    await page.goto(server.base + 'index.html?cell=2&pid=T02');
    const log = await play(page, { onFallback });
    const csv = await finalCsv(page);
    const status = await page.evaluate(() => VS.Experiment.state.saveStatus);
    const reqs = page.vss.pipe;
    for (const r of reqs) {
      assert.strictEqual(r.json.experimentID, (cfg && cfg.DATAPIPE_EXPERIMENT_ID) || FAKE_ID);
      assert.match(r.json.filename, /^T02_\d{8}T\d{6}Z\.csv$/);
      assert.strictEqual(r.json.filename, reqs[0].json.filename, 'a retry uses the same file name');
      assert.strictEqual(r.json.data, csv);
    }
    assertHosts(page);
    return { log, csv, status, reqs, page };
  });
}

describe('saving', { concurrency: 4 }, () => {
  test('success on the first try', async () => {
    const { log, status, reqs } = await saveRun(ok);
    assert.deepStrictEqual([status, reqs.length], ['saved', 1]);
    assert.ok(!log.screens.includes('save_fallback'));
    assert.match(log.endText, /have been saved/);
  });

  test('network failure, then success on the retry', async () => {
    const { log, status, reqs } = await saveRun((n) => (n === 1 ? 'abort' : ok()));
    assert.deepStrictEqual([status, reqs.length], ['saved', 2]);
    assert.ok(reqs[1].t - reqs[0].t >= 250, 'retry waits SAVE_RETRY_DELAY_MS');
    assert.ok(!log.screens.includes('save_fallback'));
  });

  test('no answer (time-out), then success on the retry', async () => {
    const { status, reqs } = await saveRun((n) => (n === 1 ? 'hang' : ok()));
    assert.deepStrictEqual([status, reqs.length], ['saved', 2]);
  });

  test('error responses on both tries: fallback with Download and Copy', async () => {
    const { log, status, reqs, csv } = await saveRun(() => ({ status: 400, body: { error: 'INVALID_EXPERIMENT' } }), null, async (page, log) => {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#vs-download')]);
      log.dlName = dl.suggestedFilename();
      log.dl = fs.readFileSync(await dl.path(), 'utf8');
      await page.click('#vs-copy');
      await page.waitForFunction(() => document.querySelector('#vs-copy-status').textContent !== '');
      log.copyStatus = await page.$eval('#vs-copy-status', (e) => e.textContent);
      log.clip = await page.evaluate(() => navigator.clipboard.readText());
    });
    assert.deepStrictEqual([status, reqs.length], ['failed', 2]);
    assert.ok(log.fallbackText.includes('If saving failed, please send this file to the researcher.'));
    assert.strictEqual(log.dl, csv, 'downloaded file = VS_FINAL_CSV');
    assert.strictEqual(log.dlName, reqs[0].json.filename, 'download uses the upload file name');
    assert.strictEqual(log.copyStatus, 'Copied');
    assert.strictEqual(log.clip, csv, 'copied text = VS_FINAL_CSV');
    assert.match(log.endText, /could not be saved/);
  });

  test('network failure on both tries: fallback, download also on the end screen', async () => {
    let endDl = null;
    const r = await withPage({ config: SAVE_CFG, pipe: () => 'abort' }, async (page) => {
      await page.goto(server.base + 'index.html?cell=2&pid=T02');
      const log = await play(page, {});
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#vs-download')]);
      endDl = fs.readFileSync(await dl.path(), 'utf8');
      return { log, csv: await finalCsv(page), status: await page.evaluate(() => VS.Experiment.state.saveStatus), n: page.vss.pipe.length };
    });
    assert.deepStrictEqual([r.status, r.n], ['failed', 2]);
    assert.ok(r.log.screens.includes('save_fallback'));
    assert.strictEqual(endDl, r.csv);
  });

  test('error, then "file exists" on the retry counts as saved', async () => {
    const { status, reqs, log } = await saveRun((n) => (n === 1 ? { status: 500, body: { error: 'OSF_ERROR' } } : { status: 400, body: { error: 'OSF_FILE_EXISTS' } }));
    assert.deepStrictEqual([status, reqs.length], ['ok_retry_exists', 2]);
    assert.ok(!log.screens.includes('save_fallback'));
  });

  test('DataPipe answers 202 "Data received" (queued on its side): counts as saved', async () => {
    const queued = () => ({ status: 202, body: { error: null, message: 'Data received. The upload will be retried automatically.' } });
    const { status, reqs, log } = await saveRun(queued);
    assert.deepStrictEqual([status, reqs.length], ['queued', 1]);
    assert.ok(!log.screens.includes('save_fallback'));
    assert.match(log.endText, /have been saved/);
  });

  test('unknown answers without an error code are not taken as success', async () => {
    const { status, reqs, log } = await saveRun(() => ({ status: 500, body: { message: 'Internal Server Error' } }));
    assert.deepStrictEqual([status, reqs.length], ['failed', 2]);
    assert.ok(log.screens.includes('save_fallback'));
  });

  test('"file exists" on the first try is a name clash, not a success', async () => {
    const { status, reqs, log } = await saveRun(() => ({ status: 400, body: { error: 'FILE_EXISTS', message: 'A file with this name already exists' } }));
    assert.deepStrictEqual([status, reqs.length], ['failed', 2]);
    assert.ok(log.screens.includes('save_fallback'));
  });

  test('upload plugin missing on both CDNs: the task still runs, saving goes to the fallback', async () => {
    const r = await withPage({ config: SAVE_CFG, blockPipePlugin: true }, async (page) => {
      await page.goto(server.base + 'index.html?cell=2&pid=T02');
      const log = await play(page, {});
      return {
        log,
        status: await page.evaluate(() => VS.Experiment.state.saveStatus),
        missing: await page.evaluate(() => window.VS_MISSING_LIBS),
        n: page.vss.pipe.length,
        csv: await finalCsv(page)
      };
    });
    assert.deepStrictEqual([r.status, r.n], ['not_loaded', 0]);
    assert.deepStrictEqual(r.missing, ['@jspsych-contrib/plugin-pipe@0.6.0/dist/index.browser.min.js']);
    assert.ok(r.log.screens.includes('save_fallback'));
    assert.ok(r.csv && r.csv.length > 1000, 'data captured for the download');
  });

  test('experiment ID not set (REPLACE_ME): no request, fallback', async () => {
    const { status, reqs, log } = await saveRun(ok, { DATAPIPE_EXPERIMENT_ID: 'REPLACE_ME' });
    assert.deepStrictEqual([status, reqs.length], ['not_configured', 0]);
    assert.ok(log.screens.includes('save_fallback'));
  });
});

// ---------------------------------------------------------------------------
// Links, devices, consent, loading
// ---------------------------------------------------------------------------

describe('links and devices', { concurrency: 4 }, () => {
  const INVALID = ['cell=9', 'cell=0', 'cell=', 'cell=1&cell=2', 'pid=Anna', 'pid=F01x', 'pid=abcdefgh', 'pid=peter123', 'pid=a1b2c3d4', 'pid=23456789', 'pid=Anna%20Smith',
    'pid=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E', 'debug=2', 'debug=true', 'debug=0', 'debug='];
  for (const q of INVALID) {
    test(`invalid link ?${q} shows the error page`, async () => {
      await withPage({}, async (page) => {
        await page.goto(server.base + 'index.html?' + q);
        await page.waitForSelector('#vs-shell .vs-shell-error', { timeout: 15000 });
        assert.strictEqual((await page.$eval('#vs-shell', (e) => e.innerText)).trim(), 'This link is not valid. Please ask the researcher for a new link.');
        assert.strictEqual(await page.$('#vs-shell img'), null);
        assert.strictEqual(await page.$('#jspsych-content'), null);
      });
    });
  }

  for (const q of ['pid=F01', 'pid=ab123', 'pid=b2c3d4f5', 'cell=3&pid=XY999&utm=x']) {
    test(`valid link ?${q} starts`, async () => {
      await withPage({}, async (page) => {
        await page.goto(server.base + 'index.html?' + q);
        await page.waitForSelector('#consent-agree', { timeout: 15000 });
      });
    });
  }

  test('single link: cell from DataPipe condition assignment, generated ID', async () => {
    await withPage({ condition: () => ({ status: 200, body: { message: 'Success', condition: 2 } }) }, async (page) => {
      await page.goto(server.base + 'index.html');
      await page.waitForSelector('#consent-agree');
      await page.check('#consent-agree');
      await page.click('#consent-continue');
      await page.waitForSelector('#jspsych-fullscreen-btn');
      const row = await page.evaluate(() => VS.jsPsych.data.get().values()[0]);
      assert.strictEqual(row.cell_source, 'datapipe');
      assert.strictEqual(row.cell, 3);
      assert.deepStrictEqual([row.order, row.ai_set], [CELLS[3].order, CELLS[3].ai_set]);
      assert.strictEqual(page.vss.condition.length, 1);
      assert.strictEqual(page.vss.condition[0].json.experimentID, CONFIG.DATAPIPE_EXPERIMENT_ID);
      assert.strictEqual(page.vss.pipe.length, 0, 'no upload yet');
    });
  });

  test('single link: successive starts get cells 1, 2, 3, 4 in turn', async () => {
    let n = 0;
    const condition = () => ({ status: 200, body: { message: 'Success', condition: n++ % 4 } });
    const got = [];
    for (let i = 0; i < 4; i++) {
      await withPage({ condition }, async (page) => {
        await page.goto(server.base + 'index.html');
        await page.waitForSelector('#consent-agree');
        got.push(await page.evaluate(() => VS.Experiment.state.params.cell));
      });
    }
    assert.deepStrictEqual(got, [1, 2, 3, 4]);
  });

  test('cellFromCondition accepts only 0-3', async () => {
    await withPage({}, async (page) => {
      await page.goto(server.base + 'index.html?cell=1&pid=T01');
      await page.waitForSelector('#consent-agree');
      const out = await page.evaluate(() => [0, 1, 2, 3, 4, -1, 1.5, '1', undefined, null, new Error('x')]
        .map((v) => VS.Experiment.cellFromCondition(v)));
      assert.deepStrictEqual(out, [1, 2, 3, 4, null, null, null, null, null, null, null]);
    });
  });

  const FALLBACKS = [
    ['assignment not active (400)', { condition: () => ({ status: 400, body: { error: 'CONDITION_ASSIGNMENT_NOT_ACTIVE' } }) }, 1],
    ['network error', { condition: () => 'abort' }, 1],
    ['no answer (time-out)', { condition: () => 'hang' }, 1],
    ['too many conditions in the dashboard', { condition: () => ({ status: 200, body: { message: 'Success', condition: 7 } }) }, 1],
    ['switched off in config', { config: { ASSIGN_CELL_VIA_DATAPIPE: false } }, 0],
    ['upload plugin missing', { blockPipePlugin: true }, 0]
  ];
  for (const [name, opts, nRequests] of FALLBACKS) {
    test(`single link falls back to a random cell: ${name}`, async () => {
      const o = Object.assign({}, opts, { config: Object.assign({ CELL_ASSIGN_TIMEOUT_MS: 500 }, opts.config || {}) });
      await withPage(o, async (page) => {
        const t0 = Date.now();
        await page.goto(server.base + 'index.html');
        await page.waitForSelector('#consent-agree', { timeout: 15000 });
        const p = await page.evaluate(() => VS.Experiment.state.params);
        assert.strictEqual(p.cell_source, 'random');
        assert.ok(CELLS[p.cell], 'cell 1-4');
        assert.strictEqual(page.vss.condition.length, nRequests);
        assert.ok(Date.now() - t0 < 12000);
      });
    });
  }

  for (const q of ['cell=2', 'debug=1']) {
    test(`?${q}: no condition request`, async () => {
      await withPage({}, async (page) => {
        await page.goto(server.base + 'index.html?' + q);
        await page.waitForSelector(q === 'debug=1' ? '#vs-enter-debug' : '#consent-agree');
        if (q === 'debug=1') {
          await page.click('#vs-enter-debug');
          await page.waitForSelector('#consent-agree');
        }
        const p = await page.evaluate(() => VS.Experiment.state.params);
        assert.strictEqual(p.cell_source, q === 'cell=2' ? 'url' : 'random');
        assert.strictEqual(page.vss.condition.length, 0);
      });
    });
  }

  test('missing cell and pid with DataPipe unavailable: random cell (recorded as random), generated ID', async () => {
    await withPage({ config: { ASSIGN_CELL_VIA_DATAPIPE: false } }, async (page) => {
      await page.goto(server.base + 'index.html');
      await page.waitForSelector('#consent-agree');
      await page.check('#consent-agree');
      await page.click('#consent-continue');
      await page.waitForSelector('#jspsych-fullscreen-btn');
      const row = await page.evaluate(() => VS.jsPsych.data.get().values()[0]);
      assert.strictEqual(row.cell_source, 'random');
      assert.strictEqual(row.pid_source, 'generated');
      assert.match(row.participant_id, /^[bcdfghjkmnpqrstvwxz2-9]{8}$/);
      assert.ok((row.participant_id.match(/[2-9]/g) || []).length >= 2 && (row.participant_id.match(/[a-z]/g) || []).length >= 2,
        'generated ID has at least two digits and two letters');
      const c = CELLS[row.cell];
      assert.ok(c, 'cell 1-4');
      assert.deepStrictEqual([row.order, row.ai_set], [c.order, c.ai_set]);
      const counts = await page.evaluate(() => {
        const n = { 1: 0, 2: 0, 3: 0, 4: 0 };
        for (let i = 0; i < 4000; i++) n[VS.Experiment.parseParams('').cell]++;
        return n;
      });
      assert.ok(Object.values(counts).every((v) => v > 850), 'all four cells are drawn ' + JSON.stringify(counts));
      // Generated IDs: only consonants and 2-9, at least two of each, and accepted again as a link pid.
      const bad = await page.evaluate(() => {
        const out = [];
        for (let i = 0; i < 2000; i++) {
          const id = VS.Experiment.parseParams('').participant_id;
          const ok = /^[bcdfghjkmnpqrstvwxz2-9]{8}$/.test(id) && (id.match(/[2-9]/g) || []).length >= 2 &&
            (id.match(/[a-z]/g) || []).length >= 2 && VS.Experiment.parseParams('?pid=' + id).ok;
          if (!ok) out.push(id);
        }
        return out;
      });
      assert.deepStrictEqual(bad, []);
    });
  });

  test('narrow window is blocked until it is wide enough', async () => {
    await withPage({ viewport: { width: 900, height: 700 } }, async (page) => {
      await page.goto(server.base + 'index.html?cell=1&pid=T01');
      await page.waitForSelector('#vs-check-again');
      assert.ok((await page.$eval('#vs-shell', (e) => e.innerText)).includes('Please use a laptop or desktop computer'));
      assert.strictEqual(await page.$('#jspsych-content'), null);
      await page.click('#vs-check-again');
      assert.ok(await page.$('#vs-check-again'), 'still blocked');
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.click('#vs-check-again');
      await page.waitForSelector('#consent-agree', { timeout: 5000 });
    });
  });

  test('single link: a blocked narrow window takes no DataPipe slot', async () => {
    await withPage({ viewport: { width: 900, height: 700 } }, async (page) => {
      await page.goto(server.base + 'index.html');
      await page.waitForSelector('#vs-check-again');
      assert.strictEqual(page.vss.condition.length, 0);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.click('#vs-check-again');
      await page.waitForSelector('#consent-agree', { timeout: 5000 });
      assert.strictEqual(page.vss.condition.length, 1);
      assert.strictEqual(await page.evaluate(() => VS.Experiment.state.params.cell_source), 'datapipe');
    });
  });

  for (const [name, ctx] of [
    ['phone', { viewport: { width: 1280, height: 800 }, context: { hasTouch: true, isMobile: true } }],
    ['tablet', { viewport: { width: 1366, height: 1024 }, context: { hasTouch: true, isMobile: true } }]
  ]) {
    test(`touch-only device (${name}, wide viewport) is blocked`, async () => {
      await withPage(ctx, async (page) => {
        await page.goto(server.base + 'index.html?cell=1&pid=T01');
        await page.waitForSelector('#vs-check-again, #consent-agree', { timeout: 15000 });
        assert.ok(await page.$('#vs-check-again'), 'blocked');
        assert.ok((await page.$eval('#vs-shell', (e) => e.innerText)).includes('Please use a laptop or desktop computer'));
      });
    });
  }

  test('laptop with a touch screen and a mouse is allowed', async () => {
    // Chromium's touch emulation removes the fine pointer, so a touch laptop
    // (touch points and a mouse/trackpad) is simulated in the page instead.
    await withPage({}, async (page) => {
      await page.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 10 });
      });
      await page.goto(server.base + 'index.html?cell=1&pid=T01');
      await page.waitForSelector('#consent-agree', { timeout: 15000 });
    });
  });

  test('declining consent ends the session and nothing is saved', async () => {
    await withPage({ config: { DATAPIPE_EXPERIMENT_ID: FAKE_ID } }, async (page) => {
      let downloads = 0;
      page.on('download', () => downloads++);
      await page.goto(server.base + 'index.html?cell=1&pid=T01');
      const log = await play(page, { decline: true });
      assert.deepStrictEqual(log.screens, ['consent', 'declined']);
      await L.sleep(500);
      const text = await page.$eval('body', (e) => e.innerText);
      assert.ok(text.includes('You chose not to take part. No answers were saved.'));
      assert.strictEqual(await finalCsv(page), undefined);
      assert.strictEqual(page.vss.pipe.length, 0);
      assert.strictEqual(downloads, 0);
      assert.strictEqual(await page.$('#vs-download'), null, 'no data buttons');
      assert.strictEqual(await page.evaluate(() => VS.Experiment.state.leaveWarning), false);
    });
  });

  test('jsDelivr is used when unpkg fails', async () => {
    await withPage({ blockUnpkg: true }, async (page) => {
      await page.goto(server.base + 'index.html?cell=1&pid=T01');
      await page.waitForSelector('#consent-agree', { timeout: 30000 });
      assert.strictEqual(page.vss.cdn.length, 8, 'css + 7 scripts');
      assert.ok(page.vss.cdn.every((u) => u.startsWith('https://cdn.jsdelivr.net/npm/')));
    });
  });

  test('a block size the mark settings cannot fill names the problem on the start page', async () => {
    await withPage({ config: { N_PAIRS_PER_BLOCK: 2 } }, async (page) => {
      await page.goto(server.base + 'index.html?cell=1&pid=T01');
      await page.waitForSelector('#vs-shell .vs-shell-error', { timeout: 15000 });
      const text = await page.$eval('#vs-shell', (e) => e.innerText);
      assert.ok(text.includes('Could not start the task.'), text);
      assert.match(text, /Settings problem \(for the researcher\): config\.js: N_PAIRS_PER_BLOCK = 2 does not work/);
      assert.match(text, /Block sizes that work: 1, 3, 4,/);
      assert.ok(page.vss.errors.some((e) => e.includes('N_PAIRS_PER_BLOCK = 2')), 'also in the console');
      assert.strictEqual(await page.$('#consent-agree'), null);
    });
  });

  test('both CDNs failing shows a message', async () => {
    await withPage({ blockCdn: true }, async (page) => {
      await page.goto(server.base + 'index.html?cell=1&pid=T01');
      await page.waitForSelector('.vs-shell-error', { timeout: 30000 });
      assert.strictEqual(await page.$eval('.vs-shell-error', (e) => e.textContent), 'Could not load the task. Please check your connection and reload.');
    });
  });
});

test('debug mode: Skip on every screen reaches the end; every row is marked debug', async () => {
  await withPage({ config: { DATAPIPE_EXPERIMENT_ID: FAKE_ID } }, async (page) => {
    await page.goto(server.base + 'index.html?debug=1&cell=4&pid=T04');
    await page.click('#vs-enter-debug');
    for (let i = 0; i < 300 && !(await page.$('.vs-end')); i++) {
      const btn = await page.$('#vs-debug-skip');
      if (btn) await btn.click().catch(() => {});
      await L.sleep(80);
    }
    assert.ok(await page.$('.vs-end'), 'end screen reached');
    const { rows } = L.parseCsv(await finalCsv(page));
    assert.ok(rows.length > 20 && rows.every((r) => r.debug === '1'));
    assert.strictEqual(page.vss.pipe.length, 0, 'no upload even with an experiment ID');
    const tlx = rows.filter((r) => r.task === 'tlx');
    assert.ok(tlx.length === 2 && tlx.every((r) => r.tlx_raw === '50' && r.skipped === '1'));
    assert.ok(rows.filter((r) => r.task === 'pair').every((r) => r.end_reason === 'skip'));
    assert.deepStrictEqual(page.vss.errors, []);
  });
});

// ---------------------------------------------------------------------------
// Analysis of the browser files
// ---------------------------------------------------------------------------

test('analysis runs on the browser files (python3 tests/test_analysis.py on raw-e2e)', () => {
  const files = fs.readdirSync(RAW_DIR).filter((f) => f.endsWith('.csv'));
  assert.ok(files.length >= 5, 'browser files written: ' + files.length);
  const res = spawnSync(L.PYTHON, ['-m', 'unittest', '-v', 'test_analysis'], {
    cwd: path.join(L.ROOT, 'tests'),
    env: Object.assign({}, process.env, { VSS_BROWSER_RAW_DIR: RAW_DIR, VSS_ONLY_BROWSER: '1' }),
    encoding: 'utf8'
  });
  if (res.status !== 0) console.log(res.stdout + res.stderr);
  assert.strictEqual(res.status, 0, 'analysis checks on browser data failed (see output above)');
});

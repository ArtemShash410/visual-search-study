'use strict';
/*
 * Task screen plugin (js/plugin-spot-diff.js) on the developer page
 * tests/dev-task.html: click rules, assistant marks, timer, feedback,
 * logged data. Run with: node tests/e2e/run.js
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const L = require('./lib');

const Stim = require(path.join(L.ROOT, 'js', 'stimuli.js'));
const Sched = require(path.join(L.ROOT, 'js', 'ai-schedule.js'));
const SHOTS = path.join(L.OUT_DIR, 'screens');
const KEYS = 't_ms,event,x,y,mark_id,mark_correct,diff_id,outcome';
const RING_GREY = '#454545';

let server;
let browser;

before(async () => {
  L.ensureDir(SHOTS);
  server = await L.startServer();
  browser = await L.launch();
});

after(async () => {
  if (browser) await browser.close();
  if (server) await server.stop();
});

async function open(qs, viewport = { width: 1280, height: 720 }) {
  const { context, page } = await L.newPage(browser, server, { viewport });
  await page.goto(server.base + 'tests/dev-task.html' + qs);
  await page.waitForSelector('#vs-task');
  await page.waitForFunction(() => document.querySelector('#vs-timer').textContent !== '');
  await L.sleep(100);
  return { context, page };
}

async function result(page, timeout = 20000) {
  await page.waitForFunction(() => window.__vsDone === true, null, { timeout });
  return page.evaluate(() => window.__vsResults[0]);
}

const click = (page, x, y, sel) => L.clickLogical(page, x, y, sel);
const stateOf = (page, id) => page.getAttribute(`g.vs-mark[data-mark-id="${id}"]`, 'data-state');
const popupOpen = (page) => page.isVisible('#vs-popup');
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function commonChecks(d) {
  assert.ok(d.events.every((e) => Object.keys(e).join(',') === KEYS), 'event key set');
  assert.ok(d.events.every((e, i) => i === 0 || e.t_ms >= d.events[i - 1].t_ms), 't_ms never decreases');
  assert.ok(d.events.every((e) => Number.isInteger(e.t_ms)), 't_ms integer');
  assert.deepStrictEqual([d.events[0].event, d.events[0].t_ms, d.events[0].outcome], ['pair_onset', 0, 'none']);
  const last = d.events[d.events.length - 1];
  assert.ok(['pair_done', 'pair_timeout'].includes(last.event));
  assert.strictEqual(last.t_ms, d.duration_ms);
  assert.strictEqual(d.rt, d.duration_ms);
  assert.strictEqual(d.n_hits, d.events.filter((e) => e.outcome === 'hit').length, 'n_hits = recount');
  assert.strictEqual(d.n_false_alarms, d.events.filter((e) => e.outcome === 'false_alarm').length, 'n_false_alarms = recount');
  assert.strictEqual(d.n_marks, d.marks.length);
  assert.strictEqual(d.n_marks_decided + d.n_marks_undecided, d.n_marks);
  assert.strictEqual(d.undecided_mark_ids.length, d.n_marks_undecided);
  const dec = d.events.filter((e) => e.event === 'mark_accept' || e.event === 'mark_reject');
  assert.strictEqual(dec.length, d.n_marks_decided);
  if (dec.length) assert.strictEqual(d.t_last_mark_decision_ms, dec[dec.length - 1].t_ms);
  else assert.ok(!('t_last_mark_decision_ms' in d) || d.t_last_mark_decision_ms === undefined);
  assert.deepStrictEqual(Object.keys(d.truth), ['pair_id', 'diffs']);
  assert.ok(d.truth.diffs.length === 4 && d.truth.diffs.every((x) => Object.keys(x).join(',') === 'diff_id,type,x,y'));
  // Each difference is found at most once.
  const hitIds = d.events.filter((e) => e.outcome === 'hit').map((e) => e.diff_id);
  assert.strictEqual(new Set(hitIds).size, hitIds.length, 'no difference counted twice');
}

async function ringsAreNeutral(page) {
  const strokes = await page.$$eval('#vs-img-current .vs-ring', (els) => els.map((e) => e.getAttribute('stroke')));
  return strokes.length > 0 && strokes.every((s) => s === RING_GREY);
}

test('assisted pair: every mark decision, decided marks, popup, Done lock', async () => {
  const { context, page } = await open('?set=A&i=3&mode=ai&n=4&limit=40');
  try {
    const pair = Stim.getPairs('A', 4)[2];
    const sched = Sched.getSchedule('A', 4).per_pair[2];
    const correct = sched.marks.filter((m) => m.is_correct);
    const onUnchanged = sched.marks.filter((m) => !m.is_correct);
    const unmarked = pair.diffs.find((d) => sched.missed.includes(d.diff_id));
    assert.ok(correct.length >= 3 && onUnchanged.length >= 1 && unmarked, 'pair A03 has the mark types this test needs');

    const dom = await page.$$eval('g.vs-mark', (gs) => gs.map((g) => {
      const c = g.querySelector('.vs-mark-ring');
      return [g.dataset.markId, +c.getAttribute('cx'), +c.getAttribute('cy'), +c.getAttribute('r'), c.getAttribute('stroke-dasharray'), g.dataset.state];
    }));
    assert.deepStrictEqual(dom, sched.marks.map((m) => [m.mark_id, m.x, m.y, 28, '7 5', 'undecided']), 'dashed circles of radius 28 at the marks');
    assert.ok(await page.isDisabled('#vs-done'), 'Done locked at start');
    assert.strictEqual(await page.textContent('#vs-marks-left'), String(sched.marks.length));
    assert.match(await page.textContent('.vs-status'), /Done unlocks when every mark is decided/);
    assert.ok(!(await page.textContent('#vs-task')).match(/M\d/), 'mark ids are not shown');

    // A click on the reference image is ignored.
    await click(page, correct[0].x, correct[0].y, '#vs-img-reference');
    assert.ok(!(await popupOpen(page)));
    // Undecided mark (10 px off centre) opens the popup: it is not a free click.
    await click(page, correct[0].x + 10, correct[0].y - 5);
    assert.ok(await popupOpen(page), 'popup opens');
    assert.deepStrictEqual(await page.$$eval('#vs-popup button', (b) => b.map((x) => x.textContent)), ['✓ Accept', '✗ Reject']);
    await page.click('#vs-accept');
    assert.ok(!(await popupOpen(page)));
    assert.strictEqual(await stateOf(page, correct[0].mark_id), 'accepted');
    assert.strictEqual(await page.getAttribute(`g.vs-mark[data-mark-id="${correct[0].mark_id}"] .vs-mark-ring`, 'stroke'), '#1e8c3a', 'accepted = green');
    assert.strictEqual(await page.getAttribute(`g.vs-mark[data-mark-id="${correct[0].mark_id}"] .vs-mark-ring`, 'stroke-dasharray'), null, 'accepted = solid');
    assert.strictEqual(await page.textContent('#vs-marks-left'), String(sched.marks.length - 1));
    // Decided mark: no popup, logged as click_decided_mark.
    await click(page, correct[0].x - 20, correct[0].y + 20);
    assert.ok(!(await popupOpen(page)), 'a decided mark cannot be reopened');
    // Mark on an unchanged object: reject.
    await click(page, onUnchanged[0].x, onUnchanged[0].y);
    await page.click('#vs-reject');
    assert.strictEqual(await stateOf(page, onUnchanged[0].mark_id), 'rejected');
    assert.strictEqual(await page.getAttribute(`g.vs-mark[data-mark-id="${onUnchanged[0].mark_id}"] .vs-mark-ring`, 'stroke'), '#8a8a8a', 'rejected = grey');
    // Correct mark rejected; its difference cannot be found under it any more.
    await click(page, correct[1].x, correct[1].y);
    await page.click('#vs-reject');
    await click(page, correct[1].x + 3, correct[1].y + 3);
    // Popup open on a third mark, click elsewhere: popup closes AND the click counts.
    await click(page, correct[2].x, correct[2].y);
    assert.ok(await popupOpen(page));
    await click(page, 8, 352);
    assert.ok(!(await popupOpen(page)), 'click elsewhere closes the popup');
    // Done cannot be pressed while a mark is undecided.
    await page.click('#vs-done', { force: true }).catch(() => {});
    assert.strictEqual(await page.evaluate(() => window.__vsDone), false, 'Done is inert while marks are undecided');
    await click(page, correct[2].x, correct[2].y);
    await page.click('#vs-accept');
    // Any other remaining marks.
    for (const m of sched.marks.slice(0)) {
      if ((await stateOf(page, m.mark_id)) === 'undecided') {
        await click(page, m.x, m.y);
        await page.click('#vs-accept');
      }
    }
    assert.ok(!(await page.isDisabled('#vs-done')), 'Done unlocks when every mark is decided');
    // Unmarked difference: hit at exactly TOL, then a repeat.
    await click(page, unmarked.x - 40, unmarked.y);
    await click(page, unmarked.x, unmarked.y);
    assert.ok(await ringsAreNeutral(page), 'free-click rings are neutral grey');
    await page.click('#vs-done');
    const d = await result(page);
    commonChecks(d);
    const seq = d.events.map((e) => e.event);
    const head = ['pair_onset', 'mark_open', 'mark_accept', 'click_decided_mark', 'mark_open', 'mark_reject', 'mark_open', 'mark_reject',
      'click_decided_mark', 'mark_open', 'click_free', 'mark_open', 'mark_accept'];
    assert.deepStrictEqual(seq.slice(0, head.length), head, 'event sequence (reference-image click ignored)');
    assert.deepStrictEqual(seq.slice(-3), ['click_free', 'repeat', 'pair_done']);
    const o = d.events.map((e) => e.outcome);
    assert.deepStrictEqual([o[2], o[5], o[7], o[10], o[12]], ['hit', 'correct_rejection', 'correct_mark_rejected', 'false_alarm', 'hit']);
    assert.deepStrictEqual([d.events[1].x, d.events[1].y, d.events[1].mark_id, d.events[1].mark_correct], [correct[0].x, correct[0].y, correct[0].mark_id, 1], 'mark_open logs the mark centre');
    assert.deepStrictEqual([d.events[3].mark_id, d.events[3].mark_correct, d.events[3].outcome, d.events[3].x], [correct[0].mark_id, 1, 'none', correct[0].x - 20]);
    assert.deepStrictEqual([d.events[8].mark_id, d.events[8].diff_id, d.events[8].outcome], [correct[1].mark_id, correct[1].diff_id, 'none'], 'rejected correct mark: difference stays unfound');
    const hitAtTol = d.events[d.events.length - 3];
    assert.deepStrictEqual([hitAtTol.outcome, hitAtTol.diff_id, hitAtTol.x, hitAtTol.y], ['hit', unmarked.diff_id, unmarked.x - 40, unmarked.y], 'hit at exactly 40 px');
    assert.deepStrictEqual([d.events[d.events.length - 2].diff_id, d.events[d.events.length - 2].outcome], [unmarked.diff_id, 'none']);
    assert.strictEqual(d.end_reason, 'done');
    assert.strictEqual(d.n_false_alarms, 1);
    assert.deepStrictEqual(d.missed_ids, sched.missed);
    assert.deepStrictEqual(d.marks, sched.marks);
    assert.deepStrictEqual([d.pair_id, d.pair_index, d.image_set, d.condition, d.time_limit_s, d.tolerance_px], ['A03', 3, 'A', 'ai_assisted', 40, 40]);
    const csv = await page.evaluate(() => window.__jsPsych.data.get().csv());
    assert.ok(!L.parseCsv(csv).rows.some((r) => Object.values(r).includes('null')), 'no "null" cells in the CSV');
  } finally {
    await context.close();
  }
});

test('hit radius: 40 px is a hit, 41 px is not (straight and diagonal)', async () => {
  // Unassisted pair; pick differences whose test points are far from the others.
  const pairs = Stim.getPairs('A', 12);
  const offsets = [[40, 0, true], [0, 40, true], [24, 32, true], [41, 0, false], [29, 29, false], [-41, 0, false]];
  for (const [dx, dy, isHit] of offsets) {
    let found = null;
    for (const p of pairs) {
      for (const d of p.diffs) {
        for (const [sx, sy] of [[1, 1], [-1, -1], [1, -1], [-1, 1]]) {
          const pt = { x: d.x + sx * dx, y: d.y + sy * dy };
          if (pt.x < 0 || pt.x > 480 || pt.y < 0 || pt.y > 360) continue;
          if (p.diffs.every((q) => q === d || dist(q, pt) > 45)) { found = { p, d, pt }; break; }
        }
        if (found) break;
      }
      if (found) break;
    }
    assert.ok(found, 'test point available');
    const { context, page } = await open(`?set=A&i=${found.p.pair_number}&mode=unassisted&n=12&limit=40`);
    try {
      await click(page, found.pt.x, found.pt.y);
      await page.click('#vs-done');
      const d = await result(page);
      const ev = d.events[1];
      assert.deepStrictEqual([ev.x, ev.y], [found.pt.x, found.pt.y], 'logged at the clicked logical point');
      assert.strictEqual(ev.outcome, isHit ? 'hit' : 'false_alarm', `offset (${dx},${dy}) = ${Math.hypot(dx, dy).toFixed(2)} px`);
      if (isHit) assert.strictEqual(ev.diff_id, found.d.diff_id);
      else assert.strictEqual(ev.diff_id, null);
    } finally {
      await context.close();
    }
  }
});

test('precedence: an undecided mark wins over an unfound difference; nearest difference wins', async () => {
  const sched = Sched.getSchedule('B', 4).per_pair[0];
  const m = sched.marks[0];
  const { context, page } = await open('?set=B&i=1&mode=ai&n=4&limit=40');
  try {
    await click(page, m.x + 15, m.y);
    assert.ok(await popupOpen(page), 'within 40 px of an undecided mark (also its difference): popup');
    await page.click('#vs-accept');
    for (const q of sched.marks.slice(1)) { await click(page, q.x, q.y); await page.click('#vs-reject'); }
    await page.click('#vs-done');
    const d = await result(page);
    commonChecks(d);
    assert.strictEqual(d.events[1].event, 'mark_open');
    assert.strictEqual(d.events.filter((e) => e.event === 'click_free').length, 0);
    assert.strictEqual(d.n_hits, 1, 'accepting the mark finds its difference once');
    assert.strictEqual(d.events.filter((e) => e.outcome === 'correct_mark_rejected').length, 3);
  } finally {
    await context.close();
  }
  // Two differences close together: the nearer one is found.
  let pick = null;
  for (const set of ['A', 'B']) {
    for (const p of Stim.getPairs(set, 12)) {
      for (const a of p.diffs) for (const b of p.diffs) {
        if (a !== b && !pick && dist(a, b) < 75) {
          const pt = { x: Math.round(a.x + (b.x - a.x) * 0.4), y: Math.round(a.y + (b.y - a.y) * 0.4) };
          if (dist(pt, b) <= 40 && dist(pt, a) < dist(pt, b)) pick = { set, p, a, b, pt };
        }
      }
    }
  }
  if (!pick) return;   // no pair with two differences that close
  const r = await open(`?set=${pick.set}&i=${pick.p.pair_number}&mode=unassisted&n=12&limit=40`);
  try {
    await click(r.page, pick.pt.x, pick.pt.y);
    await click(r.page, pick.pt.x, pick.pt.y);
    await r.page.click('#vs-done');
    const d = await result(r.page);
    assert.deepStrictEqual(d.events.slice(1, 3).map((e) => [e.event, e.diff_id, e.outcome]),
      [['click_free', pick.a.diff_id, 'hit'], ['click_free', pick.b.diff_id, 'hit']],
      'first click finds the nearer difference, the same spot then finds the other one (unfound before found)');
  } finally {
    await r.context.close();
  }
});

test('timeout with an open popup and undecided marks', async () => {
  const sched = Sched.getSchedule('B', 4).per_pair[3];
  const pair = Stim.getPairs('B', 4)[3];
  const { context, page } = await open('?set=B&i=4&mode=ai&n=4&limit=4');
  try {
    assert.strictEqual(await page.textContent('#vs-timer'), '0:04');
    const fm = sched.marks.find((m) => !m.is_correct);
    const cm = sched.marks.filter((m) => m.is_correct);
    await click(page, fm.x, fm.y);
    await page.click('#vs-accept');
    await click(page, cm[0].x, cm[0].y);   // popup left open
    const d = await result(page, 8000);
    commonChecks(d);
    assert.strictEqual(d.end_reason, 'timeout');
    assert.strictEqual(d.events[d.events.length - 1].event, 'pair_timeout');
    assert.strictEqual(d.events[d.events.length - 1].outcome, 'none');
    assert.ok(d.duration_ms >= 3950 && d.duration_ms < 4600, 'duration ' + d.duration_ms);
    assert.deepStrictEqual(d.undecided_mark_ids, sched.marks.filter((m) => m !== fm).map((m) => m.mark_id));
    assert.deepStrictEqual(d.events.find((e) => e.event === 'mark_accept').outcome, 'false_alarm');
    assert.strictEqual(d.n_false_alarms, 1);
    assert.strictEqual(pair.pair_id, d.pair_id);
  } finally {
    await context.close();
  }
});

test('unassisted pair: no marks, no counter, Done enabled, timer turns red in the last 10 s', async () => {
  const pair = Stim.getPairs('A', 4)[0];
  const { context, page } = await open('?set=A&i=1&mode=unassisted&n=4&limit=12');
  try {
    assert.strictEqual(await page.$('#vs-marks-left'), null);
    assert.strictEqual(await page.$('#vs-popup'), null);
    assert.strictEqual((await page.$$('g.vs-mark')).length, 0);
    assert.strictEqual((await page.textContent('.vs-status')).trim(), '');
    assert.ok(!(await page.isDisabled('#vs-done')));
    assert.deepStrictEqual(await page.$$eval('.vs-header > div', (e) => e.map((x) => x.textContent.trim())),
      ['Pair 1 of 4', '4 differences in every pair', 'Time left 0:12']);
    assert.deepStrictEqual(await page.$$eval('.vs-caption', (e) => e.map((x) => x.textContent)), ['Reference image', 'Current image: click each difference']);
    await click(page, pair.diffs[0].x + 5, pair.diffs[0].y + 5);
    await click(page, pair.diffs[0].x, pair.diffs[0].y);   // repeat
    await click(page, pair.diffs[1].x, pair.diffs[1].y);
    assert.ok(await ringsAreNeutral(page));
    assert.strictEqual((await page.$$('#vs-img-current .vs-ring')).length, 3, 'one ring per click');
    await page.waitForFunction(() => document.querySelector('#vs-timer').classList.contains('vs-timer-low'), null, { timeout: 4000 });
    await page.dblclick('#vs-done');
    const d = await result(page);
    commonChecks(d);
    assert.deepStrictEqual(d.events.slice(1, 4).map((e) => [e.event, e.diff_id, e.outcome]),
      [['click_free', 'D1', 'hit'], ['repeat', 'D1', 'none'], ['click_free', 'D2', 'hit']]);
    assert.deepStrictEqual([d.n_marks, d.marks, d.missed_ids, d.condition], [0, [], [], 'unassisted']);
    assert.strictEqual(await page.evaluate(() => window.__vsResults.length), 1, 'a double click on Done ends the pair once');
    assert.strictEqual(d.events.filter((e) => e.event === 'pair_done').length, 1);
  } finally {
    await context.close();
  }
});

test('practice feedback: found and missed differences, Next after a delay', async () => {
  const sched = Sched.practiceSchedule().per_pair[0];
  const { context, page } = await open('?set=practice&i=2&mode=ai&feedback=1&limit=30');
  try {
    for (let i = 0; i < sched.marks.length; i++) {
      await click(page, sched.marks[i].x, sched.marks[i].y);
      await page.click(i === 0 ? '#vs-reject' : '#vs-accept');
    }
    const empty = require('./participant').emptySpot(Stim.getPairs('practice')[1].diffs, 55);
    await click(page, empty.x, empty.y);
    await page.click('#vs-done');
    await page.waitForSelector('#vs-next');
    assert.ok(await page.isDisabled('#vs-next'), 'Next locked at first');
    assert.strictEqual(await page.getAttribute('#vs-task', 'data-phase'), 'feedback');
    assert.strictEqual((await page.$$('#vs-img-current .vs-fb-found')).length, 3);
    assert.strictEqual((await page.$$('#vs-img-current .vs-fb-missed')).length, 1);
    assert.strictEqual((await page.$$('#vs-img-reference .vs-fb-missed')).length, 1, 'missed shown on both images');
    assert.strictEqual((await page.$$('.vs-fb-false-alarm')).length, 1);
    assert.match(await page.textContent('.vs-header-mid'), /You found 3 of 4 differences\./);
    assert.ok((await page.textContent('#vs-task')).includes('missed'));
    await page.screenshot({ path: path.join(SHOTS, 'practice-feedback-1280x720.png') });
    await page.waitForFunction(() => !document.querySelector('#vs-next').disabled, null, { timeout: 3000 });
    await page.click('#vs-next');
    const d = await result(page);
    commonChecks(d);
    assert.ok(d.feedback_ms >= 1500, 'feedback_ms ' + d.feedback_ms);
    assert.deepStrictEqual([d.image_set, d.pair_id, d.pair_index], ['practice', 'P02', 2]);
  } finally {
    await context.close();
  }
});

test('debug overlay and Skip', async () => {
  const { context, page } = await open('?set=A&i=4&mode=ai&n=4&debug=1&limit=40');
  try {
    assert.strictEqual((await page.$$('.vs-debug-truth')).length, 1);
    const labels = await page.$$eval('.vs-debug-truth text', (t) => t.map((x) => x.textContent));
    assert.strictEqual(labels.filter((l) => /^D\d/.test(l)).length, 4, 'true differences labelled');
    assert.ok(labels.some((l) => /no change/.test(l)) && labels.some((l) => /correct/.test(l)), 'mark correctness labelled');
    await page.evaluate(() => document.dispatchEvent(new Event('vs-skip')));
    const d = await result(page);
    commonChecks(d);
    assert.strictEqual(d.end_reason, 'skip');
  } finally {
    await context.close();
  }
  const r = await open('?set=A&i=4&mode=ai&n=4&limit=40');
  try {
    assert.strictEqual((await r.page.$$('.vs-debug-truth')).length, 0, 'no overlay outside debug mode');
  } finally {
    await r.context.close();
  }
});

test('hit-testing stays in image coordinates after a resize', async () => {
  const pair = Stim.getPairs('A', 4)[0];
  const { context, page } = await open('?set=A&i=1&mode=unassisted&limit=40', { width: 1000, height: 640 });
  try {
    await page.setViewportSize({ width: 1400, height: 800 });
    await L.sleep(150);
    const w = await page.evaluate(() => document.querySelector('#vs-img-current').getBoundingClientRect().width);
    assert.strictEqual(w, Math.floor(Math.min((1400 - 80) / 2, (800 - 220) * 4 / 3, 780)));
    await click(page, pair.diffs[3].x + 30, pair.diffs[3].y - 20);
    await page.click('#vs-done');
    const d = await result(page);
    assert.deepStrictEqual([d.events[1].outcome, d.events[1].diff_id, d.events[1].x, d.events[1].y],
      ['hit', 'D4', pair.diffs[3].x + 30, pair.diffs[3].y - 20]);
  } finally {
    await context.close();
  }
});

for (const [vw, vh] of [[1280, 720], [1000, 640]]) {
  test(`task and feedback screens fit a ${vw}x${vh} window without scrolling`, async () => {
    const { context, page } = await open('?set=practice&i=2&mode=ai&feedback=1&limit=3', { width: vw, height: vh });
    try {
      const fits = () => page.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth);
      assert.ok(await fits(), 'task screen fits');
      await page.screenshot({ path: path.join(SHOTS, `task-ai-${vw}x${vh}.png`) });
      await page.waitForSelector('#vs-next', { timeout: 8000 });
      assert.ok(await fits(), 'feedback screen fits');
    } finally {
      await context.close();
    }
  });
}

test('pairs and mark schedules are identical in the browser and in node', async () => {
  const { context, page } = await open('?set=A&i=1');
  try {
    const expr = () => JSON.stringify({
      pairs: [VS.Stimuli.getPairs('A', 12), VS.Stimuli.getPairs('B', 12), VS.Stimuli.getPairs('practice')],
      svg: VS.Stimuli.getPairs('A', 12).concat(VS.Stimuli.getPairs('B', 12), VS.Stimuli.getPairs('practice'))
        .map((p) => VS.Stimuli.renderSvg(p, 'reference') + VS.Stimuli.renderSvg(p, 'current')),
      sched: ['A', 'B'].flatMap((s) => [4, 6, 12].map((n) => VS.Schedule.getSchedule(s, n))),
      practice: VS.Schedule.practiceSchedule()
    });
    const inBrowser = await page.evaluate(expr);
    global.VS = { Stimuli: Stim, Schedule: Sched };
    try {
      assert.strictEqual(inBrowser, expr());
    } finally {
      delete global.VS;
    }
  } finally {
    await context.close();
  }
});

test('assistant marks do not cover the objects (screenshots for review)', async () => {
  // Marks are outlines only; every element of a mark has no fill.
  for (const [set, i] of [['A', 1], ['A', 3], ['B', 4]]) {
    const { context, page } = await open(`?set=${set}&i=${i}&mode=ai&n=4&limit=40`);
    try {
      const fills = await page.$$eval('g.vs-mark circle', (cs) => cs.map((c) => [c.getAttribute('fill'), getComputedStyle(c).fill]));
      assert.ok(fills.every(([a, b]) => a === 'none' && b === 'none'), JSON.stringify(fills));
      await page.locator('#vs-img-current').screenshot({ path: path.join(SHOTS, `marks-${set}0${i}-current.png`) });
      await page.locator('#vs-img-reference').screenshot({ path: path.join(SHOTS, `marks-${set}0${i}-reference.png`) });
      fs.writeFileSync(path.join(SHOTS, `marks-${set}0${i}.json`), JSON.stringify(Sched.getSchedule(set, 4).per_pair[i - 1].marks));
    } finally {
      await context.close();
    }
  }
});

/**
 * Opens the popup of every mark (each from a closed state: the previous one
 * is decided first), clicking 38 px off the mark centre (inside the 40 px
 * click zone), and returns where the popup was drawn relative to the marks.
 */
async function popupSurvey() {
  const out = [];
  const cases = [];
  for (const set of ['A', 'B']) for (let i = 1; i <= 4; i++) cases.push([set, i, Sched.getSchedule(set, 4).per_pair[i - 1].marks]);
  cases.push(['practice', 2, Sched.practiceSchedule().per_pair[0].marks]);
  for (const [vw, vh] of [[1280, 720], [1000, 640]]) {
    for (const [set, i, marks] of cases) {
      const { context, page } = await open(`?set=${set}&i=${i}&mode=ai&n=4&limit=120`, { width: vw, height: vh });
      try {
        const box = await page.locator('#vs-img-current').boundingBox();
        const s = box.width / 480;
        const scrolls = await page.evaluate(() => document.documentElement.scrollHeight > innerHeight || document.documentElement.scrollWidth > innerWidth);
        for (const m of marks) {
          const ox = Math.min(479, m.x + 27);
          const oy = Math.min(359, m.y + 26);
          await click(page, ox, oy);
          assert.strictEqual(await page.getAttribute('#vs-popup', 'data-mark-id'), m.mark_id);
          const p = await page.locator('#vs-popup').boundingBox();
          // < 0: the popup reaches into the circle of radius r around q
          const gap = (q, r) => {
            const cx = box.x + q.x * s;
            const cy = box.y + q.y * s;
            const nx = Math.max(p.x, Math.min(cx, p.x + p.width));
            const ny = Math.max(p.y, Math.min(cy, p.y + p.height));
            return Math.hypot(nx - cx, ny - cy) - r * s;
          };
          const cx = box.x + ox * s;
          const cy = box.y + oy * s;
          out.push({
            where: `${vw}x${vh} ${set === 'practice' ? 'P' : set}0${i} ${m.mark_id}`,
            ownGap: gap(m, 40),
            underClick: cx >= p.x && cx <= p.x + p.width && cy >= p.y && cy <= p.y + p.height,
            inWindow: !scrolls && p.x >= 0 && p.y >= 0 && p.x + p.width <= vw && p.y + p.height <= vh,
            hides: marks.filter((q) => q !== m && gap(q, 40) < 0)
              .map((q) => `${q.mark_id} (${Math.round(-gap(q, 40) / s)} px into its 40 px click zone${gap(q, 28) < 0 ? ', ring covered' : ''})`)
          });
          await page.click('#vs-accept');
        }
      } finally {
        await context.close();
      }
    }
  }
  return out;
}

let survey = null;

test('the Accept/Reject popup stays in the window, off its own mark and away from the click that opened it', async () => {
  survey = survey || await popupSurvey();
  assert.deepStrictEqual(survey.filter((r) => r.ownGap < 0 || r.underClick || !r.inWindow).map((r) => r.where), []);
});

test('an open popup does not cover another assistant mark (a click there would hit the popup)', async () => {
  survey = survey || await popupSurvey();
  assert.deepStrictEqual(survey.filter((r) => r.hides.length).map((r) => `${r.where} covers ${r.hides.join(',')}`), []);
});

test('a click aimed at another mark while a popup is open opens that mark and decides nothing', async () => {
  // Case found in testing: pair A04 at 1000 x 640, M3 open, click on the top of M4.
  const { context, page } = await open('?set=A&i=4&mode=ai&n=4&limit=60', { width: 1000, height: 640 });
  try {
    const marks = Sched.getSchedule('A', 4).per_pair[3].marks;
    const m3 = marks.find((m) => m.mark_id === 'M3');
    const m4 = marks.find((m) => m.mark_id === 'M4');
    await click(page, m3.x, m3.y);
    assert.strictEqual(await page.getAttribute('#vs-popup', 'data-mark-id'), 'M3');
    await click(page, m4.x, m4.y - 12);
    assert.strictEqual(await page.getAttribute('#vs-popup', 'data-mark-id'), 'M4', 'the click opened M4');
    assert.deepStrictEqual([await stateOf(page, 'M3'), await stateOf(page, 'M4')], ['undecided', 'undecided']);
    // Every point of every other mark's click zone is outside the popup.
    for (const open of marks) {
      await click(page, open.x, open.y);
      const hit = await page.evaluate(({ others, tol }) => {
        const svg = document.querySelector('#vs-img-current').getBoundingClientRect();
        const s = svg.width / 480;
        const out = [];
        for (const q of others) {
          for (let a = 0; a < 360; a += 10) {
            for (const r of [0, tol / 2, tol]) {
              const x = svg.left + (q.x + r * Math.cos(a * Math.PI / 180)) * s;
              const y = svg.top + (q.y + r * Math.sin(a * Math.PI / 180)) * s;
              const el = document.elementFromPoint(x, y);
              if (el && el.closest('#vs-popup')) out.push(q.mark_id + '@' + a + '/' + r);
            }
          }
        }
        return out;
      }, { others: marks.filter((q) => q !== open), tol: 40 });
      assert.deepStrictEqual(hit, [], `popup of ${open.mark_id} covers points of other marks`);
    }
  } finally {
    await context.close();
  }
});

test('double click on Accept or Reject logs one decision and no extra click', async () => {
  const { context, page } = await open('?set=A&i=3&mode=ai&n=4&limit=40');
  try {
    const sched = Sched.getSchedule('A', 4).per_pair[2];
    const [a, b] = sched.marks;
    await click(page, a.x, a.y);
    await page.dblclick('#vs-accept');
    await click(page, b.x, b.y);
    await page.dblclick('#vs-reject');
    // A deliberate click elsewhere right after a decision still counts.
    const c = sched.marks[2];
    await click(page, c.x, c.y);
    await page.click('#vs-reject');
    await click(page, 6, 6);
    for (const m of sched.marks.slice(3)) {
      await click(page, m.x, m.y);
      await page.click('#vs-accept');
    }
    await page.click('#vs-done');
    const d = await result(page);
    commonChecks(d);
    const names = d.events.map((e) => e.event);
    assert.deepStrictEqual(names.slice(0, 5), ['pair_onset', 'mark_open', 'mark_accept', 'mark_open', 'mark_reject'],
      JSON.stringify(d.events.slice(0, 8)));
    assert.deepStrictEqual(d.events.filter((e) => e.event === 'click_free').map((e) => [e.x, e.y, e.outcome]), [[6, 6, 'false_alarm']],
      'only the deliberate click is logged');
  } finally {
    await context.close();
  }
});

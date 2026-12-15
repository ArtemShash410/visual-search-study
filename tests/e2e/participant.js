'use strict';
/*
 * Scripted participant for the full task (index.html).
 *
 * play(page, opts) walks through every screen until the end screen (or the
 * "declined" screen), answering questionnaires and playing the image pairs
 * with a fixed, known behaviour, and returns a log of what it saw and what
 * it expects in the data. It reads the current pair, its marks and the true
 * differences from the running jsPsych trial (VS.jsPsych.getCurrentTrial()).
 *
 * Main-block behaviour (pair k of the block):
 *   with assistant marks:
 *     k=1  accept all marks, click a decided mark, one free click on nothing
 *     k=2  reject the first mark (a correct one), accept the rest
 *     k=3  accept the first mark on an unchanged object, find the unmarked
 *          differences with free clicks
 *     k>=4 reject marks on unchanged objects, leave unmarked differences
 *   on your own:
 *     k=1  find all 4, then click one of them again (repeat)
 *     k=2  find 3, one click on nothing
 *     k=3  find 2
 *     k>=4 find all 4
 *   opts.timeoutPair = {block, pair}: on that pair leave one mark undecided
 *   (or stop after one difference) and wait for the timer.
 *
 * opts.human = {pairMs, practiceMs, read: {screen: ms}} spreads the actions
 * over pairMs per pair and waits read[screen] ms on each text screen
 * (used by the session length check).
 */
const { clickLogical, sleep } = require('./lib');

const TOL = 40;

async function currentTask(page) {
  return page.evaluate(() => {
    if (document.querySelector('.vs-end')) return { task: 'end', idx: -1 };
    const jp = window.VS && window.VS.jsPsych;
    if (!jp) {
      if (document.querySelector('#vs-shell .vs-shell-error, #vs-check-again')) return { task: 'shell', idx: -1 };
      return { task: null, idx: -1 };
    }
    const t = jp.getCurrentTrial();
    const idx = jp.getProgress().current_trial_global;
    if (!t) return { task: document.body.innerText.includes('You chose not to take part') ? 'declined' : null, idx };
    return { task: t.data && t.data.task, idx };
  });
}

async function waitNextTrial(page, idx, timeout = 120000) {
  await page.waitForFunction((prev) => {
    if (document.querySelector('.vs-end')) return true;
    if (document.body.innerText.includes('You chose not to take part')) return true;
    const jp = window.VS && window.VS.jsPsych;
    return jp && jp.getProgress().current_trial_global !== prev;
  }, idx, { timeout, polling: 50 });
}

function emptySpot(points, avoidRadius) {
  for (let y = 30; y <= 330; y += 10) {
    for (let x = 30; x <= 450; x += 10) {
      if (points.every((p) => Math.hypot(p.x - x, p.y - y) > avoidRadius)) return { x, y };
    }
  }
  throw new Error('no empty spot');
}

/** Plan of actions for one pair: list of {kind, ...} plus the expected counters. */
function planPair(info, opts) {
  const { pair, marks, missed, condition, pairNumber, block, practice } = info;
  const diffs = pair.diffs;
  const actions = [];
  const exp = { hits: 0, false_alarms: 0, decided: 0, found: new Set(), end: 'done' };
  const near = (d, dx = 6, dy = -5) => ({ x: d.x + dx, y: d.y + dy });
  const hitFree = (d) => { actions.push({ kind: 'click', at: near(d), label: 'hit ' + d.diff_id }); exp.hits++; exp.found.add(d.diff_id); };
  const empty = emptySpot(diffs.concat(marks), TOL + 12);
  const timeout = opts.timeoutPair && !practice && opts.timeoutPair.block === block && opts.timeoutPair.pair === pairNumber;

  if (practice) {
    if (marks.length) marks.forEach((m) => { actions.push({ kind: 'mark', mark: m, accept: true }); exp.hits++; exp.decided++; });
    else diffs.slice(0, 2).forEach(hitFree);
    return { actions, exp };
  }

  if (condition === 'ai_assisted') {
    marks.forEach((m, i) => {
      let accept = true;
      if (m.is_correct) {
        if (pairNumber === 2 && i === 0) accept = false;
      } else {
        accept = pairNumber === 3 && !marks.slice(0, i).some((q) => !q.is_correct);
      }
      if (timeout && i === marks.length - 1) return;   // leave the last mark undecided
      actions.push({ kind: 'mark', mark: m, accept });
      exp.decided++;
      if (accept && m.is_correct) { exp.hits++; exp.found.add(m.diff_id); }
      if (accept && !m.is_correct) exp.false_alarms++;
    });
    if (pairNumber === 1) {
      actions.push({ kind: 'click', at: { x: marks[0].x + 4, y: marks[0].y + 4 }, label: 'decided mark' });
      actions.push({ kind: 'click', at: empty, label: 'nothing' });
      exp.false_alarms++;
    }
    if (pairNumber === 3) missed.forEach((id) => hitFree(diffs.find((d) => d.diff_id === id)));
  } else {
    const nFind = timeout ? 1 : ({ 1: 4, 2: 3, 3: 2 })[pairNumber] || 4;
    diffs.slice(0, nFind).forEach(hitFree);
    if (pairNumber === 1 && !timeout) actions.push({ kind: 'click', at: near(diffs[0], -5, 4), label: 'repeat' });
    if (pairNumber === 2) { actions.push({ kind: 'click', at: empty, label: 'nothing' }); exp.false_alarms++; }
  }
  if (timeout) exp.end = 'timeout';
  return { actions, exp };
}

async function doPair(page, opts, log, ctx) {
  const info = await page.evaluate(() => {
    const t = window.VS.jsPsych.getCurrentTrial();
    const root = document.querySelector('#vs-task');
    return {
      pair: t.pair, marks: t.marks || [], missed: t.missed || [], condition: t.condition,
      pairNumber: t.pair_number, nPairs: t.n_pairs, timeLimit: t.time_limit_s, feedback: !!t.feedback,
      debug: !!t.debug, task: t.data.task, block: t.data.block_number, image_set: t.data.image_set,
      dom: {
        pairId: root.dataset.pairId, condition: root.dataset.condition,
        header: [...root.querySelectorAll('.vs-header > div')].map((e) => e.textContent.trim()),
        captions: [...root.querySelectorAll('.vs-caption')].map((e) => e.textContent.trim()),
        status: root.querySelector('.vs-status').textContent.trim(),
        marks: [...root.querySelectorAll('g.vs-mark')].map((g) => {
          const c = g.querySelector('.vs-mark-ring');
          return { mark_id: g.dataset.markId, x: +c.getAttribute('cx'), y: +c.getAttribute('cy'), state: g.dataset.state };
        }),
        doneDisabled: document.querySelector('#vs-done').disabled,
        hasPopup: !!document.querySelector('#vs-popup'),
        hasCounter: !!document.querySelector('#vs-marks-left'),
        debugOverlay: !!document.querySelector('.vs-debug-truth')
      }
    };
  });
  const practice = info.task === 'practice_pair';
  const { actions, exp } = planPair(Object.assign({ practice }, info), opts);
  const rec = {
    task: info.task, pair_id: info.pair.pair_id, condition: info.condition, block: info.block, image_set: info.image_set,
    pairNumber: info.pairNumber, nPairs: info.nPairs, timeLimit: info.timeLimit, feedback: info.feedback, debug: info.debug,
    marks: info.marks, missed: info.missed, dom: info.dom, expected: { hits: exp.hits, false_alarms: exp.false_alarms, end: exp.end }
  };
  log.pairs.push(rec);
  if (opts.onPairStart) await opts.onPairStart(page, rec);

  const human = opts.human;
  const useMs = human ? (practice ? human.practiceMs : human.pairMs) : 0;
  const t0 = Date.now();
  const gap = human ? Math.floor(useMs / (actions.length + 1)) : 0;
  for (const a of actions) {
    if (gap) await sleep(gap);
    if (a.kind === 'click') {
      await clickLogical(page, a.at.x, a.at.y);
    } else {
      await clickLogical(page, a.mark.x, a.mark.y);
      const btn = a.accept ? '#vs-accept' : '#vs-reject';
      await page.waitForSelector(btn, { state: 'visible', timeout: 3000 });
      await page.click(btn);
    }
  }
  rec.doneDisabledBeforeLastDecision = null;
  if (exp.end === 'timeout') {
    rec.doneDisabledAtTimeout = await page.$eval('#vs-done', (b) => b.disabled).catch(() => null);
    // Leave a popup open on the undecided mark until the timer ends.
    const und = info.marks.find((m) => !actions.some((a) => a.mark && a.mark.mark_id === m.mark_id));
    if (und) await clickLogical(page, und.x, und.y);
  } else {
    if (human) {
      const left = useMs - (Date.now() - t0);
      if (left > 0) await sleep(left);
    }
    const done = await page.$('#vs-done');
    if (done && await done.isEnabled()) await done.click();
    else rec.doneNotEnabled = true;
  }
  if (info.feedback) {
    await page.waitForSelector('#vs-next', { timeout: (info.timeLimit + 5) * 1000 });
    rec.feedback = await page.evaluate(() => ({
      nextDisabled: document.querySelector('#vs-next').disabled,
      found: document.querySelectorAll('#vs-img-current .vs-fb-found').length,
      missed: document.querySelectorAll('#vs-img-current .vs-fb-missed').length,
      header: document.querySelector('.vs-header-mid').textContent
    }));
    if (human) await sleep(human.read.feedback || 0);
    await page.waitForSelector('#vs-next:not([disabled])', { timeout: 10000 });
    await page.click('#vs-next');
  }
  await waitNextTrial(page, ctx.idx, (info.timeLimit + 30) * 1000);
}

async function doTlx(page, opts, log) {
  const n = log.tlx.length;
  const values = (opts.tlxValues && opts.tlxValues[n]) || [10, 20, 30, 40, 50, 60];
  const keys = ['md', 'pd', 'td', 'pf', 'ef', 'fr'];
  const c = await page.evaluate((keys) => ({
    checked: document.querySelectorAll('#vs-tlx input:checked').length,
    disabled: document.querySelector('#vs-tlx-continue').disabled,
    radios: keys.map((k) => [...document.querySelectorAll(`#vs-tlx input[name="${k}"]`)].map((i) => +i.value)),
    instruction: document.querySelector('.vs-tlx-instruction').textContent,
    labels: [...document.querySelectorAll('.vs-tlx-label')].map((e) => e.textContent),
    anchors: [...document.querySelectorAll('.vs-tlx-anchors')].map((e) => [...e.children].map((s) => s.textContent))
  }), keys);
  if (opts.human) await sleep((opts.human.read.tlx || [])[n] || 0);
  for (let i = 0; i < 6; i++) {
    if (i === 5) c.disabledAfter5 = await page.$eval('#vs-tlx-continue', (b) => b.disabled);
    await page.click(`label:has(input[name="${keys[i]}"][value="${values[i]}"])`);
  }
  c.disabledAfter6 = await page.$eval('#vs-tlx-continue', (b) => b.disabled);
  c.values = values;
  log.tlx.push(c);
  await page.click('#vs-tlx-continue');
}

async function play(page, opts = {}) {
  const log = { screens: [], times: [], pairs: [], tlx: [], quizAttempts: 0, tutorialPages: 0 };
  const human = opts.human;
  const read = (k) => (human && human.read[k]) || 0;
  const deadline = Date.now() + (opts.timeoutMs || 300000);
  let lastIdx = null;
  while (Date.now() < deadline) {
    const { task, idx } = await currentTask(page);
    if (task === 'end') {
      log.screens.push('end');
      log.times.push(['end', Date.now()]);
      log.endText = await page.$eval('.vs-end', (e) => e.innerText);
      return log;
    }
    if (task === 'declined' || task === 'shell') { log.screens.push(task); return log; }
    if (!task || idx === lastIdx) { await sleep(40); continue; }
    if (opts.stopAt === task) { log.screens.push('stopped:' + task); return log; }
    lastIdx = idx;
    log.screens.push(task);
    log.times.push([task, Date.now()]);
    if (opts.onScreen) await opts.onScreen(page, task);
    const ctx = { idx };
    const skip = opts.skip && opts.skip.includes(task);
    if (skip) {
      await page.waitForSelector('#vs-debug-skip');
      await page.click('#vs-debug-skip');
      await waitNextTrial(page, idx);
      continue;
    }
    switch (task) {
      case 'consent': {
        await page.waitForSelector('#consent-agree');
        log.consentDisabledBefore = await page.$eval('#consent-continue', (b) => b.disabled);
        await sleep(read('consent'));
        if (opts.decline) {
          await page.click('#consent-decline');
          await page.waitForFunction(() => document.body.innerText.includes('You chose not to take part'));
          log.screens.push('declined');
          return log;
        }
        await page.check('#consent-agree');
        log.consentDisabledAfter = await page.$eval('#consent-continue', (b) => b.disabled);
        await page.click('#consent-continue');
        break;
      }
      case 'fullscreen':
        await page.waitForSelector('#jspsych-fullscreen-btn');
        await sleep(read('fullscreen'));
        await page.click('#jspsych-fullscreen-btn');
        break;
      case 'background': {
        const b = Object.assign({ age: 34, gender: 'woman', vision_ok: 'yes', imaging_experience: 'no', puzzle_experience: 4, ai_tool_use: 2, attn1: 'rarely' }, opts.background || {});
        await page.waitForSelector('#vs-age');
        await sleep(read('background'));
        await page.fill('#vs-age', String(b.age));
        await page.click(`label:has(input[name="gender"][value="${b.gender}"])`);
        await page.click(`label:has(input[name="vision_ok"][value="${b.vision_ok}"])`);
        await page.click(`label:has(input[name="imaging_experience"][value="${b.imaging_experience}"])`);
        await page.click(`label:has(input[name="puzzle_experience"][value="${b.puzzle_experience}"])`);
        await page.click(`label:has(input[name="ai_tool_use"][value="${b.ai_tool_use}"])`);
        await page.selectOption('#vs-attn1', b.attn1);
        await page.click('#jspsych-survey-html-form-next');
        break;
      }
      case 'tutorial': {
        let lastText = null;
        for (let guard = 0; guard < 400; guard++) {
          const now = await currentTask(page);
          if (now.idx !== idx) break;
          const btn = await page.$('#jspsych-instructions-next');
          const text = btn ? await page.$eval('#jspsych-content', (e) => e.innerText) : null;
          if (!btn || text === lastText) { await sleep(40); continue; }
          lastText = text;
          if (log.tutorialPages === 0) log.tutorialText = text;
          log.tutorialPages++;
          await sleep(read('tutorialPage'));
          await btn.click();
        }
        continue;   // the loop resumes on the next trial
      }
      case 'quiz': {
        log.quizAttempts++;
        await page.waitForSelector('input[name="q1"]');
        await sleep(read('quiz'));
        const wrong = opts.quizWrongFirst && log.quizAttempts === 1;
        await page.click('label:has(input[name="q1"][value="c"])');
        await page.click(`label:has(input[name="q2"][value="${wrong ? 'a' : 'b'}"])`);
        await page.click('label:has(input[name="q3"][value="b"])');
        await page.click('#jspsych-survey-html-form-next');
        break;
      }
      case 'practice_pair':
      case 'pair':
        await page.waitForSelector('#vs-task[data-phase="task"]');
        await page.waitForFunction(() => document.querySelector('#vs-timer') && document.querySelector('#vs-timer').textContent !== '');
        await doPair(page, opts, log, ctx);
        continue;
      case 'tlx':
        await page.waitForSelector('#vs-tlx');
        await doTlx(page, opts, log);
        break;
      case 'attn2':
        await page.waitForSelector('input[name="attn2"]');
        await sleep(read('attn2'));
        await page.click(`label:has(input[name="attn2"][value="${opts.attn2 || 1}"])`);
        await page.click('#jspsych-survey-html-form-next');
        break;
      case 'break': {
        const btn = '#jspsych-html-button-response-btngroup button';
        await page.waitForSelector('#vs-break-countdown');
        log.break = {
          disabledAtStart: await page.$eval(btn, (b) => b.disabled),
          text0: await page.$eval('#vs-break-countdown', (e) => e.textContent),
          t0: Date.now()
        };
        await page.waitForSelector(btn + ':not([disabled])', { timeout: 180000 });
        log.break.enabledAfterMs = Date.now() - log.break.t0;
        log.break.textEnd = await page.$eval('#vs-break-countdown', (e) => e.textContent);
        await sleep(read('breakClick'));
        await page.click(btn);
        break;
      }
      case 'trust': {
        await page.waitForSelector('input[name="trust_1"]');
        log.trustRows = await page.$$eval('table.vs-likert tbody tr', (rows) => rows.map((r) => [r.querySelector('input').name, r.querySelector('th').textContent]));
        await sleep(read('trust'));
        const vals = opts.trust || [2, 2, 3, 3, 2, 5, 5, 6, 5, 5, 6, 4];
        for (let i = 1; i <= 12; i++) await page.click(`input[name="trust_${i}"][value="${vals[i - 1]}"]`);
        await page.click(`input[name="attn3"][value="${opts.attn3 || 4}"]`);
        await page.click('#jspsych-survey-html-form-next');
        break;
      }
      case 'save':
      case 'session_end':
      case 'block_summary':
        // Function trials: nothing to do.
        if (task === 'save') log.saveStartedAt = Date.now();
        await waitNextTrial(page, idx, 120000);
        continue;
      case 'save_fallback': {
        await page.waitForSelector('.vs-fallback');
        log.fallbackText = await page.$eval('.vs-fallback', (e) => e.innerText);
        if (opts.onFallback) await opts.onFallback(page, log);
        await page.click('#jspsych-html-button-response-btngroup button');
        break;
      }
      default: {
        // practice_intro, block_intro, debrief: one button.
        const btn = await page.waitForSelector('#jspsych-html-button-response-btngroup button', { timeout: 10000 });
        if (task === 'debrief') log.debriefText = await page.$eval('#jspsych-content', (e) => e.innerText);
        if (task === 'block_intro') (log.blockIntros = log.blockIntros || []).push(await page.$eval('#jspsych-content', (e) => e.innerText));
        await sleep(read(task));
        await btn.click();
      }
    }
    await waitNextTrial(page, idx);
  }
  throw new Error('participant did not reach the end; screens: ' + log.screens.join(' > '));
}

module.exports = { play, planPair, emptySpot };

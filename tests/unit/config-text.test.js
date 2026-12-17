'use strict';
// config.js profiles and the participant-facing wording in js/text.js.

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG = require(path.join(ROOT, 'config.js'));
const TEXT = require(path.join(ROOT, 'js', 'text.js'));
const S = require(path.join(ROOT, 'js', 'stimuli.js'));
const Sch = require(path.join(ROOT, 'js', 'ai-schedule.js'));

/** Visible text of an HTML snippet, whitespace collapsed. */
function plain(html) {
  return String(html).replace(/<[^>]*>/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/&#10003;/g, '✓').replace(/&#10007;/g, '✗').replace(/\s+/g, ' ').trim();
}

test('default profile is short15: 4 pairs, 40 s pairs, 30 s practice, 20 s break', () => {
  assert.strictEqual(CONFIG.ACTIVE_PROFILE, 'short15');
  assert.strictEqual(CONFIG.N_PAIRS_PER_BLOCK, 4);
  assert.strictEqual(CONFIG.PAIR_TIME_LIMIT_S, 40);
  assert.strictEqual(CONFIG.PRACTICE_TIME_LIMIT_S, 30);
  assert.strictEqual(CONFIG.BREAK_SECONDS, 20);
  assert.strictEqual(CONFIG.PROFILE_LABEL, 'about 15 minutes');
});

test('profiles: pilot30 and full40 keep the original timings', () => {
  const P = CONFIG.PROFILES;
  assert.deepStrictEqual(Object.keys(P).sort(), ['full40', 'pilot30', 'short15']);
  const pick = (p) => [p.N_PAIRS_PER_BLOCK, p.PAIR_TIME_LIMIT_S, p.PRACTICE_TIME_LIMIT_S, p.BREAK_SECONDS];
  assert.deepStrictEqual(pick(P.pilot30), [6, 60, 60, 60]);
  assert.deepStrictEqual(pick(P.full40), [12, 60, 60, 60]);
  for (const [name, p] of Object.entries(P)) {
    assert.ok(Number.isInteger(p.N_PAIRS_PER_BLOCK) && p.N_PAIRS_PER_BLOCK >= 1 && p.N_PAIRS_PER_BLOCK <= CONFIG.POOL_SIZE, name);
    assert.ok(p.PAIR_TIME_LIMIT_S >= 10 && p.PRACTICE_TIME_LIMIT_S >= 10 && p.BREAK_SECONDS >= 0, name);
    assert.match(p.PROFILE_LABEL, /^about \d+( to \d+)? minutes$/, name);
    // Both image sets can supply this many pairs and a valid mark schedule.
    for (const set of ['A', 'B']) {
      const pairs = S.getPairs(set, p.N_PAIRS_PER_BLOCK, CONFIG);
      const s = Sch.getSchedule(set, p.N_PAIRS_PER_BLOCK, CONFIG);
      assert.ok(Sch.validate(s, pairs, CONFIG).ok, name + ' ' + set);
    }
  }
});

test('fixed settings from the study design', () => {
  assert.strictEqual(CONFIG.HIT_TOLERANCE_PX, 40);
  assert.strictEqual(CONFIG.MARK_RADIUS, 28);
  assert.strictEqual(CONFIG.MIN_WINDOW_WIDTH, 1000);
  assert.strictEqual(CONFIG.POOL_SIZE, 12);
  assert.strictEqual(CONFIG.N_PRACTICE_PAIRS, 2);
  assert.strictEqual(CONFIG.LEAD_IN_PAIRS, 2);
  assert.strictEqual(CONFIG.MAX_UNMATCHED_PER_PAIR, 2);
  assert.strictEqual(CONFIG.DEBUG_PAIR_TIME_LIMIT_S, 10);
  assert.deepStrictEqual(CONFIG.SEEDS, { A: 1101, B: 2202, practice: 3303, schedule: 4404 });
  assert.strictEqual(CONFIG.DEBUG, false);
  assert.strictEqual(typeof CONFIG.DATAPIPE_EXPERIMENT_ID, 'string');
  assert.ok(CONFIG.DATAPIPE_EXPERIMENT_ID === 'REPLACE_ME' || /^[A-Za-z0-9]{12}$/.test(CONFIG.DATAPIPE_EXPERIMENT_ID),
    'DataPipe ID is the placeholder or a 12-character ID');
  assert.ok(CONFIG.SAVE_TIMEOUT_MS > 0 && CONFIG.SAVE_RETRY_DELAY_MS >= 0);
  assert.strictEqual(typeof CONFIG.ASSIGN_CELL_VIA_DATAPIPE, 'boolean');
  assert.ok(Number.isInteger(CONFIG.CELL_ASSIGN_TIMEOUT_MS) && CONFIG.CELL_ASSIGN_TIMEOUT_MS > 0 &&
    CONFIG.CELL_ASSIGN_TIMEOUT_MS <= 10000, 'CELL_ASSIGN_TIMEOUT_MS: a short wait in ms');
});

test('information letter: required elements, duration from the profile', () => {
  const t = plain(TEXT.consent.html());
  assert.ok(t.includes('how people compare images, with and without a computer assistant'), 'neutral purpose');
  assert.ok(t.includes('This takes about 15 minutes.'), 'duration');
  assert.ok(!/25|30 min/.test(t), 'no old duration');
  assert.match(t, /voluntary/i);
  assert.ok(t.includes('stop at any time without giving a reason'));
  assert.ok(t.includes('do not store your name'));
  assert.ok(t.includes('We do not store your IP address.'), 'IP sentence makes no claim about other services');
  assert.ok(!/but not your IP/.test(t));
  assert.ok(t.includes('private research account'));
  assert.match(t, /risk is minimal/i);
  assert.match(t, /mildly tiring/);
  assert.ok(t.includes('TODO: researcher name / e-mail'));
  assert.strictEqual(TEXT.consent.agree, 'I agree, continue');
  assert.strictEqual(TEXT.consent.decline, 'I do not agree');
  assert.match(TEXT.consent.checkbox, /^I agree/);
});

test('instructions: 4 differences, right image, assistant may make mistakes, no rate given', () => {
  const pages = TEXT.tutorial.pages({ seconds: 40, nPairs: 4, practiceSeconds: 30 }).map(plain).join(' ');
  assert.ok(pages.includes('4 differences'));
  assert.ok(pages.includes('right image'));
  assert.ok(pages.includes('Done'));
  assert.ok(pages.includes('40 seconds'));
  assert.ok(pages.includes('It may make mistakes.'));
  assert.ok(/accept or reject/i.test(pages + plain(TEXT.blockIntro({ blockNumber: 1, nBlocks: 2, condition: 'ai_assisted', nPairs: 4, seconds: 40 }))));
  const assisted = pages + ' ' + plain(TEXT.blockIntro({ blockNumber: 2, nBlocks: 2, condition: 'ai_assisted', nPairs: 4, seconds: 40 }));
  assert.ok(!/\d+\s*%|per ?cent|one in|out of|often|usually|rarely|sometimes|always right|reliab/i.test(assisted),
    'how often the assistant is wrong is never stated');
  const intro = plain(TEXT.blockIntro({ blockNumber: 1, nBlocks: 2, condition: 'ai_assisted', nPairs: 4, seconds: 40 }));
  assert.ok(intro.includes('It may make mistakes.'));
  assert.ok(intro.includes('4 pairs') && intro.includes('40 seconds'));
});

test('quiz: 3 questions, each with exactly one correct option', () => {
  const qs = TEXT.quiz.questions;
  assert.strictEqual(qs.length, 3);
  for (const q of qs) {
    assert.ok(Number.isInteger(q.correct) && q.options[q.correct], q.name);
    assert.strictEqual(new Set(q.options.map((o) => o.value)).size, q.options.length);
  }
  assert.strictEqual(qs[0].options[qs[0].correct].label, '4');
  assert.match(qs[1].options[qs[1].correct].label, /right image/);
  assert.match(qs[2].options[qs[2].correct].label, /Accept or reject each one/);
  // The correct option must not stand out as the longest one.
  for (const q of qs) {
    const lens = q.options.map((o) => o.label.length);
    assert.ok(lens.filter((l, i) => i !== q.correct).some((l) => l >= lens[q.correct]),
      q.name + ': the correct option is the longest ' + JSON.stringify(lens));
  }
});

test('task screen labels', () => {
  const L = TEXT.task;
  assert.strictEqual(L.pair, 'Pair {k} of {n}');
  assert.strictEqual(L.diffs, '{d} differences in every pair');
  assert.strictEqual(L.reference, 'Reference image');
  assert.strictEqual(L.current, 'Current image: click each difference');
  assert.strictEqual(L.marks_left, 'Assistant marks still to check:');
  assert.strictEqual(L.done_note, 'Done unlocks when every mark is decided');
  assert.strictEqual(L.accept, '✓ Accept');
  assert.strictEqual(L.reject, '✗ Reject');
  assert.strictEqual(L.done, 'Done');
});

test('task load questionnaire: six items with the standard wording and anchors', () => {
  const t = TEXT.tlx;
  assert.strictEqual(t.instruction, 'Rate the block of image pairs you just completed.');
  const want = [
    ['md', 'Mental demand', 'How mentally demanding was the task?', 'Very low', 'Very high'],
    ['pd', 'Physical demand', 'How physically demanding was the task?', 'Very low', 'Very high'],
    ['td', 'Temporal demand', 'How hurried or rushed was the pace of the task?', 'Very low', 'Very high'],
    ['pf', 'Performance', 'How successful were you in accomplishing what you were asked to do?', 'Perfect', 'Failure'],
    ['ef', 'Effort', 'How hard did you have to work to accomplish your level of performance?', 'Very low', 'Very high'],
    ['fr', 'Frustration', 'How insecure, discouraged, irritated, stressed, and annoyed were you?', 'Very low', 'Very high']
  ];
  assert.deepStrictEqual(t.items.map((i) => [i.key, i.label, i.question, i.low, i.high]), want);
  assert.strictEqual(t.items[3].note, 'On this scale, Perfect is on the right.');
  assert.deepStrictEqual(t.items.map((i) => !!i.reversed), [false, false, false, true, false, false]);
  assert.ok(t.items.filter((i) => i.note).length === 1);
});

test('attention checks and trust items are worded as specified', () => {
  assert.strictEqual(TEXT.background.attn1, "To show you are reading carefully, choose 'Rarely' for this question");
  assert.deepStrictEqual(TEXT.background.attn1Options.map((o) => o.label), ['Never', 'Rarely', 'Sometimes', 'Often', 'Always']);
  assert.strictEqual(TEXT.attn2.statement, "Please select 'Strongly disagree' for this statement.");
  assert.strictEqual(TEXT.attn2.options[0].label, 'Strongly disagree');
  assert.strictEqual(TEXT.attn2.options[0].value, '1');
  assert.strictEqual(TEXT.attn2.options.length, 5);
  assert.strictEqual(TEXT.trust.attn3, 'For this item, please select 4.');
  assert.deepStrictEqual(TEXT.trust.items, [
    'The AI assistant is deceptive.',
    'The AI assistant behaves in an underhanded manner.',
    "I am suspicious of the AI assistant's intent, action, or outputs.",
    'I am wary of the AI assistant.',
    "The AI assistant's actions will have a harmful or injurious outcome.",
    'I am confident in the AI assistant.',
    'The AI assistant provides security.',
    'The AI assistant has integrity.',
    'The AI assistant is dependable.',
    'The AI assistant is reliable.',
    'I can trust the AI assistant.',
    'I am familiar with the AI assistant.'
  ]);
  assert.strictEqual(TEXT.trust.scaleNote, '1 = not at all, 7 = extremely');
});

test('background questions offer the specified options', () => {
  const b = TEXT.background;
  assert.deepStrictEqual(b.genderOptions.map((o) => o.label), ['Woman', 'Man', 'Non-binary', 'Prefer not to say']);
  assert.deepStrictEqual(b.yesNo.map((o) => o.value), ['yes', 'no']);
});

test('debrief: pre-programmed, on purpose, why, withdrawal with ID within 2 weeks, keep it private', () => {
  const t = plain(TEXT.debrief({ participantId: 'F01' }));
  assert.match(t, /programmed in advance/);
  assert.match(t, /on purpose/);
  assert.match(t, /Why did we not tell you before\?/);
  assert.match(t, /within 2 weeks/);
  assert.ok(t.includes('F01'));
  assert.match(t, /do not tell other people/);
  assert.ok(t.includes('TODO: researcher name / e-mail'));
  // The participant ID is escaped.
  assert.ok(!TEXT.debrief({ participantId: '<b>x</b>' }).includes('<b>x</b>'));
});

test('saving, fallback, device and link messages', () => {
  assert.strictEqual(TEXT.fallback.instruction, 'If saving failed, please send this file to the researcher.');
  assert.strictEqual(TEXT.fallback.download, 'Download my data');
  assert.strictEqual(TEXT.fallback.copy, 'Copy my data');
  assert.match(plain(TEXT.saving), /^Saving your responses/);
  assert.strictEqual(TEXT.device.title, 'Please use a laptop or desktop computer');
  assert.strictEqual(TEXT.invalidLink, 'This link is not valid. Please ask the researcher for a new link.');
});

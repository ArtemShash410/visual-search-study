'use strict';
// Repository hygiene: files that must stay private, neutral wording in the
// public repository, and no tracking or unexpected network use.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
}
let inGit = false;
try { inGit = git(['rev-parse', '--is-inside-work-tree']).trim() === 'true'; } catch (e) { inGit = false; }
const gitTest = inGit ? test : test.skip;

// Words that must not appear in public files. Kept reversed here so that
// this file itself stays clean; a few are matched as whole words only.
const rev = (s) => s.split('').reverse().join('');
const WORDS = ['detnalp', 'noitpeced', 'sehtopyh', 'daolkrow', 'gnorw yletarebiled', 'IA ekaf',
  'eludehcs rorre', 'tnatsissa gnorw'].map(rev);
const WHOLE_WORDS = ['mahs', 'erul'].map(rev);
const CASE_WORDS = ['1H', 'aH'].map(rev);
const BANNED = new RegExp(WORDS.join('|') + '|\\b(?:' + WHOLE_WORDS.join('|') + ')', 'i');
const BANNED_CASE = new RegExp('\\b(?:' + CASE_WORDS.join('|') + ')\\b');

/** Files that are (or would be) committed: tracked plus untracked, not ignored. */
function publicFiles() {
  if (inGit) {
    return git(['ls-files', '--cached', '--others', '--exclude-standard']).split('\n').filter(Boolean)
      .filter((f) => fs.existsSync(path.join(ROOT, f)));
  }
  return [];
}

function isText(buf) {
  return !buf.subarray(0, 4096).includes(0);
}

const APP_FILES = ['index.html', 'config.js', 'js/experiment.js', 'js/plugin-spot-diff.js', 'js/plugin-tlx.js',
  'js/stimuli.js', 'js/ai-schedule.js', 'js/text.js', 'css/style.css', 'css/task.css'];
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

gitTest('the private brief is ignored and not tracked', () => {
  assert.strictEqual(git(['ls-files', '--', 'CLAUDE.md']).trim(), '');
  git(['check-ignore', '-q', 'CLAUDE.md']);   // throws if not ignored
  git(['check-ignore', '-q', 'data/raw/x.csv']);
  const ignore = read('.gitignore').split(/\r?\n/);
  for (const line of ['CLAUDE.md', 'data/', '__pycache__/', '.DS_Store']) assert.ok(ignore.includes(line), line);
});

gitTest('public files use neutral wording', () => {
  const hits = [];
  for (const f of publicFiles()) {
    if (BANNED.test(f) || BANNED_CASE.test(f)) hits.push(f + ' (file name)');
    const buf = fs.readFileSync(path.join(ROOT, f));
    if (!isText(buf)) continue;
    const text = buf.toString('utf8');
    // The debrief (shown after the task) is the one place that may explain the design.
    const debrief = f === 'js/text.js' ? text.slice(text.indexOf('debrief: function'), text.indexOf('debriefButton')) : '';
    text.split('\n').forEach((line, i) => {
      if ((BANNED.test(line) || BANNED_CASE.test(line)) && !(debrief && debrief.includes(line))) {
        hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 100)}`);
      }
    });
  }
  assert.deepStrictEqual(hits, []);
});

gitTest('commit messages use neutral wording', () => {
  const hits = git(['log', '--format=%H %B']).split('\n').filter((l) => BANNED.test(l) || BANNED_CASE.test(l));
  assert.deepStrictEqual(hits, []);
});

test('no cookies, storage, analytics, beacons or own network requests in the task code', () => {
  const bad = /document\.cookie|localStorage|sessionStorage|indexedDB|sendBeacon|XMLHttpRequest|\bfetch\s*\(|WebSocket|EventSource|google-analytics|googletagmanager|gtag\(|plausible|matomo|hotjar|mixpanel|segment\.io|fbq\(|@import|@font-face|fonts\.googleapis|fonts\.gstatic/i;
  const hits = [];
  for (const f of APP_FILES) {
    read(f).split('\n').forEach((line, i) => { if (bad.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`); });
  }
  assert.deepStrictEqual(hits, []);
});

test('only the two CDNs and DataPipe are contacted', () => {
  const allowed = new Set(['unpkg.com', 'cdn.jsdelivr.net', 'pipe.jspsych.org', 'www.w3.org']);
  const hosts = new Set();
  for (const f of APP_FILES) {
    for (const m of read(f).matchAll(/\b(?:https?:)?\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) hosts.add(m[1].toLowerCase());
  }
  assert.deepStrictEqual([...hosts].filter((h) => !allowed.has(h)), []);
  // www.w3.org appears only as the SVG namespace.
  for (const f of APP_FILES) {
    for (const m of read(f).matchAll(/https?:\/\/www\.w3\.org\/[^'"]*/g)) assert.strictEqual(m[0], 'http://www.w3.org/2000/svg', f);
  }
});

test('participant data are never written to the console', () => {
  const hits = [];
  for (const f of APP_FILES) {
    read(f).split('\n').forEach((line, i) => { if (/console\.(log|info|debug|table)\s*\(/.test(line)) hits.push(`${f}:${i + 1}`); });
  }
  assert.deepStrictEqual(hits, []);
});

test('page shell: neutral title, not indexed, no build step', () => {
  const html = read('index.html');
  assert.match(html, /<title>Visual search task<\/title>/);
  assert.match(html, /<meta name="robots" content="noindex/);
  const pkg = JSON.parse(read('package.json'));
  assert.ok(!pkg.dependencies && !pkg.devDependencies, 'package.json has no dependencies');
  // Pinned CDN versions (no "latest" or ranges).
  for (const m of html.matchAll(/'((?:@[\w-]+\/)?[\w-]+)@([^/']+)\//g)) assert.match(m[2], /^\d+\.\d+\.\d+$/, m[1]);
});

test('the old 25-30 minute duration appears only in the pilot30 profile', () => {
  const hits = [];
  for (const f of APP_FILES) {
    read(f).split('\n').forEach((line, i) => {
      if (/25\s*(-|–|to)\s*30/.test(line) && !/pilot30:/.test(line)) hits.push(`${f}:${i + 1}`);
    });
  }
  assert.deepStrictEqual(hits, []);
});

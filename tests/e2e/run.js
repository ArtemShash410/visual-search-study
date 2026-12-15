#!/usr/bin/env node
'use strict';
/*
 * Runs the browser tests (Playwright + Chromium) with node's test runner.
 *
 *   node tests/e2e/run.js            task screen + full task + analysis of the browser files (~3 min)
 *   node tests/e2e/run.js --long     also the real-time session length check (~14 min more)
 *   node tests/e2e/run.js plugin     only tests/e2e/plugin.e2e.js (or: site)
 *
 * Environment:
 *   VSS_VENDOR_DIR  serve jsPsych from a local node_modules folder instead of the CDNs
 *   VSS_PYTHON      Python command (default python3; python on Windows)
 *   VSS_TEST_OUT    output folder (default data/test-output, gitignored)
 */
const path = require('path');
const { spawnSync } = require('child_process');

try {
  require.resolve('playwright');
} catch (e) {
  console.error('Playwright is not installed. Run: npm install --no-save playwright && npx playwright install chromium');
  process.exit(2);
}

const args = process.argv.slice(2);
const long = args.includes('--long');
const names = args.filter((a) => !a.startsWith('--'));
const files = (names.length ? names : ['plugin', 'site']).map((n) => path.join(__dirname, n + '.e2e.js'));

let status = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...files], { stdio: 'inherit' }).status;
if (long) {
  const s = spawnSync(process.execPath, [path.join(__dirname, 'session-length.js')], { stdio: 'inherit' }).status;
  status = status || s;
}
process.exit(status === null ? 1 : status);

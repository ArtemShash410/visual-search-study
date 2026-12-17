'use strict';
/*
 * Shared helpers for the browser tests (Playwright, Chromium).
 *
 *  - startServer(): serves the repository with `python3 -m http.server`
 *    on a free local port (stop() ends it).
 *  - newPage(): a page whose CDN requests are served from VSS_VENDOR_DIR
 *    when that variable is set (a node_modules folder with jspsych,
 *    @jspsych/* and @jspsych-contrib/plugin-pipe), and whose DataPipe
 *    requests are always answered by a local mock (never the real service).
 *  - parseCsv(), clickLogical(), and a scripted participant (play()).
 */
const fs = require('fs');
const path = require('path');
const net = require('net');
const zlib = require('zlib');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const VENDOR = process.env.VSS_VENDOR_DIR || '';
const PYTHON = process.env.VSS_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const OUT_DIR = process.env.VSS_TEST_OUT || path.join(ROOT, 'data', 'test-output');

let playwright;
try {
  playwright = require('playwright');
} catch (e) {
  throw new Error('The browser tests need Playwright: npm install --no-save playwright && npx playwright install chromium');
}

// ---------------------------------------------------------------------------
// Local server
// ---------------------------------------------------------------------------

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function waitForPort(port, ms) {
  const until = Date.now() + ms;
  return new Promise((resolve, reject) => {
    (function attempt() {
      const sock = net.connect(port, '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); resolve(); });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() > until) reject(new Error('server did not start on port ' + port));
        else setTimeout(attempt, 100);
      });
    })();
  });
}

async function startServer() {
  const port = await freePort();
  const proc = spawn(PYTHON, ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], {
    cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe']
  });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  try {
    await waitForPort(port, 10000);
  } catch (e) {
    proc.kill();
    throw new Error(e.message + '\n' + stderr);
  }
  return {
    port,
    base: `http://127.0.0.1:${port}/`,
    stop() {
      return new Promise((resolve) => {
        if (proc.exitCode !== null) return resolve();
        proc.once('exit', () => resolve());
        proc.kill();
      });
    }
  };
}

// ---------------------------------------------------------------------------
// Browser and page set-up
// ---------------------------------------------------------------------------

function launch() {
  return playwright.chromium.launch();
}

function vendorFile(urlPath) {
  // 'jspsych@8.5.0/dist/x.js' or '@jspsych/plugin-x@2.1.0/dist/x.js'
  const m = urlPath.match(/^((?:@[^/]+\/)?[^@/]+)@[^/]+\/(.*)$/);
  return m ? path.join(VENDOR, m[1], m[2]) : null;
}

/**
 * opts:
 *   viewport, context (extra context options),
 *   config: object merged into window.CONFIG after config.js runs,
 *   pipe: (n, body) => 'abort' | 'hang' | { status, body }  (DataPipe upload mock; default success),
 *   condition: (n, body) => 'abort' | 'hang' | { status, body }  (DataPipe condition
 *     assignment mock; default round-robin 0, 1, 2, 3, 0, ...). Condition requests
 *     are recorded in rec.condition, uploads in rec.pipe.
 *   blockUnpkg / blockCdn: simulate CDN failures; blockPipePlugin: only the
 *   upload plugin fails on both CDNs.
 */
async function newPage(browser, server, opts = {}) {
  const context = await browser.newContext(Object.assign({
    viewport: opts.viewport || { width: 1280, height: 800 },
    acceptDownloads: true
  }, opts.context || {}));
  const page = await context.newPage();
  const rec = { errors: [], pipe: [], condition: [], cdn: [], hosts: new Set(), downloads: [] };
  page.vss = rec;
  page.on('pageerror', (e) => rec.errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') rec.errors.push('console: ' + m.text()); });
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol === 'http:' || u.protocol === 'https:') rec.hosts.add(u.host);
  });

  const cdn = (prefix) => async (route) => {
    const url = route.request().url();
    if (opts.blockCdn || (opts.blockUnpkg && prefix.includes('unpkg'))) return route.abort();
    if (opts.blockPipePlugin && url.includes('plugin-pipe')) return route.abort();
    rec.cdn.push(url);
    if (!VENDOR) return route.continue();
    const file = vendorFile(url.slice(prefix.length).split('?')[0]);
    if (!file || !fs.existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({
      status: 200,
      contentType: file.endsWith('.css') ? 'text/css' : 'application/javascript',
      body: fs.readFileSync(file)
    });
  };
  await page.route('https://unpkg.com/**', cdn('https://unpkg.com/'));
  await page.route('https://cdn.jsdelivr.net/npm/**', cdn('https://cdn.jsdelivr.net/npm/'));

  if (opts.config) {
    const src = fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8') +
      '\n;Object.assign(window.CONFIG, ' + JSON.stringify(opts.config) + ');\n';
    await page.route(server.base + 'config.js', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: src }));
  }

  await page.route('https://pipe.jspsych.org/**', async (route) => {
    const req = route.request();
    let body = req.postDataBuffer() || Buffer.alloc(0);
    const gz = /gzip/i.test(req.headers()['content-encoding'] || '');
    if (gz) {
      try { body = zlib.gunzipSync(body); } catch (e) { /* keep raw */ }
    }
    let json = null;
    try { json = JSON.parse(body.toString('utf8')); } catch (e) { json = null; }
    let res;
    if (/\/api\/condition\/?$/.test(new URL(req.url()).pathname)) {
      rec.condition.push({ url: req.url(), method: req.method(), json, t: Date.now() });
      const handler = opts.condition ||
        ((n) => ({ status: 200, body: { message: 'Success', condition: (n - 1) % 4 } }));
      res = handler(rec.condition.length, json);
    } else {
      rec.pipe.push({ url: req.url(), method: req.method(), gzip: gz, json, t: Date.now() });
      const handler = opts.pipe || (() => ({ status: 201, body: { message: 'Success' } }));
      res = handler(rec.pipe.length, json);
    }
    if (res === 'abort') return route.abort();
    if (res === 'hang') return undefined;   // never answered (upload timeout)
    return route.fulfill({ status: res.status, contentType: 'application/json', body: JSON.stringify(res.body) });
  });
  return { context, page };
}

// ---------------------------------------------------------------------------
// CSV (jsPsych format: every cell quoted, CRLF)
// ---------------------------------------------------------------------------

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r') { /* skip */ }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift() || [];
  return { head, rows: rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] === undefined ? '' : r[i]]))) };
}

// ---------------------------------------------------------------------------
// Clicking in logical image coordinates
// ---------------------------------------------------------------------------

/** Clicks on a whole page pixel that maps back exactly to logical (x, y). */
async function clickLogical(page, x, y, sel = '#vs-img-current') {
  const b = await page.locator(sel).boundingBox();
  function pick(v, origin, size, n) {
    const exact = origin + v * size / n;
    for (const c of [Math.round(exact), Math.floor(exact), Math.ceil(exact), Math.round(exact) - 1, Math.round(exact) + 1]) {
      if (Math.round((c - origin) * n / size) === v) return c;
    }
    return exact;
  }
  await page.mouse.click(pick(x, b.x, b.width, 480), pick(y, b.y, b.height, 360));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Longest rendered line (in characters) of the running text on the screen:
 * paragraphs, list items, headings, form labels and legends.
 */
function longestLine(page) {
  return page.evaluate(() => {
    const sel = '#jspsych-content p, #jspsych-content li, #jspsych-content h1, #jspsych-content h2, ' +
      '#jspsych-content legend, #jspsych-content label.vs-q-label, #vs-shell p';
    let best = { n: 0, text: '' };
    const range = document.createRange();
    for (const el of document.querySelectorAll(sel)) {
      const lines = new Map();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        for (let i = 0; i < node.length; i++) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const r = range.getClientRects()[0];
          if (!r || r.width === 0) continue;
          const key = Math.round(r.top + r.height / 2);
          let k = [...lines.keys()].find((t) => Math.abs(t - key) < r.height / 2);
          if (k === undefined) { k = key; lines.set(k, ''); }
          lines.set(k, lines.get(k) + node.data[i]);
        }
      }
      for (const text of lines.values()) {
        const t = text.trim();
        if (t.length > best.n) best = { n: t.length, text: t };
      }
    }
    return best;
  });
}

function ensureDir(d) {
  fs.mkdirSync(d, { recursive: true });
  return d;
}

module.exports = {
  ROOT, VENDOR, PYTHON, OUT_DIR, playwright,
  startServer, launch, newPage, parseCsv, clickLogical, sleep, ensureDir, longestLine
};

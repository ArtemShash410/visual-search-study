/*
 * Visual search task: session flow.
 *
 * Reads the URL, checks the device, builds the jsPsych timeline and saves
 * the data at the end. Participant-facing text lives in js/text.js,
 * settings in config.js. index.html loads this file last and calls
 * VS.Experiment.start().
 */
(function () {
  'use strict';

  var VS = window.VS = window.VS || {};

  // Cell -> block order and the image set used with assistant marks.
  var CELLS = {
    1: { order: 'unassisted_first', ai_set: 'A' },
    2: { order: 'unassisted_first', ai_set: 'B' },
    3: { order: 'ai_first', ai_set: 'A' },
    4: { order: 'ai_first', ai_set: 'B' }
  };

  // Participant IDs: researcher codes such as F01, or 8-character codes
  // made of consonants and the digits 2-9 (at least two of each), so that
  // a code can never spell a name.
  var PID_ALPHABET = 'bcdfghjkmnpqrstvwxz23456789';
  var PID_PATTERNS = [
    /^[A-Za-z]{1,2}\d{2,3}$/,
    /^(?=(?:[^2-9]*[2-9]){2})(?=(?:[^b-z]*[bcdfghjkmnpqrstvwxz]){2})[bcdfghjkmnpqrstvwxz2-9]{8}$/
  ];
  var N_BLOCKS = 2;

  // Answers used when a questionnaire is skipped in debug mode.
  var DEBUG_ANSWERS = {
    background: {
      age: '30', gender: 'prefer_not', vision_ok: 'yes', imaging_experience: 'no',
      puzzle_experience: '3', ai_tool_use: '3', attn1: 'rarely'
    },
    attn2: { attn2: '1' },
    trust: (function () {
      var r = { attn3: '4' };
      for (var i = 1; i <= 12; i++) r['trust_' + i] = '4';
      return r;
    })()
  };

  var state = {
    jsPsych: null,
    params: null,
    cell: null,
    consentShownAt: null,
    counting: false,
    wasFullscreen: false,
    fullscreenExits: 0,
    focusLosses: 0,
    blockStartExits: 0,
    blockStartFocus: 0,
    quizAttempt: 0,
    lastQuizCorrect: false,
    saveStatus: null,
    saveAttempts: 0,
    filename: null,
    leaveWarning: false
  };

  // ------------------------------------------------------------------
  // Small helpers
  // ------------------------------------------------------------------

  function esc(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad(n, width) {
    var s = String(Math.abs(n));
    while (s.length < (width || 2)) s = '0' + s;
    return s;
  }

  /** Local time as ISO 8601 with the UTC offset, e.g. 2026-03-02T14:05:09+01:00. */
  function localIso(d) {
    var off = -d.getTimezoneOffset();
    var sign = off >= 0 ? '+' : '-';
    off = Math.abs(off);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) +
      sign + pad(Math.floor(off / 60)) + ':' + pad(off % 60);
  }

  /** UTC time stamp for file names, e.g. 20260302T130509Z. */
  function utcStamp(d) {
    return d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) + 'T' +
      pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) + 'Z';
  }

  /** Browser family + major version + OS family only, never the full string. */
  function userAgentShort(ua) {
    ua = ua || '';
    var browser = 'Other';
    var m;
    var rules = [
      [/Edg(?:e|A|iOS)?\/(\d+)/, 'Edge'],
      [/OPR\/(\d+)/, 'Opera'],
      [/SamsungBrowser\/(\d+)/, 'Samsung'],
      [/Firefox\/(\d+)/, 'Firefox'],
      [/FxiOS\/(\d+)/, 'Firefox'],
      [/CriOS\/(\d+)/, 'Chrome'],
      [/(?:Chrome|Chromium)\/(\d+)/, 'Chrome'],
      [/Version\/(\d+)[.\d]* (?:Mobile\/\S+ )?Safari\//, 'Safari']
    ];
    for (var i = 0; i < rules.length; i++) {
      m = ua.match(rules[i][0]);
      if (m) { browser = rules[i][1] + ' ' + m[1]; break; }
    }
    var os = 'Other';
    if (/Windows/.test(ua)) os = 'Windows';
    else if (/iPhone|iPad|iPod/.test(ua)) os = 'iOS';
    else if (/Mac OS X|Macintosh/.test(ua)) os = 'macOS';
    else if (/Android/.test(ua)) os = 'Android';
    else if (/CrOS/.test(ua)) os = 'ChromeOS';
    else if (/Linux/.test(ua)) os = 'Linux';
    return (browser + ' / ' + os).slice(0, 40);
  }

  /** 8 characters from PID_ALPHABET with at least two digits and two letters. */
  function randomPid() {
    var values = new Uint32Array(8);
    for (var tries = 0; tries < 1000; tries++) {
      if (window.crypto && window.crypto.getRandomValues) {
        window.crypto.getRandomValues(values);
      } else {
        for (var j = 0; j < values.length; j++) values[j] = Math.floor(Math.random() * 4294967296);
      }
      var out = '';
      for (var i = 0; i < 8; i++) out += PID_ALPHABET.charAt(values[i] % PID_ALPHABET.length);
      if (PID_PATTERNS[1].test(out)) return out;
    }
    return 'bc23df45';   // not reached in practice
  }

  /**
   * Validates the URL parameters cell, pid and debug.
   * Returns {ok:false} for any invalid value (the value is never shown).
   */
  function parseParams(search) {
    var sp = new URLSearchParams(search || '');
    function single(name) {
      var all = sp.getAll(name);
      if (all.length === 0) return { present: false };
      if (all.length > 1) return { present: true, bad: true };
      return { present: true, value: all[0] };
    }
    var cell = single('cell');
    var pid = single('pid');
    var debug = single('debug');
    if (cell.bad || pid.bad || debug.bad) return { ok: false };
    if (cell.present && !/^[1-4]$/.test(cell.value)) return { ok: false };
    if (pid.present && !PID_PATTERNS.some(function (re) { return re.test(pid.value); })) {
      return { ok: false };
    }
    if (debug.present && debug.value !== '1') return { ok: false };

    var out = { ok: true, debug: debug.present };
    if (cell.present) {
      out.cell = parseInt(cell.value, 10);
      out.cell_source = 'url';
    } else {
      out.cell = 1 + Math.floor(Math.random() * 4);
      out.cell_source = 'random';
    }
    if (pid.present) {
      out.participant_id = pid.value;
      out.pid_source = 'url';
    } else {
      out.participant_id = randomPid();
      out.pid_source = 'generated';
    }
    return out;
  }

  /**
   * Cell from a DataPipe condition number (0-3 -> cell 1-4). Anything else,
   * such as an error, a missing answer or a dashboard set to more than four
   * conditions, gives null so that the random cell is kept.
   */
  function cellFromCondition(res) {
    if (typeof res !== 'number' || Math.floor(res) !== res || res < 0 || res > 3) return null;
    return res + 1;
  }

  /**
   * Single participant link: when the link has no cell, asks DataPipe for
   * the next cell (round-robin over cells 1-4, see README). Keeps the random
   * cell from parseParams when this is off, in debug mode, or when DataPipe
   * does not answer with a usable cell within CELL_ASSIGN_TIMEOUT_MS.
   * Always resolves.
   */
  function assignCell(p) {
    var id = CONFIG.DATAPIPE_EXPERIMENT_ID;
    if (p.cell_source !== 'random' || p.debug || !CONFIG.ASSIGN_CELL_VIA_DATAPIPE ||
        !id || id === 'REPLACE_ME' ||
        typeof jsPsychPipe === 'undefined' || !jsPsychPipe.getCondition) {
      return Promise.resolve();
    }
    shellMessage('', TEXT.preparing);
    var request;
    try {
      request = Promise.resolve(jsPsychPipe.getCondition(id));
    } catch (e) {
      request = Promise.resolve(null);
    }
    request = request.catch(function () { return null; });
    var timeout = wait(CONFIG.CELL_ASSIGN_TIMEOUT_MS).then(function () { return null; });
    return Promise.race([request, timeout]).then(function (res) {
      var cell = cellFromCondition(res);
      if (cell !== null) {
        p.cell = cell;
        p.cell_source = 'datapipe';
      }
    });
  }

  /** Order, assistant set and the two blocks for a cell. */
  function cellInfo(cell) {
    var c = CELLS[cell];
    if (!c) throw new Error('Unknown cell ' + cell);
    var otherSet = c.ai_set === 'A' ? 'B' : 'A';
    var ai = { condition: 'ai_assisted', image_set: c.ai_set };
    var alone = { condition: 'unassisted', image_set: otherSet };
    var blocks = c.order === 'unassisted_first' ? [alone, ai] : [ai, alone];
    return {
      cell: cell,
      order: c.order,
      ai_set: c.ai_set,
      blocks: blocks.map(function (b, i) {
        return { block_number: i + 1, condition: b.condition, image_set: b.image_set };
      })
    };
  }

  function deviceOk() {
    if (window.innerWidth < CONFIG.MIN_WINDOW_WIDTH) return false;
    var fine = true;
    if (window.matchMedia) {
      fine = window.matchMedia('(any-pointer: fine)').matches;
    }
    var touch = (navigator.maxTouchPoints || 0) > 0;
    if (!fine && touch) return false;
    return true;
  }

  function toInt(v) {
    var n = parseInt(v, 10);
    return isFinite(n) ? n : undefined;
  }

  /** Trust: items 1-5 reversed (8 - x), mean of all 12, 2 decimals. */
  function trustMean(items) {
    var sum = 0;
    for (var i = 1; i <= 12; i++) {
      var v = items[i - 1];
      if (typeof v !== 'number' || !isFinite(v)) return undefined;
      sum += i <= 5 ? 8 - v : v;
    }
    return Math.round((sum * 100) / 12) / 100;
  }

  function isFullscreen() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement);
  }

  // ------------------------------------------------------------------
  // Screens shown before jsPsych starts (and fatal messages)
  // ------------------------------------------------------------------

  function shell() {
    var el = document.getElementById('vs-shell');
    if (!el) {
      el = document.createElement('div');
      el.id = 'vs-shell';
      document.body.appendChild(el);
    }
    var boot = document.getElementById('vs-boot');
    if (boot) boot.parentNode.removeChild(boot);
    el.hidden = false;
    el.innerHTML = '';
    return el;
  }

  function hideShell() {
    var el = document.getElementById('vs-shell');
    if (el) { el.innerHTML = ''; el.hidden = true; }
    var boot = document.getElementById('vs-boot');
    if (boot) boot.parentNode.removeChild(boot);
  }

  function shellMessage(title, body, cls) {
    var el = shell();
    var box = document.createElement('div');
    box.className = 'vs-shell-box ' + (cls || '');
    if (title) {
      var h = document.createElement('h1');
      h.textContent = title;
      box.appendChild(h);
    }
    if (body) {
      var p = document.createElement('p');
      p.textContent = body;
      box.appendChild(p);
    }
    el.appendChild(box);
    return box;
  }

  function showInvalidLink() {
    shellMessage('', TEXT.invalidLink, 'vs-shell-error');
  }

  /** Start failure; `detail` (settings problems only) is shown for the researcher. */
  function showStartError(err, detail) {
    if (window.console && console.error) console.error(err);
    var box = shellMessage('', TEXT.startError, 'vs-shell-error');
    if (detail) {
      var p = document.createElement('p');
      p.className = 'vs-shell-detail';
      p.textContent = TEXT.settingsProblem + ' ' + detail;
      box.appendChild(p);
    }
  }

  /**
   * Checks the settings that can make the timeline impossible to build
   * (block size versus mark schedule). Returns a message or null.
   */
  function settingsProblem() {
    if (CONFIG.CONFIG_ERROR) return CONFIG.CONFIG_ERROR;
    var n = CONFIG.N_PAIRS_PER_BLOCK;
    var msg = VS.Schedule.checkBlockSize(n, CONFIG);
    if (msg) return msg;
    try {
      VS.Schedule.getSchedule('A', n, CONFIG);
      VS.Schedule.getSchedule('B', n, CONFIG);
      VS.Schedule.practiceSchedule(CONFIG);
    } catch (e) {
      return 'config.js: ' + (e && e.message ? e.message : String(e));
    }
    return null;
  }

  function checkDevice(next) {
    if (deviceOk()) { next(); return; }
    var box = shellMessage(TEXT.device.title,
      TEXT.device.body.replace('{W}', String(CONFIG.MIN_WINDOW_WIDTH)), 'vs-shell-device');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'vs-check-again';
    btn.className = 'jspsych-btn vs-btn-primary';
    btn.textContent = TEXT.device.button;
    btn.addEventListener('click', function () { checkDevice(next); });
    box.appendChild(btn);
  }

  function showDebugBanner() {
    if (document.getElementById('vs-debug-banner')) return;
    var b = document.createElement('div');
    b.id = 'vs-debug-banner';
    b.setAttribute('role', 'status');
    b.textContent = TEXT.debugGate.banner;
    document.body.insertBefore(b, document.body.firstChild);
    document.body.classList.add('vs-debug');
  }

  function debugGate(next) {
    showDebugBanner();
    var box = shellMessage(TEXT.debugGate.title, TEXT.debugGate.body, 'vs-shell-debug');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'vs-enter-debug';
    btn.className = 'jspsych-btn vs-btn-danger';
    btn.textContent = TEXT.debugGate.button;
    btn.addEventListener('click', function () {
      CONFIG.DEBUG = true;
      next();
    });
    box.appendChild(btn);
  }

  // ------------------------------------------------------------------
  // Data quality counters and leave warning
  // ------------------------------------------------------------------

  function onFullscreenChange() {
    var fs = isFullscreen();
    if (state.counting && !fs && state.wasFullscreen) state.fullscreenExits += 1;
    state.wasFullscreen = fs;
  }

  function onBlur() {
    if (state.counting) state.focusLosses += 1;
  }

  function startCounters() {
    if (state.countersStarted) return;
    state.countersStarted = true;
    state.counting = true;
    state.wasFullscreen = isFullscreen();
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    window.addEventListener('blur', onBlur);
  }

  function onBeforeUnload(e) {
    e.preventDefault();
    e.returnValue = TEXT.leaveWarning;
    return TEXT.leaveWarning;
  }

  function setLeaveWarning(on) {
    // Not used in debug mode, so test runs can reload freely.
    if (on && CONFIG.DEBUG) return;
    if (on && !state.leaveWarning) window.addEventListener('beforeunload', onBeforeUnload);
    if (!on && state.leaveWarning) window.removeEventListener('beforeunload', onBeforeUnload);
    state.leaveWarning = !!on;
  }

  function exitFullscreen() {
    try {
      if (document.exitFullscreen && document.fullscreenElement) {
        var p = document.exitFullscreen();
        if (p && p.catch) p.catch(function () {});
      } else if (document.webkitExitFullscreen && document.webkitFullscreenElement) {
        document.webkitExitFullscreen();
      }
    } catch (e) { /* best effort */ }
  }

  // ------------------------------------------------------------------
  // Download / copy of the final CSV
  // ------------------------------------------------------------------

  function finalCsv() {
    if (typeof window.VS_FINAL_CSV !== 'string') {
      window.VS_FINAL_CSV = state.jsPsych.data.get().csv();
    }
    return window.VS_FINAL_CSV;
  }

  function dataFilename() {
    if (!state.filename) {
      state.filename = state.params.participant_id + '_' + utcStamp(new Date()) + '.csv';
    }
    return state.filename;
  }

  function downloadCsv() {
    var blob = new Blob([finalCsv()], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = dataFilename();
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(url);
      if (a.parentNode) a.parentNode.removeChild(a);
    }, 2000);
    setLeaveWarning(false);
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  function copyCsv(statusEl) {
    var text = finalCsv();
    function ok() {
      statusEl.textContent = TEXT.fallback.copied;
      setLeaveWarning(false);
    }
    function fallback() {
      if (legacyCopy(text)) ok();
      else statusEl.textContent = TEXT.fallback.copyFailed;
    }
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(ok, fallback);
    } else {
      fallback();
    }
  }

  function dataButtonsHtml() {
    return '<div class="vs-data-buttons">' +
      '<button type="button" id="vs-download" class="jspsych-btn vs-btn-primary">' +
      esc(TEXT.fallback.download) + '</button>' +
      '<button type="button" id="vs-copy" class="jspsych-btn vs-btn-secondary">' +
      esc(TEXT.fallback.copy) + '</button>' +
      '<span id="vs-copy-status" class="vs-copy-status" aria-live="polite"></span>' +
      '</div>';
  }

  function wireDataButtons() {
    var dl = document.getElementById('vs-download');
    var cp = document.getElementById('vs-copy');
    var st = document.getElementById('vs-copy-status');
    if (dl) dl.addEventListener('click', downloadCsv);
    if (cp) cp.addEventListener('click', function () { copyCsv(st); });
  }

  // ------------------------------------------------------------------
  // Saving
  // ------------------------------------------------------------------

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function uploadOnce(id, filename, csv) {
    state.saveAttempts += 1;
    var request;
    try {
      request = Promise.resolve(jsPsychPipe.saveData(id, filename, csv, true));
    } catch (e) {
      request = Promise.resolve(e);
    }
    request = request.catch(function (e) { return e instanceof Error ? e : new Error(String(e)); });
    var timeout = wait(CONFIG.SAVE_TIMEOUT_MS).then(function () { return new Error('timeout'); });
    return Promise.race([request, timeout]);
  }

  /**
   * Classifies a DataPipe answer (POST /api/data/, server source
   * github.com/jspsych/datapipe, functions/src/api-messages.ts):
   *   201 {message: "Success", metadataMessage}          -> "saved"
   *   202 {error: null, message: "Data received. ..."}   -> "queued" (DataPipe
   *       keeps the file and retries the upload itself)
   *   400 {error: "FILE_EXISTS"} ("OSF_FILE_EXISTS" before 2026-09) -> "exists"
   * Anything else (other error codes, unknown bodies, network errors,
   * time-outs) -> "failed". Success needs a positive match.
   */
  function uploadResult(res) {
    if (!res || typeof res !== 'object' || res instanceof Error) return 'failed';
    if (res.error === 'FILE_EXISTS' || res.error === 'OSF_FILE_EXISTS') return 'exists';
    if (res.error) return 'failed';
    if (res.message === 'Success') return 'saved';
    if (res.error === null && /^Data received\b/.test(String(res.message || ''))) return 'queued';
    return 'failed';
  }

  /** Captures the CSV once and uploads it. Resolves with the final status. */
  function saveData(displayEl) {
    var csv = state.jsPsych.data.get().csv();
    window.VS_FINAL_CSV = csv;
    var filename = dataFilename();
    if (CONFIG.DEBUG) return Promise.resolve('debug');
    var id = CONFIG.DATAPIPE_EXPERIMENT_ID;
    if (!id || id === 'REPLACE_ME') return Promise.resolve('not_configured');
    // The upload plugin is loaded last and may be missing (index.html).
    if (typeof jsPsychPipe === 'undefined' || !jsPsychPipe.saveData) return Promise.resolve('not_loaded');

    displayEl.innerHTML = TEXT.saving;
    return uploadOnce(id, filename, csv).then(function (res) {
      var first = uploadResult(res);
      if (first === 'saved' || first === 'queued') return first;
      return wait(CONFIG.SAVE_RETRY_DELAY_MS).then(function () {
        return uploadOnce(id, filename, csv);
      }).then(function (res2) {
        var second = uploadResult(res2);
        if (second === 'saved' || second === 'queued') return second;
        // The first attempt reached DataPipe although its answer was lost.
        if (second === 'exists' && first !== 'exists') return 'ok_retry_exists';
        return 'failed';
      });
    });
  }

  function saveOk() {
    return state.saveStatus === 'saved' || state.saveStatus === 'queued' ||
      state.saveStatus === 'ok_retry_exists';
  }

  function saveFailed() {
    return state.saveStatus === 'failed' || state.saveStatus === 'not_configured' ||
      state.saveStatus === 'not_loaded';
  }

  // ------------------------------------------------------------------
  // Debug mode: skip button
  // ------------------------------------------------------------------

  function isCustomPluginTrial(trial) {
    return (typeof jsPsychSpotDiff !== 'undefined' && trial.type === jsPsychSpotDiff) ||
      (typeof jsPsychTlx !== 'undefined' && trial.type === jsPsychTlx);
  }

  function debugSkip() {
    var jsPsych = state.jsPsych;
    if (!jsPsych) return;
    var trial = jsPsych.getCurrentTrial();
    if (!trial) return;
    if (isCustomPluginTrial(trial)) {
      document.dispatchEvent(new CustomEvent('vs-skip'));
      return;
    }
    // Function trials finish by themselves; the end screen stays.
    if (typeof jsPsychCallFunction !== 'undefined' && trial.type === jsPsychCallFunction) return;
    if (trial.data && trial.data.task === 'end') return;
    jsPsych.pluginAPI.cancelAllKeyboardResponses();
    jsPsych.finishTrial({ skipped: 1 });
  }

  function showSkipButton() {
    if (document.getElementById('vs-debug-skip')) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.id = 'vs-debug-skip';
    b.textContent = TEXT.debugGate.skip;
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      debugSkip();
    });
    document.body.appendChild(b);
  }

  // ------------------------------------------------------------------
  // Form markup (survey-html-form)
  // ------------------------------------------------------------------

  function radioOptions(name, options, cls) {
    return '<div class="vs-options ' + (cls || '') + '">' + options.map(function (o) {
      return '<label class="vs-option"><input type="radio" name="' + name + '" value="' +
        esc(o.value) + '" required><span>' + esc(o.label) + '</span></label>';
    }).join('') + '</div>';
  }

  function scale5(name, anchors) {
    var html = '<div class="vs-scale5"><span class="vs-anchor">1 = ' + esc(anchors[0]) +
      '</span><span class="vs-scale5-options">';
    for (var v = 1; v <= 5; v++) {
      html += '<label class="vs-option vs-option-num"><input type="radio" name="' + name +
        '" value="' + v + '" required><span>' + v + '</span></label>';
    }
    return html + '</span><span class="vs-anchor">5 = ' + esc(anchors[1]) + '</span></div>';
  }

  function question(legend, body, id) {
    return '<fieldset class="vs-question"' + (id ? ' id="' + id + '"' : '') + '>' +
      '<legend>' + esc(legend) + '</legend>' + body + '</fieldset>';
  }

  function backgroundHtml() {
    var t = TEXT.background;
    var html = '';
    html += '<div class="vs-question vs-question-inline"><label for="vs-age" class="vs-q-label">' +
      esc(t.age) + '</label><input type="number" id="vs-age" name="age" min="18" max="99" ' +
      'step="1" inputmode="numeric" required class="vs-input-age"></div>';
    html += question(t.gender, radioOptions('gender', t.genderOptions, 'vs-inline'));
    html += question(t.vision, radioOptions('vision_ok', t.yesNo, 'vs-inline'));
    html += question(t.imaging, radioOptions('imaging_experience', t.yesNo, 'vs-inline'));
    html += question(t.puzzles, scale5('puzzle_experience', t.puzzlesAnchors));
    html += question(t.aiTools, scale5('ai_tool_use', t.aiToolsAnchors));
    html += '<div class="vs-question"><label for="vs-attn1" class="vs-q-label">' + esc(t.attn1) +
      '</label><select id="vs-attn1" name="attn1" required><option value="">' +
      esc(t.attn1Placeholder) + '</option>' + t.attn1Options.map(function (o) {
        return '<option value="' + esc(o.value) + '">' + esc(o.label) + '</option>';
      }).join('') + '</select></div>';
    return '<div class="vs-form">' + html + '</div>';
  }

  function quizHtml() {
    return '<div class="vs-form">' + TEXT.quiz.questions.map(function (q) {
      return question(q.text, radioOptions(q.name, q.options, 'vs-stacked'));
    }).join('') + '</div>';
  }

  function attn2Html() {
    var t = TEXT.attn2;
    return '<div class="vs-form">' +
      question(t.statement, radioOptions('attn2', t.options, 'vs-agree')) + '</div>';
  }

  function trustHtml() {
    var t = TEXT.trust;
    var rows = [];
    t.items.forEach(function (text, i) {
      rows.push({ name: 'trust_' + (i + 1), text: text });
      if (i === 6) rows.push({ name: 'attn3', text: t.attn3 });
    });
    var head = '<tr><th scope="col" class="vs-likert-stmt"><span class="vs-sr">Statement</span></th>';
    for (var v = 1; v <= 7; v++) {
      var anchor = v === 1 ? t.low : (v === 7 ? t.high : '');
      head += '<th scope="col" class="vs-likert-col">' + v +
        (anchor ? '<span class="vs-likert-anchor">' + esc(anchor) + '</span>' : '') + '</th>';
    }
    head += '</tr>';
    var body = rows.map(function (r) {
      var labelId = 'vs-' + r.name + '-label';
      var cells = '';
      for (var v2 = 1; v2 <= 7; v2++) {
        cells += '<td><label class="vs-likert-cell"><input type="radio" name="' + r.name +
          '" value="' + v2 + '" required aria-label="' + v2 + ' of 7"></label></td>';
      }
      return '<tr role="radiogroup" aria-labelledby="' + labelId + '"><th scope="row" id="' +
        labelId + '" class="vs-likert-stmt">' + esc(r.text) + '</th>' + cells + '</tr>';
    }).join('');
    return '<table class="vs-likert"><thead>' + head + '</thead><tbody>' + body +
      '</tbody></table>';
  }

  function formPreamble(title, intro) {
    return '<div class="vs-form-head"><h1>' + esc(title) + '</h1>' +
      (intro ? '<p>' + esc(intro) + '</p>' : '') + '</div>';
  }

  // ------------------------------------------------------------------
  // Timeline
  // ------------------------------------------------------------------

  function tag(task, extra) {
    var d = { task: task, block_number: 0 };
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) d[k] = extra[k];
    return d;
  }

  /** Remove null/undefined values (they would appear as "null" or empty columns) and long HTML. */
  function cleanTrialData(data) {
    if (!data) return;
    Object.keys(data).forEach(function (k) {
      if (data[k] === null || typeof data[k] === 'undefined') delete data[k];
    });
    if (data.trial_type === 'html-button-response') delete data.stimulus;
  }

  function primaryButtons(classes) {
    return function (choice, i) {
      var cls = classes && classes[i] ? classes[i] : 'vs-btn-primary';
      return '<button class="jspsych-btn ' + cls + '">' + choice + '</button>';
    };
  }

  function findSchedulePair(schedule, pair, index) {
    var list = (schedule && schedule.per_pair) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].pair_id === pair.pair_id) return list[i];
    }
    return list[index] || { marks: [], missed: [] };
  }

  function pairTrial(o) {
    return {
      type: jsPsychSpotDiff,
      pair: o.pair,
      marks: o.marks || [],
      missed: o.missed || [],
      condition: o.condition,
      pair_number: o.pairNumber,
      n_pairs: o.nPairs,
      time_limit_s: o.timeLimit,
      tolerance_px: CONFIG.HIT_TOLERANCE_PX,
      mark_radius: CONFIG.MARK_RADIUS,
      feedback: !!o.feedback,
      debug: !!CONFIG.DEBUG,
      labels: TEXT.task,
      post_trial_gap: o.gap || 0,
      data: o.data
    };
  }

  function buildTimeline(jsPsych, info) {
    var p = state.params;
    var N = CONFIG.N_PAIRS_PER_BLOCK;
    var pairLimit = CONFIG.PAIR_TIME_LIMIT_S;
    var practiceLimit = CONFIG.PRACTICE_TIME_LIMIT_S;
    var timeline = [];

    // 1. Information letter and consent
    timeline.push({
      type: jsPsychHtmlButtonResponse,
      stimulus: '<div class="vs-text vs-consent">' + TEXT.consent.html() +
        '<label class="vs-check" for="consent-agree"><input type="checkbox" id="consent-agree">' +
        '<span>' + esc(TEXT.consent.checkbox) + '</span></label></div>',
      choices: [TEXT.consent.agree, TEXT.consent.decline],
      button_html: function (choice, i) {
        var id = i === 0 ? 'consent-continue' : 'consent-decline';
        var cls = i === 0 ? 'vs-btn-primary' : 'vs-btn-secondary';
        return '<button class="jspsych-btn ' + cls + '" id="' + id + '">' + choice + '</button>';
      },
      button_layout: 'flex',
      data: tag('consent'),
      on_start: function () {
        state.consentShownAt = Date.now();
        jsPsych.data.addProperties({ start_time_local: localIso(new Date()) });
        startCounters();
      },
      on_load: function () {
        var box = document.getElementById('consent-agree');
        var btn = document.getElementById('consent-continue');
        btn.disabled = true;
        box.addEventListener('change', function () { btn.disabled = !box.checked; });
      },
      on_finish: function (data) {
        var agreed = data.response === 0 || (CONFIG.DEBUG && data.skipped === 1);
        data.consent = agreed ? 1 : 0;
        if (!agreed) {
          state.counting = false;
          setLeaveWarning(false);
          jsPsych.abortExperiment(TEXT.consent.declined);
        } else {
          setLeaveWarning(true);
        }
      }
    });

    // Full screen (best effort)
    timeline.push({
      type: jsPsychFullscreen,
      fullscreen_mode: true,
      message: TEXT.fullscreen.html,
      button_label: TEXT.fullscreen.button,
      delay_after: 200,
      data: tag('fullscreen')
    });

    // 2. Background questions + attention check 1
    timeline.push({
      type: jsPsychSurveyHtmlForm,
      preamble: formPreamble(TEXT.background.title, TEXT.background.intro),
      html: backgroundHtml(),
      button_label: TEXT.background.button,
      data: tag('background'),
      on_finish: function (data) {
        var r = data.response;
        if (!r) { r = DEBUG_ANSWERS.background; data.skipped = 1; }
        data.age = toInt(r.age);
        data.gender = r.gender;
        data.vision_ok = r.vision_ok === 'yes' ? 1 : 0;
        data.imaging_experience = r.imaging_experience === 'yes' ? 1 : 0;
        data.puzzle_experience = toInt(r.puzzle_experience);
        data.ai_tool_use = toInt(r.ai_tool_use);
        data.attn1_response = r.attn1;
        data.attn1_passed = r.attn1 === 'rarely' ? 1 : 0;
        var flags = [];
        if (data.imaging_experience === 1) flags.push('imaging_experience');
        if (data.vision_ok === 0) flags.push('vision_not_ok');
        if (flags.length) data.excluded_reason = flags.join(';');
      }
    });

    // 3. Tutorial + quiz, repeated until all answers are right
    var tutorial = {
      type: jsPsychInstructions,
      pages: function () {
        var pages = TEXT.tutorial.pages({
          seconds: pairLimit, nPairs: N, practiceSeconds: practiceLimit
        }).slice();
        if (state.quizAttempt > 0) pages[0] = TEXT.tutorial.retryNotice + pages[0];
        return pages;
      },
      show_clickable_nav: true,
      show_page_number: true,
      allow_backward: true,
      button_label_previous: TEXT.tutorial.back,
      button_label_next: TEXT.tutorial.next,
      page_label: TEXT.tutorial.pageLabel,
      data: tag('tutorial'),
      on_finish: function (data) { data.tutorial_attempt = state.quizAttempt + 1; }
    };
    var quiz = {
      type: jsPsychSurveyHtmlForm,
      preamble: formPreamble(TEXT.quiz.title, TEXT.quiz.intro),
      html: quizHtml(),
      button_label: TEXT.quiz.button,
      data: tag('quiz'),
      on_finish: function (data) {
        var qs = TEXT.quiz.questions;
        var r = data.response;
        if (!r) {
          r = {};
          qs.forEach(function (q) { r[q.name] = q.options[q.correct].value; });
          data.skipped = 1;
        }
        state.quizAttempt += 1;
        var answers = {};
        var correct = true;
        qs.forEach(function (q) {
          answers[q.name] = r[q.name];
          if (r[q.name] !== q.options[q.correct].value) correct = false;
        });
        data.quiz_attempt = state.quizAttempt;
        data.quiz_correct = correct ? 1 : 0;
        data.quiz_answers = answers;
        state.lastQuizCorrect = correct;
      }
    };
    timeline.push({
      timeline: [tutorial, quiz],
      loop_function: function () { return !state.lastQuizCorrect; }
    });

    // 4. Practice: one pair alone, one with assistant marks, both with feedback
    var practicePairs = VS.Stimuli.getPairs('practice', CONFIG.N_PRACTICE_PAIRS);
    var practiceSchedule = VS.Schedule.practiceSchedule();
    var practiceAssisted = findSchedulePair(practiceSchedule, practicePairs[1], 0);
    timeline.push({
      type: jsPsychHtmlButtonResponse,
      stimulus: TEXT.practiceIntro({ seconds: practiceLimit }),
      choices: [TEXT.practiceButton],
      button_html: primaryButtons(),
      data: tag('practice_intro')
    });
    timeline.push(pairTrial({
      pair: practicePairs[0], marks: [], missed: [], condition: 'unassisted',
      pairNumber: 1, nPairs: practicePairs.length, timeLimit: practiceLimit, feedback: true,
      data: tag('practice_pair', { condition: 'unassisted', image_set: 'practice' })
    }));
    timeline.push(pairTrial({
      pair: practicePairs[1], marks: practiceAssisted.marks, missed: practiceAssisted.missed,
      condition: 'ai_assisted', pairNumber: 2, nPairs: practicePairs.length,
      timeLimit: practiceLimit, feedback: true,
      data: tag('practice_pair', { condition: 'ai_assisted', image_set: 'practice' })
    }));

    // 5-9. Two blocks, each followed by the task load questionnaire
    info.blocks.forEach(function (b) {
      var pairs = VS.Stimuli.getPairs(b.image_set, N);
      if (!pairs || pairs.length !== N) {
        throw new Error('Expected ' + N + ' pairs for set ' + b.image_set);
      }
      var schedule = b.condition === 'ai_assisted'
        ? VS.Schedule.getSchedule(b.image_set, N, CONFIG) : null;
      var blockTags = { block_number: b.block_number, condition: b.condition };
      var setTags = { block_number: b.block_number, condition: b.condition, image_set: b.image_set };

      timeline.push({
        type: jsPsychHtmlButtonResponse,
        stimulus: TEXT.blockIntro({
          blockNumber: b.block_number, nBlocks: N_BLOCKS, condition: b.condition,
          nPairs: N, seconds: pairLimit
        }),
        choices: [TEXT.blockButton],
        button_html: primaryButtons(),
        data: tag('block_intro', setTags),
        on_start: function () {
          state.blockStartExits = state.fullscreenExits;
          state.blockStartFocus = state.focusLosses;
        }
      });

      pairs.forEach(function (pair, i) {
        var s = schedule ? findSchedulePair(schedule, pair, i) : null;
        timeline.push(pairTrial({
          pair: pair,
          marks: s ? s.marks : [],
          missed: s ? s.missed : [],
          condition: b.condition,
          pairNumber: i + 1,
          nPairs: N,
          timeLimit: pairLimit,
          feedback: false,
          gap: CONFIG.INTER_PAIR_MS,
          data: tag('pair', setTags)
        }));
      });

      timeline.push({
        type: jsPsychCallFunction,
        func: function () { return undefined; },
        data: tag('block_summary', setTags),
        on_finish: function (data) {
          data.screen_w = window.screen ? window.screen.width : undefined;
          data.screen_h = window.screen ? window.screen.height : undefined;
          data.viewport_w = window.innerWidth;
          data.viewport_h = window.innerHeight;
          data.fullscreen_exits = state.fullscreenExits - state.blockStartExits;
          data.focus_losses = state.focusLosses - state.blockStartFocus;
          data.fullscreen_exits_total = state.fullscreenExits;
          data.focus_losses_total = state.focusLosses;
        }
      });

      timeline.push({
        type: jsPsychTlx,
        preamble: esc(TEXT.tlx.preamble({ blockNumber: b.block_number, nBlocks: N_BLOCKS })),
        instruction: TEXT.tlx.instruction,
        items: TEXT.tlx.items,
        button_label: TEXT.tlx.button,
        debug: !!CONFIG.DEBUG,
        data: tag('tlx', setTags)
      });

      if (b.block_number === 1) {
        timeline.push({
          type: jsPsychSurveyHtmlForm,
          preamble: formPreamble(TEXT.attn2.title, ''),
          html: attn2Html(),
          button_label: TEXT.attn2.button,
          data: tag('attn2', blockTags),
          on_finish: function (data) {
            var r = data.response;
            if (!r) { r = DEBUG_ANSWERS.attn2; data.skipped = 1; }
            data.attn2_response = toInt(r.attn2);
            data.attn2_passed = data.attn2_response === 1 ? 1 : 0;
          }
        });

        var breakMs = Math.max(0, Math.round(CONFIG.BREAK_SECONDS * 1000));
        timeline.push({
          type: jsPsychHtmlButtonResponse,
          stimulus: TEXT.breakScreen.html({ seconds: CONFIG.BREAK_SECONDS }),
          choices: [TEXT.breakScreen.button],
          button_html: primaryButtons(),
          enable_button_after: breakMs,
          data: tag('break', blockTags),
          on_load: function () {
            var endAt = performance.now() + breakMs;
            var label = document.getElementById('vs-break-countdown');
            function tick() {
              if (!label) return;
              var left = Math.ceil((endAt - performance.now()) / 1000);
              if (left <= 0) {
                label.textContent = TEXT.breakScreen.done;
                return;
              }
              label.textContent = TEXT.breakScreen.counting.replace('{n}', String(left));
              jsPsych.pluginAPI.setTimeout(tick, 250);
            }
            tick();
          }
        });
      }
    });

    // 10. Trust questionnaire + attention check 3
    timeline.push({
      type: jsPsychSurveyHtmlForm,
      preamble: formPreamble(TEXT.trust.title, TEXT.trust.intro) +
        '<p class="vs-scale-note">' + esc(TEXT.trust.scaleNote) + '</p>',
      html: trustHtml(),
      button_label: TEXT.trust.button,
      css_classes: ['vs-wide'],
      data: tag('trust'),
      on_finish: function (data) {
        var r = data.response;
        if (!r) { r = DEBUG_ANSWERS.trust; data.skipped = 1; }
        var items = [];
        for (var i = 1; i <= 12; i++) {
          var v = toInt(r['trust_' + i]);
          data['trust_' + i] = v;
          items.push(v);
        }
        data.attn3_response = toInt(r.attn3);
        data.attn3_passed = data.attn3_response === 4 ? 1 : 0;
        data.trust_mean = trustMean(items);
      }
    });

    // End of the session (included in the saved file)
    timeline.push({
      type: jsPsychCallFunction,
      func: function () { return undefined; },
      data: tag('session_end'),
      on_finish: function (data) {
        var now = new Date();
        state.counting = false;
        data.session_end_local = localIso(now);
        data.session_minutes = state.consentShownAt
          ? Math.round((now.getTime() - state.consentShownAt) / 600) / 100 : undefined;
        data.n_pair_trials = jsPsych.data.get().filter({ task: 'pair' }).count();
        data.complete = 1;
        data.fullscreen_exits_total = state.fullscreenExits;
        data.focus_losses_total = state.focusLosses;
      }
    });

    // 11. Save (DataPipe); the CSV is captured once, before this trial is stored
    timeline.push({
      type: jsPsychCallFunction,
      async: true,
      func: function (done) {
        var el = jsPsych.getDisplayElement();
        saveData(el).then(function (status) {
          state.saveStatus = status;
          done(status);
        }, function () {
          state.saveStatus = 'failed';
          done('failed');
        });
      },
      data: tag('save'),
      on_finish: function (data) {
        data.save_status = state.saveStatus;
        data.save_attempts = state.saveAttempts;
        delete data.value;
        if (!saveFailed()) setLeaveWarning(false);
      }
    });

    // Fallback after a failed save
    timeline.push({
      timeline: [{
        type: jsPsychHtmlButtonResponse,
        stimulus: function () {
          var f = TEXT.fallback;
          return '<div class="vs-text vs-fallback"><h1>' + esc(f.title) + '</h1>' +
            '<p>' + esc(f.body) + '</p><p><strong>' + esc(f.instruction) + '</strong></p>' +
            dataButtonsHtml() + '</div>';
        },
        choices: [TEXT.fallback.button],
        button_html: primaryButtons(['vs-btn-secondary']),
        data: tag('save_fallback'),
        on_load: wireDataButtons
      }],
      conditional_function: saveFailed
    });

    // 12. Debrief
    timeline.push({
      type: jsPsychHtmlButtonResponse,
      stimulus: TEXT.debrief({ participantId: p.participant_id }),
      choices: [TEXT.debriefButton],
      button_html: primaryButtons(),
      data: tag('debrief')
    });

    // 13. End screen (stays until the tab is closed)
    timeline.push({
      type: jsPsychHtmlButtonResponse,
      stimulus: function () {
        var e = TEXT.end;
        var status;
        if (saveOk()) {
          status = '<p>' + esc(e.saved) + '</p><p>' + esc(e.optional) + '</p>';
        } else if (state.saveStatus === 'debug') {
          status = '<p>' + esc(e.debug) + '</p>';
        } else {
          status = '<p><strong>' + esc(e.failed) + '</strong></p><p>' +
            esc(TEXT.fallback.instruction) + '</p>';
        }
        return '<div class="vs-text vs-end"><h1>' + esc(e.title) + '</h1>' + status +
          dataButtonsHtml() + '<p>' + esc(e.close) + '</p></div>';
      },
      choices: [],
      button_layout: 'flex',
      data: tag('end'),
      on_load: function () {
        wireDataButtons();
        exitFullscreen();
      }
    });

    return timeline;
  }

  // ------------------------------------------------------------------
  // Start
  // ------------------------------------------------------------------

  function run() {
    hideShell();
    var p = state.params;
    if (CONFIG.DEBUG) {
      CONFIG.PAIR_TIME_LIMIT_S = CONFIG.DEBUG_PAIR_TIME_LIMIT_S;
      CONFIG.PRACTICE_TIME_LIMIT_S = CONFIG.DEBUG_PAIR_TIME_LIMIT_S;
      showDebugBanner();
      showSkipButton();
    }
    var info = cellInfo(p.cell);
    state.cell = info;

    var jsPsych = initJsPsych({
      display_element: 'vs-jspsych',
      on_trial_finish: cleanTrialData
    });
    state.jsPsych = jsPsych;
    VS.jsPsych = jsPsych;

    jsPsych.data.addProperties({
      participant_id: p.participant_id,
      pid_source: p.pid_source,
      cell: p.cell,
      cell_source: p.cell_source,
      order: info.order,
      ai_set: info.ai_set,
      debug: CONFIG.DEBUG ? 1 : 0,
      experiment_version: CONFIG.EXPERIMENT_VERSION,
      profile: CONFIG.ACTIVE_PROFILE,
      start_time_local: localIso(new Date()),
      user_agent_short: userAgentShort(navigator.userAgent)
    });

    var timeline;
    try {
      timeline = buildTimeline(jsPsych, info);
    } catch (err) {
      showStartError(err);
      return;
    }
    jsPsych.run(timeline);
  }

  function start() {
    // Requests for full screen that the browser refuses are not errors here.
    window.addEventListener('unhandledrejection', function (e) {
      var r = e.reason;
      var msg = r && (r.message || String(r));
      if (msg && /full.?screen|permissions check/i.test(msg)) e.preventDefault();
    });

    var problem = settingsProblem();
    if (problem) { showStartError(new Error(problem), problem); return; }

    var p = parseParams(window.location.search);
    if (!p.ok) { showInvalidLink(); return; }
    state.params = p;
    checkDevice(function () {
      if (p.debug) debugGate(run);
      else assignCell(p).then(run, run);
    });
  }

  VS.Experiment = {
    start: start,
    parseParams: parseParams,
    cellInfo: cellInfo,
    cellFromCondition: cellFromCondition,
    userAgentShort: userAgentShort,
    trustMean: trustMean,
    localIso: localIso,
    utcStamp: utcStamp,
    CELLS: CELLS,
    state: state,
    downloadCsv: downloadCsv
  };
})();

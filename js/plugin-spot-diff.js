/*
 * jsPsych 8 plugin "spot-diff": one image pair of the visual search task.
 *
 * Left: reference image. Right: current image, where clicks count.
 * Optional assistant marks (dashed circles) must each be accepted or
 * rejected before Done unlocks. All hit-testing uses logical image
 * coordinates (480 x 360), whatever the on-screen size.
 *
 * Needs jsPsych (global jsPsychModule) and js/stimuli.js (VS.Stimuli).
 */
var jsPsychSpotDiff = (function (jspsych) {
  'use strict';

  var ParameterType = jspsych.ParameterType;

  var info = {
    name: 'spot-diff',
    version: '1.0.0',
    parameters: {
      /** Pair object from VS.Stimuli. */
      pair: { type: ParameterType.OBJECT, default: undefined },
      /** Assistant marks for this pair; a non-empty list shows the assisted screen. */
      marks: { type: ParameterType.OBJECT, array: true, default: [] },
      /** diff_ids without a mark (stored with the data only). */
      missed: { type: ParameterType.STRING, array: true, default: [] },
      /** "unassisted" or "ai_assisted". */
      condition: { type: ParameterType.STRING, default: 'unassisted' },
      /** Position in the block, shown as "Pair k of n". */
      pair_number: { type: ParameterType.INT, default: undefined },
      n_pairs: { type: ParameterType.INT, default: undefined },
      /** Time limit in seconds (null: CONFIG.PAIR_TIME_LIMIT_S, or the debug limit). */
      time_limit_s: { type: ParameterType.INT, default: null },
      /** Hit radius in logical px (null: CONFIG.HIT_TOLERANCE_PX). */
      tolerance_px: { type: ParameterType.INT, default: null },
      /** Radius of the assistant mark circles (null: CONFIG.MARK_RADIUS). */
      mark_radius: { type: ParameterType.INT, default: null },
      /** Show the found / missed differences after the pair (practice). */
      feedback: { type: ParameterType.BOOL, default: false },
      /** Delay before Next is enabled on the feedback screen (null: CONFIG.FEEDBACK_MIN_MS). */
      feedback_min_ms: { type: ParameterType.INT, default: null },
      /** Debug overlay: true differences, mark correctness and a Skip button. */
      debug: { type: ParameterType.BOOL, default: false },
      /** Optional replacement for the default screen text (see LABELS). */
      labels: { type: ParameterType.OBJECT, default: null }
    },
    data: {
      pair_id: { type: ParameterType.STRING },
      pair_index: { type: ParameterType.INT },
      image_set: { type: ParameterType.STRING },
      condition: { type: ParameterType.STRING },
      end_reason: { type: ParameterType.STRING },
      duration_ms: { type: ParameterType.INT },
      rt: { type: ParameterType.INT },
      time_limit_s: { type: ParameterType.INT },
      tolerance_px: { type: ParameterType.INT },
      n_hits: { type: ParameterType.INT },
      n_false_alarms: { type: ParameterType.INT },
      n_marks: { type: ParameterType.INT },
      n_marks_decided: { type: ParameterType.INT },
      n_marks_undecided: { type: ParameterType.INT },
      undecided_mark_ids: { type: ParameterType.STRING, array: true },
      t_last_mark_decision_ms: { type: ParameterType.INT },
      feedback_ms: { type: ParameterType.INT },
      events: { type: ParameterType.COMPLEX, array: true },
      truth: { type: ParameterType.COMPLEX },
      marks: { type: ParameterType.COMPLEX, array: true },
      missed_ids: { type: ParameterType.STRING, array: true },
      screen_w: { type: ParameterType.INT },
      screen_h: { type: ParameterType.INT },
      viewport_w: { type: ParameterType.INT },
      viewport_h: { type: ParameterType.INT },
      img_w_px: { type: ParameterType.INT }
    }
  };

  var LABELS = {
    pair: 'Pair {k} of {n}',
    diffs: '{d} differences in every pair',
    time: 'Time left',
    reference: 'Reference image',
    current: 'Current image: click each difference',
    current_feedback: 'Current image',
    marks_left: 'Assistant marks still to check:',
    done_note: 'Done unlocks when every mark is decided',
    accept: '✓ Accept',
    reject: '✗ Reject',
    done: 'Done',
    skip: 'Skip',
    feedback_title: 'Feedback',
    feedback_found: 'You found {f} of {d} differences.',
    feedback_legend: 'Green circle: found. Red dashed circle: missed. Orange cross: a click on no difference.',
    feedback_unchanged_mark: 'no change',
    missed: 'missed',
    next: 'Next'
  };

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var GAP_PX = 16;
  // An image click this soon after an Accept/Reject that is part of the same
  // double click (detail >= 2) or lands where the button was is the tail of
  // a double click on the popup button: it is ignored and not logged.
  var AFTER_DECISION_MS = 400;
  var AFTER_DECISION_PX = 12;
  var COLORS = {
    markUndecided: '#0d2f73', markAccepted: '#1e8c3a', markRejected: '#8a8a8a',
    ring: '#454545', found: '#1e8c3a', missed: '#d32f2f', falseAlarm: '#ef6c00', debug: '#d81b9e'
  };

  function config() {
    // eslint-disable-next-line no-undef
    return (typeof CONFIG !== 'undefined' && CONFIG) ? CONFIG : (window.CONFIG || {});
  }

  function fmt(template, values) {
    return String(template).replace(/\{(\w+)\}/g, function (m, k) { return values[k] !== undefined ? values[k] : m; });
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function svgEl(name, attrs, text) {
    var el = document.createElementNS(SVG_NS, name);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function mmss(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    var m = Math.floor(s / 60);
    s = s - m * 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function nearest(items, x, y, tol) {
    var best = null, bestD = tol * tol;
    for (var i = 0; i < items.length; i++) {
      var dx = items[i].x - x, dy = items[i].y - y, d = dx * dx + dy * dy;
      if (d <= bestD && (best === null || d < bestD)) { best = items[i]; bestD = d; }
    }
    return best;
  }

  function makeEvent(t, name, fields) {
    fields = fields || {};
    return {
      t_ms: t,
      event: name,
      x: fields.x === undefined ? null : fields.x,
      y: fields.y === undefined ? null : fields.y,
      mark_id: fields.mark_id === undefined ? null : fields.mark_id,
      mark_correct: fields.mark_correct === undefined ? null : fields.mark_correct,
      diff_id: fields.diff_id === undefined ? null : fields.diff_id,
      outcome: fields.outcome || 'none'
    };
  }

  function renderImage(pair, side) {
    var VS = window.VS || {};
    if (!VS.Stimuli) throw new Error('spot-diff: js/stimuli.js must be loaded first');
    return VS.Stimuli.renderSvg(pair, side, { id: 'vs-img-' + side });
  }

  function truthOf(pair) {
    return {
      pair_id: pair.pair_id,
      diffs: pair.diffs.map(function (d) { return { diff_id: d.diff_id, type: d.type, x: d.x, y: d.y }; })
    };
  }

  class SpotDiffPlugin {
    constructor(jsPsych) {
      this.jsPsych = jsPsych;
    }

    trial(display_element, trial) {
      var jsPsych = this.jsPsych;
      var cfg = config();
      var L = Object.assign({}, LABELS, trial.labels || {});
      var pair = trial.pair;
      var W = pair.width || 480, H = pair.height || 360;
      var TOL = trial.tolerance_px != null ? trial.tolerance_px : (cfg.HIT_TOLERANCE_PX || 40);
      var R = trial.mark_radius != null ? trial.mark_radius : (cfg.MARK_RADIUS || 28);
      var limitS = trial.time_limit_s != null ? trial.time_limit_s
        : (trial.debug && cfg.DEBUG_PAIR_TIME_LIMIT_S) ? cfg.DEBUG_PAIR_TIME_LIMIT_S
          : (cfg.PAIR_TIME_LIMIT_S || 40);
      var limitMs = limitS * 1000;
      var feedbackMinMs = trial.feedback_min_ms != null ? trial.feedback_min_ms
        : (cfg.FEEDBACK_MIN_MS != null ? cfg.FEEDBACK_MIN_MS : 1500);

      var marks = (trial.marks || []).map(function (m) {
        return { mark_id: m.mark_id, x: m.x, y: m.y, is_correct: m.is_correct ? 1 : 0,
          diff_id: m.diff_id === undefined ? null : m.diff_id };
      });
      var assisted = marks.length > 0;
      var diffs = pair.diffs;
      var nDiffs = diffs.length;

      // trial state
      var state = {};                  // mark_id -> undecided | accepted | rejected
      marks.forEach(function (m) { state[m.mark_id] = 'undecided'; });
      var found = {};                  // diff_id -> true
      var events = [];
      var t0 = null;
      var phase = 'task';              // task | ended | feedback | finished
      var openMark = null;
      var tLastDecision = null;
      var decidedAt = -Infinity;       // performance.now() of the last Accept/Reject
      var decidedXY = null;            // where that button was clicked (client px)
      var falseAlarmClicks = [];
      var result = null;
      var feedbackShownAt = null;
      var rafId = null;

      function now() { return t0 === null ? 0 : Math.round(performance.now() - t0); }
      function log(name, fields) { var ev = makeEvent(now(), name, fields); events.push(ev); return ev; }

      // ---------- layout ----------
      display_element.classList.add('vs-task-host');
      var k = trial.pair_number, n = trial.n_pairs;
      display_element.innerHTML =
        '<div id="vs-task" class="vs-task ' + (assisted ? 'vs-assisted' : 'vs-unassisted') + '"' +
        ' data-pair-id="' + esc(pair.pair_id) + '" data-condition="' + esc(trial.condition) + '" data-phase="task">' +
          '<div class="vs-header">' +
            '<div class="vs-header-left">' + esc(fmt(L.pair, { k: k, n: n })) + '</div>' +
            '<div class="vs-header-mid">' + esc(fmt(L.diffs, { d: nDiffs })) + '</div>' +
            '<div class="vs-header-right"><span class="vs-time-label">' + esc(L.time) + '</span> ' +
              '<span id="vs-timer" class="vs-timer">' + mmss(limitMs) + '</span></div>' +
          '</div>' +
          '<div class="vs-status">' +
            (assisted ? '<span class="vs-marks-text">' + esc(L.marks_left) + ' <span id="vs-marks-left">' + marks.length + '</span></span>' +
              '<span class="vs-note">' + esc(L.done_note) + '</span>' : '') +
          '</div>' +
          '<div class="vs-images">' +
            '<div class="vs-panel vs-panel-reference"><div class="vs-caption">' + esc(L.reference) + '</div>' +
              '<div class="vs-stage">' + renderImage(pair, 'reference') + '</div></div>' +
            '<div class="vs-panel vs-panel-current"><div class="vs-caption">' + esc(L.current) + '</div>' +
              '<div class="vs-stage">' + renderImage(pair, 'current') +
                (assisted ? '<div id="vs-popup" class="vs-popup" hidden>' +
                  '<button type="button" id="vs-accept" class="vs-popup-btn vs-accept">' + esc(L.accept) + '</button>' +
                  '<button type="button" id="vs-reject" class="vs-popup-btn vs-reject">' + esc(L.reject) + '</button>' +
                '</div>' : '') +
              '</div></div>' +
          '</div>' +
          '<div class="vs-footer">' +
            '<button type="button" id="vs-done" class="jspsych-btn vs-done">' + esc(L.done) + '</button>' +
            (trial.debug && !document.getElementById('vs-debug-skip') ? '<button type="button" id="vs-skip-pair" class="jspsych-btn vs-skip-pair">' + esc(L.skip) + '</button>' : '') +
          '</div>' +
        '</div>';

      var root = display_element.querySelector('#vs-task');
      var svgRef = root.querySelector('#vs-img-reference');
      var svgCur = root.querySelector('#vs-img-current');
      var timerEl = root.querySelector('#vs-timer');
      var leftEl = root.querySelector('#vs-marks-left');
      var doneBtn = root.querySelector('#vs-done');
      var popup = root.querySelector('#vs-popup');

      var ringLayer = svgEl('g', { 'class': 'vs-layer-rings', 'pointer-events': 'none' });
      var markLayer = svgEl('g', { 'class': 'vs-layer-marks' });
      svgCur.appendChild(ringLayer);
      svgCur.appendChild(markLayer);

      var markEls = {};
      marks.forEach(function (m) {
        // A dark ring only: no light halo, so nothing pale is painted over
        // the objects under the mark.
        var g = svgEl('g', { 'class': 'vs-mark', 'data-mark-id': m.mark_id, 'data-state': 'undecided' });
        g.appendChild(svgEl('circle', { 'class': 'vs-mark-ring', cx: m.x, cy: m.y, r: R, fill: 'none' }));
        g.appendChild(svgEl('text', { 'class': 'vs-mark-badge', x: m.x + Math.round(R * 0.72), y: m.y - Math.round(R * 0.72),
          'font-size': 17, 'font-weight': 700, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, ''));
        markLayer.appendChild(g);
        markEls[m.mark_id] = g;
        paintMark(m);
      });

      if (trial.debug) drawDebugOverlay();

      function paintMark(m) {
        var g = markEls[m.mark_id];
        var st = state[m.mark_id];
        var ring = g.querySelector('.vs-mark-ring');
        var badge = g.querySelector('.vs-mark-badge');
        var isOpen = openMark === m;
        g.setAttribute('data-state', st);
        if (isOpen) g.setAttribute('data-open', '1'); else g.removeAttribute('data-open');
        if (st === 'undecided') {
          ring.setAttribute('stroke', COLORS.markUndecided);
          ring.setAttribute('stroke-width', isOpen ? 5 : 3);
          ring.setAttribute('stroke-dasharray', '7 5');
          badge.textContent = '';
        } else {
          var acc = st === 'accepted';
          ring.setAttribute('stroke', acc ? COLORS.markAccepted : COLORS.markRejected);
          ring.setAttribute('stroke-width', 3.5);
          ring.removeAttribute('stroke-dasharray');
          badge.textContent = acc ? '✓' : '✗';
          badge.setAttribute('fill', acc ? COLORS.markAccepted : COLORS.markRejected);
        }
      }

      function drawDebugOverlay() {
        var g = svgEl('g', { 'class': 'vs-debug-truth', 'pointer-events': 'none' });
        diffs.forEach(function (d) {
          g.appendChild(svgEl('circle', { cx: d.x, cy: d.y, r: TOL, fill: 'none', stroke: COLORS.debug,
            'stroke-width': 1.5, 'stroke-dasharray': '3 3' }));
          g.appendChild(svgEl('text', { x: d.x, y: d.y + TOL + 11, 'font-size': 11, fill: COLORS.debug,
            'text-anchor': 'middle' }, d.diff_id + ' ' + d.type + ' ' + (d.difficulty || '')));
        });
        marks.forEach(function (m) {
          g.appendChild(svgEl('text', { x: m.x - R, y: m.y - R - 3, 'font-size': 11, 'font-weight': 700,
            fill: m.is_correct ? '#1b5e20' : '#b71c1c' }, m.mark_id + (m.is_correct ? ' correct' : ' no change')));
        });
        svgCur.appendChild(g);
      }

      // ---------- sizing ----------
      var imgW = 0;
      function layout() {
        var vw = window.innerWidth, vh = window.innerHeight;
        var w = Math.min((vw - 80) / 2, (vh - 220) * W / H, 780);
        w = Math.max(200, Math.floor(w));
        var h = Math.round(w * H / W);
        imgW = w;
        [svgRef, svgCur].forEach(function (s) {
          s.setAttribute('width', w);
          s.setAttribute('height', h);
          s.style.width = w + 'px';
          s.style.height = h + 'px';
        });
        root.style.width = (2 * w + GAP_PX) + 'px';
        root.style.setProperty('--vs-gap', GAP_PX + 'px');
        if (openMark) placePopup(openMark);
      }
      layout();
      window.addEventListener('resize', layout);

      function toLogical(evt) {
        var rect = svgCur.getBoundingClientRect();
        var x = Math.round((evt.clientX - rect.left) * W / rect.width);
        var y = Math.round((evt.clientY - rect.top) * H / rect.height);
        return { x: Math.min(W, Math.max(0, x)), y: Math.min(H, Math.max(0, y)) };
      }

      // ---------- counters ----------
      function undecidedMarks() { return marks.filter(function (m) { return state[m.mark_id] === 'undecided'; }); }
      function decidedMarks() { return marks.filter(function (m) { return state[m.mark_id] !== 'undecided'; }); }

      function updateStatus() {
        var left = undecidedMarks().length;
        if (leftEl) leftEl.textContent = String(left);
        doneBtn.disabled = left > 0;
        root.setAttribute('data-marks-left', String(left));
      }
      updateStatus();

      function addRing(x, y) {
        ringLayer.appendChild(svgEl('circle', { 'class': 'vs-ring-halo', cx: x, cy: y, r: 12, fill: 'none',
          stroke: '#ffffff', 'stroke-width': 5, 'stroke-opacity': 0.8 }));
        ringLayer.appendChild(svgEl('circle', { 'class': 'vs-ring', cx: x, cy: y, r: 12, fill: 'none',
          stroke: COLORS.ring, 'stroke-width': 2.5 }));
      }

      // ---------- popup ----------
      // Places the Accept/Reject popup as close to the open mark as possible
      // under two hard rules: it never overlaps the click zone (TOL) of any
      // other mark, so a click aimed at another mark can never land on the
      // popup and decide the open one; and it keeps clear of the open mark's
      // own click zone, so the click that opened it (or a double click) is
      // never under it. Spots inside the image are preferred; the popup may
      // also sit just above or below the image (always free of marks), but
      // always inside the visible window.
      function placePopup(m) {
        var stage = popup.parentNode;
        var s = imgW / W;
        var sw = imgW, sh = Math.round(imgW * H / W);
        var pw = popup.offsetWidth, ph = popup.offsetHeight;
        var sr = stage.getBoundingClientRect();
        var vw = document.documentElement.clientWidth || window.innerWidth;
        var vh = document.documentElement.clientHeight || window.innerHeight;
        var lMin = Math.max(-24, 4 - sr.left), lMax = Math.min(sw - pw + 24, vw - 4 - sr.left - pw);
        var tMin = Math.max(-(ph + 40), 4 - sr.top), tMax = Math.min(sh + 40, vh - 4 - sr.top - ph);
        if (lMax < lMin) { lMin = 0; lMax = Math.max(0, sw - pw); }
        if (tMax < tMin) { tMin = 0; tMax = Math.max(0, sh - ph); }
        var ownR = (Math.max(TOL, R) + 4) * s;
        var otherR = (Math.max(TOL, R) + 2) * s;
        var cx = m.x * s, cy = m.y * s;
        // distance from (x, y) to the popup rectangle at (l, t)
        function gap(l, t, x, y) {
          var dx = Math.max(l - x, 0, x - (l + pw)), dy = Math.max(t - y, 0, y - (t + ph));
          return Math.sqrt(dx * dx + dy * dy);
        }
        var others = marks.filter(function (o) { return o !== m; });
        var best = null, bestScore = Infinity, STEP = 4;
        for (var t = tMin; t <= tMax + 0.01; t += STEP) {
          for (var l = lMin; l <= lMax + 0.01; l += STEP) {
            var own = gap(l, t, cx, cy);
            if (own < ownR) continue;
            var clash = false;
            for (var i = 0; i < others.length && !clash; i++) {
              if (gap(l, t, others[i].x * s, others[i].y * s) < otherR) clash = true;
            }
            if (clash) continue;
            var inside = l >= 0 && t >= 0 && l + pw <= sw && t + ph <= sh;
            var score = own + (inside ? 0 : 60) + (t + ph / 2 < cy ? 2 : 0);
            if (score < bestScore) { bestScore = score; best = [l, t]; }
          }
        }
        // Not reached with the task layout: the band below the image is free.
        if (!best) best = [Math.max(0, Math.min(sw - pw, cx - pw / 2)), sh + 6];
        popup.style.left = Math.round(best[0]) + 'px';
        popup.style.top = Math.round(best[1]) + 'px';
      }

      function openPopup(m) {
        var prev = openMark;
        openMark = m;
        if (prev && prev !== m) paintMark(prev);
        paintMark(m);
        popup.hidden = false;
        popup.setAttribute('data-mark-id', m.mark_id);
        placePopup(m);
      }

      function closePopup() {
        if (!openMark) return false;
        var m = openMark;
        openMark = null;
        if (popup) { popup.hidden = true; popup.removeAttribute('data-mark-id'); }
        paintMark(m);
        return true;
      }

      function decide(accept, e) {
        if (phase !== 'task' || !openMark) return;
        decidedXY = e && e.detail > 0 ? { x: e.clientX, y: e.clientY } : null;
        var m = openMark;
        closePopup();
        if (state[m.mark_id] !== 'undecided') return;
        state[m.mark_id] = accept ? 'accepted' : 'rejected';
        var outcome;
        if (accept) {
          if (m.is_correct) {
            outcome = found[m.diff_id] ? 'none' : 'hit';
            found[m.diff_id] = true;
          } else {
            outcome = 'false_alarm';
          }
        } else {
          outcome = m.is_correct ? 'correct_mark_rejected' : 'correct_rejection';
        }
        var ev = log(accept ? 'mark_accept' : 'mark_reject', {
          x: m.x, y: m.y, mark_id: m.mark_id, mark_correct: m.is_correct, diff_id: m.diff_id, outcome: outcome
        });
        tLastDecision = ev.t_ms;
        decidedAt = performance.now();
        paintMark(m);
        updateStatus();
      }

      if (popup) {
        popup.querySelector('#vs-accept').addEventListener('click', function (e) { e.stopPropagation(); decide(true, e); });
        popup.querySelector('#vs-reject').addEventListener('click', function (e) { e.stopPropagation(); decide(false, e); });
      }

      // ---------- clicks ----------
      function handleImageClick(p) {
        var m = nearest(undecidedMarks(), p.x, p.y, TOL);
        if (m) {
          log('mark_open', { x: m.x, y: m.y, mark_id: m.mark_id, mark_correct: m.is_correct, diff_id: m.diff_id });
          openPopup(m);
          return;
        }
        m = nearest(decidedMarks(), p.x, p.y, TOL);
        if (m) {
          log('click_decided_mark', { x: p.x, y: p.y, mark_id: m.mark_id, mark_correct: m.is_correct, diff_id: m.diff_id });
          return;
        }
        var d = nearest(diffs.filter(function (q) { return !found[q.diff_id]; }), p.x, p.y, TOL);
        if (d) {
          found[d.diff_id] = true;
          log('click_free', { x: p.x, y: p.y, diff_id: d.diff_id, outcome: 'hit' });
          addRing(p.x, p.y);
          return;
        }
        d = nearest(diffs.filter(function (q) { return found[q.diff_id]; }), p.x, p.y, TOL);
        if (d) {
          log('repeat', { x: p.x, y: p.y, diff_id: d.diff_id });
          addRing(p.x, p.y);
          return;
        }
        log('click_free', { x: p.x, y: p.y, outcome: 'false_alarm' });
        falseAlarmClicks.push({ x: p.x, y: p.y });
        addRing(p.x, p.y);
      }

      function onRootClick(e) {
        if (phase !== 'task' || t0 === null) return;
        if (popup && popup.contains(e.target)) return;
        // Second click of a double click on Accept/Reject: the popup is gone
        // and the click would land on the image. Not a click of its own.
        if (performance.now() - decidedAt < AFTER_DECISION_MS && (e.detail >= 2 || (decidedXY &&
            Math.abs(e.clientX - decidedXY.x) <= AFTER_DECISION_PX && Math.abs(e.clientY - decidedXY.y) <= AFTER_DECISION_PX))) {
          return;
        }
        closePopup();
        if (!svgCur.contains(e.target)) return;   // left image and page chrome are ignored
        handleImageClick(toLogical(e));
      }
      root.addEventListener('click', onRootClick);

      doneBtn.addEventListener('click', function () {
        if (phase === 'task' && t0 !== null && undecidedMarks().length === 0) endPair('done');
      });
      var skipBtn = root.querySelector('#vs-skip-pair');
      if (skipBtn) skipBtn.addEventListener('click', function () { onSkip(); });

      function onSkip() {
        if (phase === 'task') endPair('skip');
        else if (phase === 'feedback') finish();
      }
      document.addEventListener('vs-skip', onSkip);

      // ---------- timer ----------
      function tick() {
        if (phase !== 'task') return;
        var left = limitMs - (performance.now() - t0);
        timerEl.textContent = mmss(left);
        if (left <= 10000) timerEl.classList.add('vs-timer-low');
        if (left <= 0) { endPair('timeout'); return; }
        jsPsych.pluginAPI.setTimeout(tick, Math.min(250, Math.max(10, left)));
      }

      function start() {
        if (t0 !== null || phase !== 'task') return;
        t0 = performance.now();
        log('pair_onset');
        jsPsych.pluginAPI.setTimeout(function () { if (phase === 'task') endPair('timeout'); }, limitMs);
        tick();
      }
      rafId = window.requestAnimationFrame(start);
      jsPsych.pluginAPI.setTimeout(start, 250);   // fallback if no frame is drawn

      // ---------- end of pair ----------
      function endPair(reason) {
        if (phase !== 'task') return;
        if (t0 === null) { t0 = performance.now(); log('pair_onset'); }
        closePopup();
        phase = 'ended';
        var duration = now();
        events.push(makeEvent(duration, reason === 'timeout' ? 'pair_timeout' : 'pair_done'));
        jsPsych.pluginAPI.clearAllTimeouts();

        var undecided = undecidedMarks().map(function (m) { return m.mark_id; });
        var nHits = events.filter(function (ev) { return ev.outcome === 'hit'; }).length;
        var nFa = events.filter(function (ev) { return ev.outcome === 'false_alarm'; }).length;
        result = {
          pair_id: pair.pair_id,
          pair_index: pair.pair_number,
          image_set: pair.set,
          condition: trial.condition,
          end_reason: reason,
          duration_ms: duration,
          rt: duration,
          time_limit_s: limitS,
          tolerance_px: TOL,
          n_hits: nHits,
          n_false_alarms: nFa,
          n_marks: marks.length,
          n_marks_decided: marks.length - undecided.length,
          n_marks_undecided: undecided.length,
          undecided_mark_ids: undecided
        };
        if (tLastDecision !== null) result.t_last_mark_decision_ms = tLastDecision;
        result.events = events;
        result.truth = truthOf(pair);
        result.marks = marks.map(function (m) {
          return { mark_id: m.mark_id, x: m.x, y: m.y, is_correct: m.is_correct, diff_id: m.diff_id };
        });
        result.missed_ids = (trial.missed || []).slice();
        result.screen_w = (window.screen && window.screen.width) || 0;
        result.screen_h = (window.screen && window.screen.height) || 0;
        result.viewport_w = window.innerWidth;
        result.viewport_h = window.innerHeight;
        result.img_w_px = imgW;

        if (trial.feedback && reason !== 'skip') showFeedback();
        else finish();
      }

      // ---------- practice feedback ----------
      function showFeedback() {
        phase = 'feedback';
        root.setAttribute('data-phase', 'feedback');
        timerEl.textContent = '';
        timerEl.classList.remove('vs-timer-low');
        root.querySelector('.vs-time-label').textContent = '';
        var nFound = diffs.filter(function (d) { return found[d.diff_id]; }).length;
        root.querySelector('.vs-header-left').textContent = L.feedback_title;
        root.querySelector('.vs-header-mid').textContent = fmt(L.feedback_found, { f: nFound, d: nDiffs });
        root.querySelector('.vs-panel-current .vs-caption').textContent = L.current_feedback;
        var status = root.querySelector('.vs-status');
        status.innerHTML = '<span class="vs-legend">' + esc(L.feedback_legend) + '</span>';

        [ringLayer, markLayer].forEach(function (g) { if (g.parentNode) g.parentNode.removeChild(g); });
        var dbg = svgCur.querySelector('.vs-debug-truth');
        if (dbg) dbg.parentNode.removeChild(dbg);
        if (popup) popup.parentNode.removeChild(popup);

        [svgRef, svgCur].forEach(function (svg) {
          var g = svgEl('g', { 'class': 'vs-feedback', 'pointer-events': 'none' });
          diffs.forEach(function (d) {
            var ok = !!found[d.diff_id];
            g.appendChild(svgEl('circle', { cx: d.x, cy: d.y, r: 32, fill: 'none', stroke: '#ffffff',
              'stroke-width': 7, 'stroke-opacity': 0.85 }));
            g.appendChild(svgEl('circle', { 'class': ok ? 'vs-fb-found' : 'vs-fb-missed', 'data-diff-id': d.diff_id,
              cx: d.x, cy: d.y, r: 32, fill: 'none', stroke: ok ? COLORS.found : COLORS.missed,
              'stroke-width': 4, 'stroke-dasharray': ok ? 'none' : '8 5' }));
            if (!ok) {
              var ly = d.y + 32 + 15 > H - 4 ? d.y - 32 - 6 : d.y + 32 + 15;
              g.appendChild(svgEl('text', { 'class': 'vs-fb-label', x: d.x, y: ly, 'text-anchor': 'middle',
                'font-size': 15, 'font-weight': 700, fill: COLORS.missed, stroke: '#ffffff', 'stroke-width': 3,
                'paint-order': 'stroke' }, L.missed));
            }
          });
          if (svg === svgCur) {
            marks.forEach(function (m) {
              if (m.is_correct) return;
              g.appendChild(svgEl('circle', { 'class': 'vs-fb-unchanged-mark', 'data-mark-id': m.mark_id, cx: m.x, cy: m.y,
                r: R, fill: 'none', stroke: COLORS.markRejected, 'stroke-width': 3, 'stroke-dasharray': '2 4' }));
              g.appendChild(svgEl('text', { x: m.x, y: m.y + R + 15, 'text-anchor': 'middle', 'font-size': 14,
                'font-weight': 700, fill: '#555555', stroke: '#ffffff', 'stroke-width': 3, 'paint-order': 'stroke' },
              L.feedback_unchanged_mark));
            });
            var fas = falseAlarmClicks.slice();
            marks.forEach(function (m) { if (!m.is_correct && state[m.mark_id] === 'accepted') fas.push({ x: m.x, y: m.y }); });
            fas.forEach(function (p) {
              var s = 7;
              var path = 'M' + (p.x - s) + ' ' + (p.y - s) + 'L' + (p.x + s) + ' ' + (p.y + s) +
                'M' + (p.x + s) + ' ' + (p.y - s) + 'L' + (p.x - s) + ' ' + (p.y + s);
              g.appendChild(svgEl('path', { d: path, stroke: '#ffffff', 'stroke-width': 6, 'stroke-linecap': 'round' }));
              g.appendChild(svgEl('path', { 'class': 'vs-fb-false-alarm', d: path, stroke: COLORS.falseAlarm,
                'stroke-width': 3, 'stroke-linecap': 'round' }));
            });
          }
          svg.appendChild(g);
        });

        var footer = root.querySelector('.vs-footer');
        footer.innerHTML = '<button type="button" id="vs-next" class="jspsych-btn vs-next" disabled>' + esc(L.next) + '</button>';
        var next = footer.querySelector('#vs-next');
        feedbackShownAt = performance.now();
        jsPsych.pluginAPI.setTimeout(function () { next.disabled = false; }, feedbackMinMs);
        next.addEventListener('click', function () {
          if (phase !== 'feedback' || next.disabled) return;
          result.feedback_ms = Math.round(performance.now() - feedbackShownAt);
          finish();
        });
      }

      function finish() {
        if (phase === 'finished') return;
        phase = 'finished';
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        window.removeEventListener('resize', layout);
        document.removeEventListener('vs-skip', onSkip);
        root.removeEventListener('click', onRootClick);
        jsPsych.pluginAPI.clearAllTimeouts();
        display_element.classList.remove('vs-task-host');
        display_element.innerHTML = '';
        jsPsych.finishTrial(result);
      }
    }
  }
  SpotDiffPlugin.info = info;

  return SpotDiffPlugin;
})(jsPsychModule);

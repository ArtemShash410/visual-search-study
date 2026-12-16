/*
 * jsPsych plugin: raw task load questionnaire (six rating scales, no
 * pairwise weighting).
 *
 * Each scale has 21 clickable steps stored as 0..100 in steps of 5.
 * An item with `reversed: true` is drawn right to left: its `high` label
 * sits at the left end and its `low` label at the right end. The stored
 * value keeps its meaning (0 = the `low` label), so scoring is unchanged.
 * Nothing is selected at the start. Continue unlocks only when all six
 * scales have an answer. The scales are native radio groups, so they work
 * with the keyboard (Tab between scales, arrow keys within a scale).
 *
 * Item texts come from TEXT.tlx (js/text.js) unless passed as parameters.
 */
var jsPsychTlx = (function (jspsych) {
  'use strict';

  var N_STEPS = 21;
  var STEP = 5;

  var info = {
    name: 'tlx',
    version: '1.0.0',
    parameters: {
      /** Heading line above the instruction (HTML), e.g. "Block 1 of 2 is finished." */
      preamble: { type: jspsych.ParameterType.HTML_STRING, default: '' },
      /** Instruction at the top (null: TEXT.tlx.instruction). */
      instruction: { type: jspsych.ParameterType.HTML_STRING, default: null },
      /** Items: [{key, label, question, low, high, note?, reversed?}]; empty: TEXT.tlx.items. */
      items: { type: jspsych.ParameterType.COMPLEX, default: [], array: true },
      /** Label of the Continue button (null: TEXT.tlx.button). */
      button_label: { type: jspsych.ParameterType.STRING, default: null },
      /** Debug mode: the page reacts to the document event "vs-skip". */
      debug: { type: jspsych.ParameterType.BOOL, default: false }
    },
    data: {
      task: { type: jspsych.ParameterType.STRING },
      tlx_md: { type: jspsych.ParameterType.INT },
      tlx_pd: { type: jspsych.ParameterType.INT },
      tlx_td: { type: jspsych.ParameterType.INT },
      tlx_pf: { type: jspsych.ParameterType.INT },
      tlx_ef: { type: jspsych.ParameterType.INT },
      tlx_fr: { type: jspsych.ParameterType.INT },
      tlx_raw: { type: jspsych.ParameterType.FLOAT },
      /** Keys of the scales drawn right to left, comma-separated (omitted if none). */
      tlx_reversed: { type: jspsych.ParameterType.STRING },
      rt: { type: jspsych.ParameterType.INT },
      skipped: { type: jspsych.ParameterType.INT }
    }
  };

  function textDefaults() {
    var t = (typeof TEXT !== 'undefined' && TEXT && TEXT.tlx) ? TEXT.tlx : null;
    if (!t) throw new Error('plugin-tlx: TEXT.tlx is missing (load js/text.js)');
    return t;
  }

  function esc(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function TlxPlugin(jsPsych) {
    this.jsPsych = jsPsych;
  }
  TlxPlugin.info = info;

  TlxPlugin.prototype.trial = function (display_element, trial) {
    var jsPsych = this.jsPsych;
    var t = textDefaults();
    var items = trial.items && trial.items.length ? trial.items : t.items;
    var instruction = trial.instruction != null ? trial.instruction : t.instruction;
    var buttonLabel = trial.button_label != null ? trial.button_label : t.button;
    var keys = items.map(function (it) { return it.key; });

    var html = '<div class="vs-tlx" id="vs-tlx">';
    if (trial.preamble) html += '<p class="vs-tlx-preamble">' + trial.preamble + '</p>';
    html += '<h1 class="vs-tlx-instruction">' + instruction + '</h1>';
    if (t.help) html += '<p class="vs-tlx-help">' + esc(t.help) + '</p>';
    html += '<form id="vs-tlx-form" autocomplete="off" novalidate>';

    items.forEach(function (it) {
      var labelId = 'vs-tlx-label-' + it.key;
      var qId = 'vs-tlx-q-' + it.key;
      html += '<div class="vs-tlx-item" data-key="' + esc(it.key) + '">';
      html += '<div class="vs-tlx-text">' +
        '<div class="vs-tlx-label" id="' + labelId + '">' + esc(it.label) + '</div>' +
        '<div class="vs-tlx-question" id="' + qId + '">' + esc(it.question) + '</div>' +
        (it.note ? '<div class="vs-tlx-note">' + esc(it.note) + '</div>' : '') +
        '</div>';
      html += '<div class="vs-tlx-scale-wrap">';
      html += '<div class="vs-tlx-scale" role="radiogroup" aria-labelledby="' +
        labelId + ' ' + qId + '">';
      var leftLabel = it.reversed ? it.high : it.low;
      var rightLabel = it.reversed ? it.low : it.high;
      for (var i = 0; i < N_STEPS; i++) {
        var value = (it.reversed ? N_STEPS - 1 - i : i) * STEP;
        var cls = 'vs-tlx-step';
        if (i === 0 || i === N_STEPS - 1) cls += ' vs-tlx-end';
        if (i === (N_STEPS - 1) / 2) cls += ' vs-tlx-mid';
        var aria = 'Step ' + (i + 1) + ' of ' + N_STEPS;
        if (i === 0) aria += ', ' + leftLabel;
        if (i === N_STEPS - 1) aria += ', ' + rightLabel;
        html += '<label class="' + cls + '">' +
          '<input type="radio" name="' + esc(it.key) + '" value="' + value + '" ' +
          'aria-label="' + esc(aria) + '">' +
          '<span class="vs-tlx-cell" aria-hidden="true"><span class="vs-tlx-tick"></span>' +
          '<span class="vs-tlx-mark"></span></span>' +
          '</label>';
      }
      html += '</div>';
      html += '<div class="vs-tlx-anchors" aria-hidden="true"><span>' + esc(leftLabel) +
        '</span><span>' + esc(rightLabel) + '</span></div>';
      html += '</div></div>';
    });

    html += '</form>';
    html += '<div class="vs-tlx-footer">' +
      '<p class="vs-tlx-status" id="vs-tlx-status" aria-live="polite"></p>' +
      '<button type="button" id="vs-tlx-continue" class="jspsych-btn vs-btn-primary" disabled>' +
      esc(buttonLabel) + '</button></div>';
    html += '</div>';
    display_element.innerHTML = html;

    var form = display_element.querySelector('#vs-tlx-form');
    var button = display_element.querySelector('#vs-tlx-continue');
    var status = display_element.querySelector('#vs-tlx-status');
    var startTime = performance.now();
    var finished = false;

    function currentValues() {
      var values = {};
      keys.forEach(function (k) {
        var checked = form.querySelector('input[name="' + k + '"]:checked');
        if (checked) values[k] = parseInt(checked.value, 10);
      });
      return values;
    }

    function update() {
      var values = currentValues();
      var missing = keys.filter(function (k) { return !(k in values); });
      keys.forEach(function (k) {
        var item = form.querySelector('.vs-tlx-item[data-key="' + k + '"]');
        if (item) item.classList.toggle('vs-tlx-answered', k in values);
      });
      button.disabled = missing.length > 0;
      status.textContent = missing.length > 0
        ? (t.remaining || '').replace('{n}', String(missing.length))
        : (t.ready || '');
    }

    function finish(values, skipped) {
      if (finished) return;
      finished = true;
      document.removeEventListener('vs-skip', onSkip);
      var sum = 0;
      var data = { task: 'tlx' };
      keys.forEach(function (k) {
        data['tlx_' + k] = values[k];
        sum += values[k];
      });
      // Mean rounded to 1 decimal; sum*10/n keeps the arithmetic exact.
      data.tlx_raw = Math.round((sum * 10) / keys.length) / 10;
      var reversed = items.filter(function (it) { return it.reversed; })
        .map(function (it) { return it.key; });
      if (reversed.length) data.tlx_reversed = reversed.join(',');
      data.rt = Math.round(performance.now() - startTime);
      if (skipped) data.skipped = 1;
      display_element.innerHTML = '';
      jsPsych.finishTrial(data);
    }

    function onSkip() {
      if (!trial.debug) return;
      var values = currentValues();
      keys.forEach(function (k) { if (!(k in values)) values[k] = 50; });
      finish(values, true);
    }

    form.addEventListener('change', update);
    form.addEventListener('submit', function (e) { e.preventDefault(); });
    button.addEventListener('click', function () {
      var values = currentValues();
      if (Object.keys(values).length !== keys.length) return;
      finish(values, false);
    });
    document.addEventListener('vs-skip', onSkip);
    update();
  };

  return TlxPlugin;
})(jsPsychModule);

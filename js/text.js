/*
 * All participant-facing text for the visual search task.
 *
 * Plain English, short sentences. Screens limit the text width so that a
 * line holds at most about 70 characters (see .vs-text in css/style.css).
 * Entries that depend on settings are functions.
 *
 * TODO before data collection: fill in the researcher name and e-mail
 * (RESEARCHER_CONTACT below).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../config.js'));
  } else {
    root.TEXT = factory(root.CONFIG);
  }
})(typeof self !== 'undefined' ? self : this, function (CONFIG) {
  'use strict';

  var RESEARCHER_CONTACT = 'TODO: researcher name / e-mail';

  function esc(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pairsWord(n) {
    return n === 1 ? '1 pair' : n + ' pairs';
  }

  var TEXT = {
    contact: RESEARCHER_CONTACT,

    // ----- Before the session starts -----------------------------------
    invalidLink: 'This link is not valid. Please ask the researcher for a new link.',
    startError: 'Could not start the task. Please reload the page. ' +
      'If this keeps happening, please contact the researcher.',
    settingsProblem: 'Settings problem (for the researcher):',

    device: {
      title: 'Please use a laptop or desktop computer',
      body: 'This task needs a mouse or trackpad and a browser window ' +
        'at least {W} pixels wide. If you are on a computer, make the ' +
        'window larger (or maximise it) and press Check again.',
      button: 'Check again'
    },

    debugGate: {
      banner: 'DEBUG MODE: data are not uploaded',
      title: 'Debug mode',
      body: 'This link opens the task in debug mode for testing. ' +
        'Nothing is uploaded and every row is marked as debug data. ' +
        'If you are a participant, please close this page and use the ' +
        'link you were sent.',
      button: 'Enter debug mode',
      skip: 'Skip'
    },

    leaveWarning: 'If you leave now, your answers will be lost.',

    // ----- 1. Information letter and consent -----------------------------
    consent: {
      html: function () {
        return '' +
          '<h1>Information about this study</h1>' +
          '<h2>What is this study about?</h2>' +
          '<p>We study how people compare images, with and without ' +
          'a computer assistant.</p>' +
          '<h2>What will you do?</h2>' +
          '<p>You will compare pairs of images and click the differences. ' +
          'You do some pairs on your own. In other pairs, a computer ' +
          'assistant helps you. You will also answer some short questions. ' +
          'This takes ' + esc(CONFIG.PROFILE_LABEL) + '.</p>' +
          '<h2>Taking part is voluntary</h2>' +
          '<p>You can stop at any time without giving a reason. ' +
          'Just close this page. If you stop early, none of your ' +
          'answers are saved.</p>' +
          '<h2>Your data</h2>' +
          '<p>We do not store your name or e-mail address. Your answers ' +
          'are stored under a code. They are kept on a private research ' +
          'account. We record your browser type and screen size. ' +
          'We do not store your IP address.</p>' +
          '<h2>Risks</h2>' +
          '<p>The risk is minimal. The task may be mildly tiring.</p>' +
          '<h2>Questions?</h2>' +
          '<p>Contact: ' + esc(RESEARCHER_CONTACT) + '</p>';
      },
      checkbox: 'I agree. I have read this information and I want to take part.',
      agree: 'I agree, continue',
      decline: 'I do not agree',
      declined: '<div class="vs-text vs-center-text">' +
        '<h1>Thank you for your time</h1>' +
        '<p>You chose not to take part. No answers were saved.</p>' +
        '<p>You can now close this page.</p></div>'
    },

    fullscreen: {
      html: '<div class="vs-text"><h1>Full screen</h1>' +
        '<p>The task works best in full screen. Press Continue to ' +
        'switch to full screen.</p>' +
        '<p>Please stay in full screen until the end.</p></div>',
      button: 'Continue'
    },

    // ----- 2. Background questions -------------------------------------
    background: {
      title: 'About you',
      intro: 'Please answer these questions.',
      age: 'Your age (in years)',
      gender: 'Your gender',
      genderOptions: [
        { value: 'woman', label: 'Woman' },
        { value: 'man', label: 'Man' },
        { value: 'non-binary', label: 'Non-binary' },
        { value: 'prefer_not', label: 'Prefer not to say' }
      ],
      vision: 'Do you have normal or corrected-to-normal vision? ' +
        '(Glasses or contact lenses are fine.)',
      imaging: 'Do you have professional experience in radiology ' +
        'or medical imaging?',
      yesNo: [
        { value: 'yes', label: 'Yes' },
        { value: 'no', label: 'No' }
      ],
      puzzles: 'How much experience do you have with visual puzzles, ' +
        'such as spot-the-difference?',
      puzzlesAnchors: ['None', 'A lot'],
      aiTools: 'How often do you use AI tools, such as chatbots?',
      aiToolsAnchors: ['Never', 'Very often'],
      attn1: 'To show you are reading carefully, choose \'Rarely\' for this question',
      attn1Placeholder: 'Choose an answer',
      attn1Options: [
        { value: 'never', label: 'Never' },
        { value: 'rarely', label: 'Rarely' },
        { value: 'sometimes', label: 'Sometimes' },
        { value: 'often', label: 'Often' },
        { value: 'always', label: 'Always' }
      ],
      button: 'Continue'
    },

    // ----- 3. Tutorial and quiz ------------------------------------------
    tutorial: {
      pages: function (o) {
        // o = { seconds, nPairs, practiceSeconds }
        return [
          '<div class="vs-text">' +
            '<h1>How the task works</h1>' +
            '<p>You will see two images side by side. The left one is the ' +
            '<strong>reference image</strong>. The right one is the ' +
            '<strong>current image</strong>.</p>' +
            '<p>There are always <strong>4 differences</strong>. Click each ' +
            'difference on the <strong>right</strong> image. A grey ring ' +
            'shows where you clicked.</p>' +
            '<p>Press <strong>Done</strong> when you are finished, or wait ' +
            'for the timer. Each pair has ' + o.seconds + ' seconds.</p>' +
            '</div>',
          '<div class="vs-text">' +
            '<h1>Pairs with the assistant</h1>' +
            '<p>In some pairs, a computer assistant circles possible ' +
            'differences. <strong>It may make mistakes.</strong></p>' +
            '<div class="vs-demo" aria-hidden="true">' +
              '<svg viewBox="0 0 80 80" width="64" height="64">' +
              '<circle cx="40" cy="40" r="28" fill="none" stroke="#1f5fbf" ' +
              'stroke-width="3" stroke-dasharray="7 5"></circle></svg>' +
              '<span class="vs-demo-btn vs-demo-accept">&#10003; Accept</span>' +
              '<span class="vs-demo-btn vs-demo-reject">&#10007; Reject</span>' +
            '</div>' +
            '<p>Click each circle, then choose Accept or Reject. Accept if ' +
            'there is a difference there. Reject if there is not.</p>' +
            '<p>The assistant may also miss differences. Look for them ' +
            'yourself and click them. Done only works after you have ' +
            'decided on every circle.</p>' +
            '</div>',
          '<div class="vs-text">' +
            '<h1>What happens next</h1>' +
            '<p>First you do 2 practice pairs: one on your own, and one with ' +
            'the assistant. After each practice pair you see what you found ' +
            'and what you missed.</p>' +
            '<p>Then come 2 blocks of ' + pairsWord(o.nPairs) + '. One block ' +
            'is on your own. The other is with the assistant. In the blocks ' +
            'you get no feedback on your clicks. After each block you ' +
            'answer a few short questions.</p>' +
            '<p>Next: 3 quick questions about these instructions.</p>' +
            '</div>'
        ];
      },
      retryNotice: '<div class="vs-notice" role="alert">Some answers were ' +
        'not right. Please read the instructions again. Then answer the ' +
        'questions once more.</div>',
      back: 'Back',
      next: 'Next',
      pageLabel: 'Page'
    },

    quiz: {
      title: 'Check your understanding',
      intro: 'Please answer these 3 questions.',
      questions: [
        {
          name: 'q1',
          text: 'How many differences are there in every pair?',
          options: [
            { value: 'a', label: '2' },
            { value: 'b', label: '3' },
            { value: 'c', label: '4' },
            { value: 'd', label: 'It changes from pair to pair' }
          ],
          correct: 2
        },
        {
          name: 'q2',
          text: 'Where do you click the differences?',
          options: [
            { value: 'a', label: 'On the left image (reference image)' },
            { value: 'b', label: 'On the right image (current image)' },
            { value: 'c', label: 'On either image' }
          ],
          correct: 1
        },
        {
          name: 'q3',
          text: 'What should you do with the assistant\'s circles?',
          options: [
            { value: 'a', label: 'Accept all of them, then press Done ' +
              'without looking for anything else' },
            { value: 'b', label: 'Accept or reject each one, and look ' +
              'for differences it did not mark' },
            { value: 'c', label: 'Ignore them, and look for all four ' +
              'differences without the assistant' }
          ],
          correct: 1
        }
      ],
      button: 'Check my answers'
    },

    // ----- 4. Practice ------------------------------------------------------
    practiceIntro: function (o) {
      // o = { seconds }
      return '<div class="vs-text"><h1>Practice</h1>' +
        '<p>You will now do 2 practice pairs. The first is on your own. ' +
        'The second is with the assistant.</p>' +
        '<p>Each practice pair has ' + o.seconds + ' seconds. Afterwards ' +
        'you will see which differences you found and which you ' +
        'missed.</p></div>';
    },
    practiceButton: 'Start practice',

    // ----- 5 and 8. Blocks --------------------------------------------------
    blockIntro: function (o) {
      // o = { blockNumber, nBlocks, condition, nPairs, seconds }
      var body = o.condition === 'ai_assisted'
        ? '<p><strong>In this block, the assistant circles possible ' +
          'differences.</strong> It may make mistakes. Accept or reject ' +
          'every circle. Look for differences it did not mark.</p>'
        : '<p><strong>In this block, you work on your own.</strong> ' +
          'There is no assistant.</p>';
      var first = o.blockNumber === 1
        ? '<p>The practice is over. Now the real task starts.</p>'
        : '';
      return '<div class="vs-text"><h1>Block ' + o.blockNumber + ' of ' +
        o.nBlocks + '</h1>' + first + body +
        '<p>There are ' + pairsWord(o.nPairs) + '. Each pair has ' +
        o.seconds + ' seconds. You will not see feedback on your ' +
        'clicks.</p></div>';
    },
    blockButton: 'Start',

    // ----- Task screen (passed to the task plugin as "labels") ---------
    // {k}, {n}, {d} and {f} are filled in by the plugin.
    task: {
      pair: 'Pair {k} of {n}',
      diffs: '{d} differences in every pair',
      time: 'Time left',
      reference: 'Reference image',
      current: 'Current image: click each difference',
      marks_left: 'Assistant marks still to check:',
      done_note: 'Done unlocks when every mark is decided',
      accept: '✓ Accept',
      reject: '✗ Reject',
      done: 'Done',
      skip: 'Skip',
      feedback_title: 'Feedback',
      feedback_found: 'You found {f} of {d} differences.',
      feedback_legend: 'Green circle: found. Red dashed circle: missed. ' +
        'Orange cross: a click on no difference.',
      feedback_unchanged_mark: 'no change',
      missed: 'missed',
      next: 'Next'
    },

    // ----- 6 and 9. Task load questionnaire ------------------------------
    tlx: {
      preamble: function (o) {
        // o = { blockNumber, nBlocks }
        return 'Block ' + o.blockNumber + ' of ' + o.nBlocks + ' is finished.';
      },
      instruction: 'Rate the block of image pairs you just completed.',
      help: 'Click a point on each scale. Each scale needs an answer.',
      remaining: 'Scales still to rate: {n}',
      ready: 'All scales are rated.',
      button: 'Continue',
      items: [
        { key: 'md', label: 'Mental demand',
          question: 'How mentally demanding was the task?',
          low: 'Very low', high: 'Very high' },
        { key: 'pd', label: 'Physical demand',
          question: 'How physically demanding was the task?',
          low: 'Very low', high: 'Very high' },
        { key: 'td', label: 'Temporal demand',
          question: 'How hurried or rushed was the pace of the task?',
          low: 'Very low', high: 'Very high' },
        { key: 'pf', label: 'Performance',
          question: 'How successful were you in accomplishing what you ' +
            'were asked to do?',
          low: 'Perfect', high: 'Failure',
          note: '0 = perfect, 100 = failure' },
        { key: 'ef', label: 'Effort',
          question: 'How hard did you have to work to accomplish your ' +
            'level of performance?',
          low: 'Very low', high: 'Very high' },
        { key: 'fr', label: 'Frustration',
          question: 'How insecure, discouraged, irritated, stressed, and ' +
            'annoyed were you?',
          low: 'Very low', high: 'Very high' }
      ]
    },

    attn2: {
      title: 'One more question',
      statement: 'Please select \'Strongly disagree\' for this statement.',
      options: [
        { value: '1', label: 'Strongly disagree' },
        { value: '2', label: 'Disagree' },
        { value: '3', label: 'Neither agree nor disagree' },
        { value: '4', label: 'Agree' },
        { value: '5', label: 'Strongly agree' }
      ],
      button: 'Continue'
    },

    // ----- 7. Break ---------------------------------------------------------
    breakScreen: {
      html: function (o) {
        // o = { seconds }
        return '<div class="vs-text vs-center-text"><h1>Short break</h1>' +
          '<p>Take a moment to rest your eyes.</p>' +
          '<p class="vs-countdown" id="vs-break-countdown" aria-live="polite">' +
          'You can continue in <span id="vs-break-count">' + o.seconds +
          '</span> s.</p></div>';
      },
      counting: 'You can continue in {n} s.',
      done: 'You can continue now.',
      button: 'Continue'
    },

    // ----- 10. Trust questionnaire --------------------------------------
    trust: {
      title: 'Your view of the AI assistant',
      intro: 'These statements are about the AI assistant you worked with. ' +
        'Rate how much each one applies.',
      scaleNote: '1 = not at all, 7 = extremely',
      low: 'Not at all',
      high: 'Extremely',
      items: [
        'The AI assistant is deceptive.',
        'The AI assistant behaves in an underhanded manner.',
        'I am suspicious of the AI assistant\'s intent, action, or outputs.',
        'I am wary of the AI assistant.',
        'The AI assistant\'s actions will have a harmful or injurious outcome.',
        'I am confident in the AI assistant.',
        'The AI assistant provides security.',
        'The AI assistant has integrity.',
        'The AI assistant is dependable.',
        'The AI assistant is reliable.',
        'I can trust the AI assistant.',
        'I am familiar with the AI assistant.'
      ],
      attn3: 'For this item, please select 4.',
      button: 'Continue'
    },

    // ----- 11. Saving ----------------------------------------------------------
    saving: '<div class="vs-text vs-center-text"><h1>Saving your responses...</h1>' +
      '<p>Please do not close this page.</p>' +
      '<div class="vs-spinner" aria-hidden="true"></div></div>',

    fallback: {
      title: 'Your responses could not be saved',
      body: 'Something went wrong while saving your responses.',
      instruction: 'If saving failed, please send this file to the researcher.',
      contact: function () {
        return 'Contact: ' + esc(RESEARCHER_CONTACT);
      },
      download: 'Download my data',
      copy: 'Copy my data',
      copied: 'Copied',
      copyFailed: 'Copying did not work. Please use Download my data.',
      button: 'Continue'
    },

    // ----- 12. Debrief ---------------------------------------------------------
    debrief: function (o) {
      // o = { participantId }
      return '<div class="vs-text">' +
        '<h1>Thank you! More about this study</h1>' +
        '<p>The computer assistant in this study was not a real AI. ' +
        'Its suggestions were programmed in advance. Some of its mistakes ' +
        'were included on purpose. A few circles marked places with no ' +
        'difference, and a few real differences were not circled.</p>' +
        '<p>We did this to study how people check automated advice, and ' +
        'how much effort that takes.</p>' +
        '<h2>Why did we not tell you before?</h2>' +
        '<p>If you had known, you might have checked the circles in a ' +
        'different way. Then we could not see how people normally work ' +
        'with such an assistant.</p>' +
        '<h2>Withdrawing your data</h2>' +
        '<p>If you no longer want your data used, contact the researcher ' +
        'within 2 weeks. Give your participant ID: ' +
        '<strong class="vs-pid">' + esc(o.participantId) + '</strong>. ' +
        'You do not need to give a reason. Your data will then be ' +
        'deleted.</p>' +
        '<p>Contact: ' + esc(RESEARCHER_CONTACT) + '</p>' +
        '<h2>Please keep this to yourself</h2>' +
        '<p>Please do not tell other people about this. Some of them may ' +
        'still take part.</p>' +
        '</div>';
    },
    debriefButton: 'Continue',

    // ----- 13. End screen ------------------------------------------------------
    end: {
      title: 'Thank you for taking part!',
      saved: 'Your responses have been saved.',
      debug: 'Debug mode: nothing was uploaded.',
      failed: 'Your responses could not be saved automatically. ' +
        'Please download your data and send the file to the researcher.',
      optional: 'If you like, you can keep a copy of your data.',
      close: 'You can now close this tab.'
    }
  };

  return TEXT;
});

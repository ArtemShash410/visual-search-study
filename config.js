/*
 * Settings for the visual search task.
 *
 * Change ACTIVE_PROFILE to switch the session length. Everything else in
 * the code reads the merged, flat CONFIG object built at the bottom.
 * Works in the browser (window.CONFIG) and in node (module.exports).
 */
(function (root, factory) {
  var built = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = built.CONFIG;
  } else {
    root.CONFIG_BASE = built.CONFIG_BASE;
    root.CONFIG = built.CONFIG;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CONFIG_BASE = {
    EXPERIMENT_VERSION: '0.1.0',

    // "short15" (default) | "pilot30" | "full40"
    ACTIVE_PROFILE: 'short15',
    PROFILES: {
      short15: { PROFILE_LABEL: 'about 15 minutes',       N_PAIRS_PER_BLOCK: 4,  PAIR_TIME_LIMIT_S: 40, PRACTICE_TIME_LIMIT_S: 30, BREAK_SECONDS: 20 },
      pilot30: { PROFILE_LABEL: 'about 25 to 30 minutes', N_PAIRS_PER_BLOCK: 6,  PAIR_TIME_LIMIT_S: 60, PRACTICE_TIME_LIMIT_S: 60, BREAK_SECONDS: 60 },
      full40:  { PROFILE_LABEL: 'about 40 minutes',       N_PAIRS_PER_BLOCK: 12, PAIR_TIME_LIMIT_S: 60, PRACTICE_TIME_LIMIT_S: 60, BREAK_SECONDS: 60 }
    },

    // Click handling (logical px of the 480 x 360 images)
    HIT_TOLERANCE_PX: 40,
    MARK_RADIUS: 28,

    // Image pairs
    POOL_SIZE: 12,              // pairs generated per set (A, B); the first N are used
    N_PRACTICE_PAIRS: 2,        // practice[0] on your own, practice[1] with assistant marks

    // Assistant mark schedule. "Unmatched" items are differences without a
    // mark and marks on objects that do not change; they go into the pairs
    // after the lead-in pairs. With these values N_PAIRS_PER_BLOCK must be
    // at least 3 (with 2 there is no room for them; with 1 there are none).
    // The task checks the settings when it starts and names any problem.
    LEAD_IN_PAIRS: 2,             // first pairs of the assisted block: every difference marked, nothing else
    MAX_UNMATCHED_PER_PAIR: 2,
    UNMATCHED_PER_12_PAIRS: 5,    // per kind: round(5 * n / 12), Math.round semantics
    N_UNMARKED: null,             // null = use the formula, integer = override
    N_UNCHANGED_MARKS: null,      // null = use the formula, integer = override
    UNCHANGED_MARK_MIN_DIST_PX: 80, // preferred distance from any difference (floor 60)

    // Timing
    INTER_PAIR_MS: 800,
    FEEDBACK_MIN_MS: 1500,      // practice feedback: Next is enabled after this

    // Saving (DataPipe, https://pipe.jspsych.org)
    DATAPIPE_EXPERIMENT_ID: 'wwBdRhMDfwFW',
    SAVE_TIMEOUT_MS: 30000,     // one upload attempt is abandoned after this
    SAVE_RETRY_DELAY_MS: 1500,

    // Order assignment for the single participant link (no ?cell in the link).
    // true: ask DataPipe for the next cell (condition assignment switched on in
    // the DataPipe dashboard with 4 conditions), so cells 1-4 are handed out in
    // turn; if DataPipe does not answer in time a cell is drawn at random.
    // false: always draw at random.
    ASSIGN_CELL_VIA_DATAPIPE: true,
    CELL_ASSIGN_TIMEOUT_MS: 5000,

    // Device check
    MIN_WINDOW_WIDTH: 1000,

    // Random seeds (identical images and marks for everyone)
    SEEDS: { A: 1101, B: 2202, practice: 3303, schedule: 4404 },

    // Debug mode (?debug=1, then a click on "Enter debug mode")
    DEBUG_PAIR_TIME_LIMIT_S: 10,

    // Image generator overrides. Leave empty to use the generator defaults
    // (VS.Stimuli.DEFAULT_PARAMS). Keys that can be tuned, for example:
    //   nObjects: [14, 18], objSize: [18, 34], minGap: 8, diffMinDist: 60,
    //   moveRange: [25, 70], sizeDelta: [0.35, 0.55], maxSameType: 2,
    //   minDistinctTypes: 3, minMedium: 2
    STIM: {}
  };

  function buildConfig(base) {
    var profile = base.PROFILES[base.ACTIVE_PROFILE];
    if (!profile) {
      throw new Error('config.js: unknown ACTIVE_PROFILE "' + base.ACTIVE_PROFILE + '"');
    }
    var cfg = {};
    var key;
    for (key in base) {
      if (Object.prototype.hasOwnProperty.call(base, key)) cfg[key] = base[key];
    }
    for (key in profile) {
      if (Object.prototype.hasOwnProperty.call(profile, key)) cfg[key] = profile[key];
    }
    cfg.DEBUG = false; // set by js/experiment.js
    // Settings problems are reported on the start page (js/experiment.js).
    var n = cfg.N_PAIRS_PER_BLOCK;
    if (!(n >= 1 && n <= cfg.POOL_SIZE && Math.floor(n) === n)) {
      cfg.CONFIG_ERROR = 'config.js: N_PAIRS_PER_BLOCK must be a whole number from 1 to POOL_SIZE (' +
        cfg.POOL_SIZE + '), not ' + n + '.';
    }
    return cfg;
  }

  return { CONFIG_BASE: CONFIG_BASE, CONFIG: buildConfig(CONFIG_BASE) };
});

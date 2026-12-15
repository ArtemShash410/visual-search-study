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

    // Assistant mark schedule
    N_ERROR_FREE_AI_PAIRS: 2,
    MAX_ERRORS_PER_PAIR: 2,
    ERRORS_PER_12_PAIRS: 5,     // per kind: round(5 * n / 12), Math.round semantics
    N_MISS: null,               // null = use the formula, integer = override
    N_FALSE: null,              // null = use the formula, integer = override
    FALSE_MARK_MIN_DIST_PX: 80, // preferred distance from any true difference (floor 60)

    // Timing
    INTER_PAIR_MS: 800,
    FEEDBACK_MIN_MS: 1500,      // practice feedback: Next is enabled after this

    // Saving (DataPipe, https://pipe.jspsych.org)
    DATAPIPE_EXPERIMENT_ID: 'REPLACE_ME',
    SAVE_TIMEOUT_MS: 30000,     // one upload attempt is abandoned after this
    SAVE_RETRY_DELAY_MS: 1500,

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
    var n = cfg.N_PAIRS_PER_BLOCK;
    if (!(n >= 1 && n <= cfg.POOL_SIZE && Math.floor(n) === n)) {
      throw new Error('config.js: N_PAIRS_PER_BLOCK must be an integer from 1 to POOL_SIZE');
    }
    return cfg;
  }

  return { CONFIG_BASE: CONFIG_BASE, CONFIG: buildConfig(CONFIG_BASE) };
});

/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Feedback Scripts v1

/**
 * HapticLibrary - the game's named haptics, played with `Haptics.play(name)` or
 * `Haptics.startLoop(name)` (see `Haptics.ts`).
 *
 * Each entry is one clip of at most 2 s:
 * - `amplitudeEnvelope`: strength over time, 0..1. At least 2 points, the first
 *   at 0 ms; the last point's time is the clip's length.
 * - `frequencyEnvelope`: sharpness over time, 0 (soft, a thud or rumble) to 1
 *   (sharp, a click or buzz). It must not outlast the strength envelope.
 * - `transients`: clicks, each with a strength (`amplitude`) and a sharpness
 *   (`frequency`), in strictly increasing time.
 * - A `loop` repeats its clip. Its `drive` says what a game value from 0 to 1
 *   does: at 1 the loop plays `rateAtFull` times faster, and at 0 it plays at
 *   `strengthAtZero` of full strength.
 *
 * Phones drop a whole clip, silently, when a click sits 1-2 ms off a strength
 * point or is weaker than the strength envelope under it. Put a click exactly on
 * a point or at least 3 ms from one, and keep it above the envelope.
 *
 * The object below is plain JSON (quoted keys, no comments, no trailing commas)
 * so tools can read and write it. Times are in ms, values 0..1, at most 500
 * points per list.
 */

export type HapticPointData = {readonly timeMs: number; readonly value: number};

export type HapticTransientData = {
  readonly timeMs: number;
  readonly amplitude: number;
  readonly frequency: number;
};

export type HapticClipData = {
  readonly amplitudeEnvelope: readonly HapticPointData[];
  readonly frequencyEnvelope?: readonly HapticPointData[];
  readonly transients?: readonly HapticTransientData[];
};

export type HapticDrive = {
  /** What the game drives the loop with, such as `Speed`. */
  readonly by: string;
  readonly rateAtFull: number;
  readonly strengthAtZero: number;
};

export type HapticLibraryEntry = {
  readonly kind: 'oneShot' | 'loop';
  readonly clip: HapticClipData;
  readonly drive?: HapticDrive;
};

export const HAPTIC_LIBRARY = {
  "Tap": {
    "kind": "oneShot",
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 10, "value": 0.4}, {"timeMs": 40, "value": 0},
        {"timeMs": 45, "value": 0}
      ],
      "frequencyEnvelope": [{"timeMs": 0, "value": 0.8}, {"timeMs": 45, "value": 0.702}],
      "transients": [{"timeMs": 0, "amplitude": 0.85, "frequency": 0.75}]
    }
  },
  "DoubleTap": {
    "kind": "oneShot",
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 12, "value": 0.55}, {"timeMs": 47, "value": 0},
        {"timeMs": 90, "value": 0}, {"timeMs": 102, "value": 0.495}, {"timeMs": 137, "value": 0},
        {"timeMs": 150, "value": 0}
      ],
      "frequencyEnvelope": [{"timeMs": 0, "value": 0.8}, {"timeMs": 150, "value": 0.8}],
      "transients": [
        {"timeMs": 0, "amplitude": 0.9, "frequency": 0.8},
        {"timeMs": 90, "amplitude": 0.9, "frequency": 0.8}
      ]
    }
  },
  "Confirm": {
    "kind": "oneShot",
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 6, "value": 0.55}, {"timeMs": 46, "value": 0.55},
        {"timeMs": 176, "value": 0}, {"timeMs": 190, "value": 0}
      ],
      "frequencyEnvelope": [
        {"timeMs": 0, "value": 0.45}, {"timeMs": 175, "value": 0.848},
        {"timeMs": 190, "value": 0.848}
      ],
      "transients": [
        {"timeMs": 0, "amplitude": 0.8, "frequency": 0.7},
        {"timeMs": 70, "amplitude": 0.8, "frequency": 0.7}
      ]
    }
  },
  "Deny": {
    "kind": "oneShot",
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 4, "value": 0.75}, {"timeMs": 48, "value": 0.75},
        {"timeMs": 50, "value": 0.731}, {"timeMs": 88, "value": 0.019}, {"timeMs": 90, "value": 0},
        {"timeMs": 110, "value": 0}, {"timeMs": 114, "value": 0.75},
        {"timeMs": 158, "value": 0.75}, {"timeMs": 160, "value": 0.731},
        {"timeMs": 198, "value": 0.019}, {"timeMs": 200, "value": 0}, {"timeMs": 220, "value": 0},
        {"timeMs": 224, "value": 0.75}, {"timeMs": 268, "value": 0.75},
        {"timeMs": 270, "value": 0.731}, {"timeMs": 308, "value": 0.019},
        {"timeMs": 310, "value": 0}, {"timeMs": 330, "value": 0}
      ],
      "frequencyEnvelope": [{"timeMs": 0, "value": 0.22}, {"timeMs": 330, "value": 0.22}]
    }
  },
  "ImpactLight": {
    "kind": "oneShot",
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 12, "value": 0.45}, {"timeMs": 24, "value": 0.319},
        {"timeMs": 36, "value": 0.214}, {"timeMs": 49, "value": 0.126},
        {"timeMs": 62, "value": 0.064}, {"timeMs": 74, "value": 0.027},
        {"timeMs": 86, "value": 0.007}, {"timeMs": 120, "value": 0}
      ],
      "frequencyEnvelope": [
        {"timeMs": 0, "value": 0.6}, {"timeMs": 99, "value": 0.406},
        {"timeMs": 120, "value": 0.406}
      ],
      "transients": [{"timeMs": 0, "amplitude": 0.6, "frequency": 0.6}]
    }
  },
  "ImpactMedium": {
    "kind": "oneShot",
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 20, "value": 0.75}, {"timeMs": 43, "value": 0.529},
        {"timeMs": 66, "value": 0.352}, {"timeMs": 90, "value": 0.21},
        {"timeMs": 114, "value": 0.109}, {"timeMs": 135, "value": 0.05},
        {"timeMs": 158, "value": 0.014}, {"timeMs": 179, "value": 0.001},
        {"timeMs": 220, "value": 0}
      ],
      "frequencyEnvelope": [
        {"timeMs": 0, "value": 0.5}, {"timeMs": 185, "value": 0.257},
        {"timeMs": 220, "value": 0.257}
      ],
      "transients": [{"timeMs": 0, "amplitude": 0.85, "frequency": 0.5}]
    }
  },
  "ImpactHeavy": {
    "kind": "oneShot",
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 36, "value": 0.97}, {"timeMs": 74, "value": 0.753},
        {"timeMs": 94, "value": 0.667}, {"timeMs": 114, "value": 0.607},
        {"timeMs": 136, "value": 0.458}, {"timeMs": 142, "value": 0.451},
        {"timeMs": 152, "value": 0.486}, {"timeMs": 158, "value": 0.49},
        {"timeMs": 164, "value": 0.463}, {"timeMs": 180, "value": 0.366},
        {"timeMs": 228, "value": 0.233}, {"timeMs": 248, "value": 0.145},
        {"timeMs": 270, "value": 0.127}, {"timeMs": 296, "value": 0.086},
        {"timeMs": 316, "value": 0.04}, {"timeMs": 350, "value": 0}, {"timeMs": 380, "value": 0}
      ],
      "frequencyEnvelope": [
        {"timeMs": 0, "value": 0.275}, {"timeMs": 2, "value": 0.398},
        {"timeMs": 10, "value": 0.391}, {"timeMs": 16, "value": 0.335},
        {"timeMs": 160, "value": 0.199}, {"timeMs": 268, "value": 0.151},
        {"timeMs": 380, "value": 0.15}
      ],
      "transients": [{"timeMs": 0, "amplitude": 1, "frequency": 0.4}]
    }
  },
  "HeavyLanding": {
    "kind": "oneShot",
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 4, "value": 0.97}, {"timeMs": 36, "value": 0.97},
        {"timeMs": 54, "value": 0.909}, {"timeMs": 64, "value": 0.864},
        {"timeMs": 106, "value": 0.635}, {"timeMs": 132, "value": 0.515},
        {"timeMs": 142, "value": 0.481}, {"timeMs": 168, "value": 0.428},
        {"timeMs": 188, "value": 0.312}, {"timeMs": 196, "value": 0.284},
        {"timeMs": 202, "value": 0.289}, {"timeMs": 218, "value": 0.334},
        {"timeMs": 228, "value": 0.329}, {"timeMs": 248, "value": 0.345},
        {"timeMs": 252, "value": 0.338}, {"timeMs": 256, "value": 0.318},
        {"timeMs": 268, "value": 0.226}, {"timeMs": 274, "value": 0.191},
        {"timeMs": 302, "value": 0.142}, {"timeMs": 310, "value": 0.146},
        {"timeMs": 326, "value": 0.236}, {"timeMs": 332, "value": 0.25},
        {"timeMs": 338, "value": 0.24}, {"timeMs": 354, "value": 0.186},
        {"timeMs": 366, "value": 0.162}, {"timeMs": 380, "value": 0.114},
        {"timeMs": 388, "value": 0.097}, {"timeMs": 416, "value": 0.1},
        {"timeMs": 446, "value": 0.069}, {"timeMs": 470, "value": 0.068},
        {"timeMs": 496, "value": 0.033}, {"timeMs": 520, "value": 0.026},
        {"timeMs": 540, "value": 0}, {"timeMs": 560, "value": 0}
      ],
      "frequencyEnvelope": [
        {"timeMs": 0, "value": 0.225}, {"timeMs": 2, "value": 0.299},
        {"timeMs": 54, "value": 0.216}, {"timeMs": 172, "value": 0.157},
        {"timeMs": 560, "value": 0.15}
      ],
      "transients": [{"timeMs": 0, "amplitude": 1, "frequency": 0.35}]
    }
  },
  "CoinPickup": {
    "kind": "oneShot",
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 7, "value": 0.5}, {"timeMs": 52, "value": 0},
        {"timeMs": 70, "value": 0}, {"timeMs": 77, "value": 0.5}, {"timeMs": 122, "value": 0},
        {"timeMs": 170, "value": 0}
      ],
      "frequencyEnvelope": [
        {"timeMs": 0, "value": 0.8}, {"timeMs": 70, "value": 0.8}, {"timeMs": 71, "value": 0.95},
        {"timeMs": 170, "value": 0.95}
      ],
      "transients": [
        {"timeMs": 0, "amplitude": 0.8, "frequency": 0.9},
        {"timeMs": 70, "amplitude": 0.8, "frequency": 0.9}
      ]
    }
  },
  "Success": {
    "kind": "oneShot",
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 4, "value": 0.4}, {"timeMs": 6, "value": 0.5},
        {"timeMs": 54, "value": 0.5}, {"timeMs": 56, "value": 0.494},
        {"timeMs": 134, "value": 0.006}, {"timeMs": 140, "value": 0},
        {"timeMs": 144, "value": 0.472}, {"timeMs": 146, "value": 0.59},
        {"timeMs": 194, "value": 0.59}, {"timeMs": 196, "value": 0.583},
        {"timeMs": 274, "value": 0.007}, {"timeMs": 280, "value": 0},
        {"timeMs": 284, "value": 0.557}, {"timeMs": 286, "value": 0.696},
        {"timeMs": 334, "value": 0.696}, {"timeMs": 336, "value": 0.687},
        {"timeMs": 414, "value": 0.009}, {"timeMs": 416, "value": 0}, {"timeMs": 540, "value": 0}
      ],
      "frequencyEnvelope": [
        {"timeMs": 0, "value": 0.4}, {"timeMs": 140, "value": 0.4}, {"timeMs": 142, "value": 0.6},
        {"timeMs": 280, "value": 0.6}, {"timeMs": 282, "value": 0.8},
        {"timeMs": 540, "value": 0.8}
      ],
      "transients": [
        {"timeMs": 0, "amplitude": 0.75, "frequency": 0.7},
        {"timeMs": 140, "amplitude": 0.75, "frequency": 0.7},
        {"timeMs": 280, "amplitude": 0.75, "frequency": 0.7}
      ]
    }
  },
  "Failure": {
    "kind": "oneShot",
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 20, "value": 0.8}, {"timeMs": 220, "value": 0.8},
        {"timeMs": 700, "value": 0}, {"timeMs": 720, "value": 0}
      ],
      "frequencyEnvelope": [{"timeMs": 0, "value": 0.45}, {"timeMs": 720, "value": 0.051}]
    }
  },
  "Explosion": {
    "kind": "oneShot",
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 5, "value": 0.97}, {"timeMs": 90, "value": 0.968},
        {"timeMs": 105, "value": 0.937}, {"timeMs": 125, "value": 0.909},
        {"timeMs": 145, "value": 0.839}, {"timeMs": 150, "value": 0.832},
        {"timeMs": 170, "value": 0.815}, {"timeMs": 185, "value": 0.842},
        {"timeMs": 190, "value": 0.835}, {"timeMs": 205, "value": 0.748},
        {"timeMs": 230, "value": 0.677}, {"timeMs": 235, "value": 0.699},
        {"timeMs": 245, "value": 0.797}, {"timeMs": 250, "value": 0.818},
        {"timeMs": 255, "value": 0.804}, {"timeMs": 265, "value": 0.749},
        {"timeMs": 270, "value": 0.73}, {"timeMs": 275, "value": 0.735},
        {"timeMs": 290, "value": 0.81}, {"timeMs": 310, "value": 0.828},
        {"timeMs": 315, "value": 0.819}, {"timeMs": 320, "value": 0.765},
        {"timeMs": 325, "value": 0.689}, {"timeMs": 330, "value": 0.627},
        {"timeMs": 335, "value": 0.609}, {"timeMs": 340, "value": 0.633},
        {"timeMs": 350, "value": 0.714}, {"timeMs": 355, "value": 0.723},
        {"timeMs": 360, "value": 0.688}, {"timeMs": 370, "value": 0.572},
        {"timeMs": 375, "value": 0.542}, {"timeMs": 380, "value": 0.559},
        {"timeMs": 390, "value": 0.652}, {"timeMs": 395, "value": 0.676},
        {"timeMs": 400, "value": 0.665}, {"timeMs": 415, "value": 0.597},
        {"timeMs": 420, "value": 0.599}, {"timeMs": 435, "value": 0.701},
        {"timeMs": 440, "value": 0.696}, {"timeMs": 455, "value": 0.569},
        {"timeMs": 460, "value": 0.551}, {"timeMs": 465, "value": 0.495},
        {"timeMs": 475, "value": 0.332}, {"timeMs": 480, "value": 0.305},
        {"timeMs": 485, "value": 0.371}, {"timeMs": 495, "value": 0.615},
        {"timeMs": 500, "value": 0.666}, {"timeMs": 505, "value": 0.625},
        {"timeMs": 515, "value": 0.448}, {"timeMs": 520, "value": 0.396},
        {"timeMs": 525, "value": 0.419}, {"timeMs": 535, "value": 0.594},
        {"timeMs": 540, "value": 0.652}, {"timeMs": 545, "value": 0.647},
        {"timeMs": 560, "value": 0.567}, {"timeMs": 565, "value": 0.553},
        {"timeMs": 570, "value": 0.508}, {"timeMs": 580, "value": 0.4},
        {"timeMs": 585, "value": 0.387}, {"timeMs": 590, "value": 0.413},
        {"timeMs": 600, "value": 0.49}, {"timeMs": 605, "value": 0.498},
        {"timeMs": 610, "value": 0.447}, {"timeMs": 620, "value": 0.274},
        {"timeMs": 625, "value": 0.234}, {"timeMs": 630, "value": 0.244},
        {"timeMs": 640, "value": 0.299}, {"timeMs": 650, "value": 0.325},
        {"timeMs": 660, "value": 0.419}, {"timeMs": 665, "value": 0.45},
        {"timeMs": 670, "value": 0.427}, {"timeMs": 675, "value": 0.334},
        {"timeMs": 680, "value": 0.221}, {"timeMs": 685, "value": 0.138},
        {"timeMs": 690, "value": 0.123}, {"timeMs": 710, "value": 0.118},
        {"timeMs": 715, "value": 0.16}, {"timeMs": 725, "value": 0.283},
        {"timeMs": 735, "value": 0.327}, {"timeMs": 745, "value": 0.425},
        {"timeMs": 750, "value": 0.444}, {"timeMs": 755, "value": 0.425},
        {"timeMs": 765, "value": 0.347}, {"timeMs": 770, "value": 0.324},
        {"timeMs": 795, "value": 0.341}, {"timeMs": 810, "value": 0.367},
        {"timeMs": 815, "value": 0.362}, {"timeMs": 830, "value": 0.284},
        {"timeMs": 855, "value": 0.263}, {"timeMs": 860, "value": 0.226},
        {"timeMs": 870, "value": 0.101}, {"timeMs": 875, "value": 0.074},
        {"timeMs": 880, "value": 0.088}, {"timeMs": 890, "value": 0.154},
        {"timeMs": 895, "value": 0.171}, {"timeMs": 920, "value": 0.221},
        {"timeMs": 935, "value": 0.302}, {"timeMs": 940, "value": 0.297},
        {"timeMs": 955, "value": 0.171}, {"timeMs": 960, "value": 0.161},
        {"timeMs": 1005, "value": 0.172}, {"timeMs": 1025, "value": 0.188},
        {"timeMs": 1040, "value": 0.228}, {"timeMs": 1060, "value": 0.237},
        {"timeMs": 1065, "value": 0.234}, {"timeMs": 1080, "value": 0.185},
        {"timeMs": 1085, "value": 0.179}, {"timeMs": 1100, "value": 0.115},
        {"timeMs": 1105, "value": 0.107}, {"timeMs": 1110, "value": 0.118},
        {"timeMs": 1120, "value": 0.159}, {"timeMs": 1125, "value": 0.167},
        {"timeMs": 1145, "value": 0.159}, {"timeMs": 1165, "value": 0.108},
        {"timeMs": 1170, "value": 0.111}, {"timeMs": 1185, "value": 0.185},
        {"timeMs": 1190, "value": 0.185}, {"timeMs": 1225, "value": 0.126},
        {"timeMs": 1245, "value": 0.109}, {"timeMs": 1255, "value": 0.109},
        {"timeMs": 1270, "value": 0.131}, {"timeMs": 1275, "value": 0.126},
        {"timeMs": 1295, "value": 0.09}, {"timeMs": 1310, "value": 0.02},
        {"timeMs": 1315, "value": 0.016}, {"timeMs": 1335, "value": 0.016},
        {"timeMs": 1350, "value": 0.046}, {"timeMs": 1375, "value": 0.06},
        {"timeMs": 1395, "value": 0.023}, {"timeMs": 1415, "value": 0.025},
        {"timeMs": 1435, "value": 0.011}, {"timeMs": 1500, "value": 0}
      ],
      "frequencyEnvelope": [
        {"timeMs": 0, "value": 0.375}, {"timeMs": 5, "value": 0.548},
        {"timeMs": 30, "value": 0.535}, {"timeMs": 45, "value": 0.457},
        {"timeMs": 65, "value": 0.478}, {"timeMs": 85, "value": 0.39},
        {"timeMs": 145, "value": 0.426}, {"timeMs": 190, "value": 0.358},
        {"timeMs": 230, "value": 0.395}, {"timeMs": 250, "value": 0.316},
        {"timeMs": 270, "value": 0.326}, {"timeMs": 315, "value": 0.282},
        {"timeMs": 330, "value": 0.31}, {"timeMs": 355, "value": 0.277},
        {"timeMs": 375, "value": 0.298}, {"timeMs": 440, "value": 0.245},
        {"timeMs": 480, "value": 0.287}, {"timeMs": 500, "value": 0.229},
        {"timeMs": 875, "value": 0.189}, {"timeMs": 1500, "value": 0.2}
      ],
      "transients": [
        {"timeMs": 0, "amplitude": 1, "frequency": 0.5},
        {"timeMs": 45, "amplitude": 1, "frequency": 0.5},
        {"timeMs": 120, "amplitude": 1, "frequency": 0.5}
      ]
    }
  },
  "ChargeUp": {
    "kind": "oneShot",
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 1350, "value": 0.85},
        {"timeMs": 1410, "value": 0.85}, {"timeMs": 1490, "value": 0},
        {"timeMs": 1500, "value": 0}
      ],
      "frequencyEnvelope": [{"timeMs": 0, "value": 0.1}, {"timeMs": 1500, "value": 0.947}],
      "transients": [
        {"timeMs": 200, "amplitude": 0.45, "frequency": 0.65},
        {"timeMs": 365, "amplitude": 0.51, "frequency": 0.65},
        {"timeMs": 518, "amplitude": 0.57, "frequency": 0.65},
        {"timeMs": 658, "amplitude": 0.63, "frequency": 0.65},
        {"timeMs": 786, "amplitude": 0.69, "frequency": 0.65},
        {"timeMs": 901, "amplitude": 0.75, "frequency": 0.65},
        {"timeMs": 1004, "amplitude": 0.81, "frequency": 0.65},
        {"timeMs": 1095, "amplitude": 0.87, "frequency": 0.65},
        {"timeMs": 1174, "amplitude": 0.93, "frequency": 0.65}
      ]
    }
  },
  "Heartbeat": {
    "kind": "loop",
    "drive": {"by": "Heart rate", "rateAtFull": 2.7, "strengthAtZero": 0.7},
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 10, "value": 0.85}, {"timeMs": 50, "value": 0.85},
        {"timeMs": 150, "value": 0}, {"timeMs": 180, "value": 0}, {"timeMs": 190, "value": 0.595},
        {"timeMs": 230, "value": 0.595}, {"timeMs": 330, "value": 0}, {"timeMs": 900, "value": 0}
      ],
      "frequencyEnvelope": [{"timeMs": 0, "value": 0.18}, {"timeMs": 900, "value": 0.18}]
    }
  },
  "EngineIdle": {
    "kind": "loop",
    "drive": {"by": "Speed", "rateAtFull": 3, "strengthAtZero": 0.55},
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0.439}, {"timeMs": 10, "value": 0.637},
        {"timeMs": 34, "value": 0.644}, {"timeMs": 62, "value": 0.587},
        {"timeMs": 76, "value": 0.62}, {"timeMs": 80, "value": 0.621},
        {"timeMs": 86, "value": 0.591}, {"timeMs": 96, "value": 0.509},
        {"timeMs": 104, "value": 0.467}, {"timeMs": 116, "value": 0.323},
        {"timeMs": 120, "value": 0.296}, {"timeMs": 124, "value": 0.312},
        {"timeMs": 134, "value": 0.413}, {"timeMs": 138, "value": 0.441},
        {"timeMs": 150, "value": 0.458}, {"timeMs": 160, "value": 0.656},
        {"timeMs": 202, "value": 0.582}, {"timeMs": 206, "value": 0.59},
        {"timeMs": 216, "value": 0.633}, {"timeMs": 220, "value": 0.636},
        {"timeMs": 224, "value": 0.617}, {"timeMs": 236, "value": 0.499},
        {"timeMs": 240, "value": 0.478}, {"timeMs": 246, "value": 0.48},
        {"timeMs": 258, "value": 0.513}, {"timeMs": 270, "value": 0.493},
        {"timeMs": 280, "value": 0.495}, {"timeMs": 284, "value": 0.477},
        {"timeMs": 296, "value": 0.341}, {"timeMs": 300, "value": 0.323},
        {"timeMs": 310, "value": 0.562}, {"timeMs": 332, "value": 0.572},
        {"timeMs": 344, "value": 0.553}, {"timeMs": 358, "value": 0.544},
        {"timeMs": 382, "value": 0.486}, {"timeMs": 396, "value": 0.506},
        {"timeMs": 400, "value": 0.504}, {"timeMs": 404, "value": 0.481},
        {"timeMs": 416, "value": 0.338}, {"timeMs": 420, "value": 0.312},
        {"timeMs": 424, "value": 0.328}, {"timeMs": 434, "value": 0.434},
        {"timeMs": 438, "value": 0.463}, {"timeMs": 450, "value": 0.464},
        {"timeMs": 460, "value": 0.649}, {"timeMs": 482, "value": 0.613},
        {"timeMs": 486, "value": 0.622}, {"timeMs": 498, "value": 0.672},
        {"timeMs": 542, "value": 0.572}, {"timeMs": 546, "value": 0.539},
        {"timeMs": 556, "value": 0.423}, {"timeMs": 560, "value": 0.399},
        {"timeMs": 566, "value": 0.406}, {"timeMs": 576, "value": 0.465},
        {"timeMs": 580, "value": 0.476}, {"timeMs": 584, "value": 0.463},
        {"timeMs": 596, "value": 0.366}, {"timeMs": 600, "value": 0.353}
      ],
      "frequencyEnvelope": [
        {"timeMs": 0, "value": 0.3}, {"timeMs": 10, "value": 0.278}, {"timeMs": 150, "value": 0.3},
        {"timeMs": 180, "value": 0.277}, {"timeMs": 300, "value": 0.3},
        {"timeMs": 310, "value": 0.274}, {"timeMs": 600, "value": 0.3}
      ]
    }
  },
  "Rain": {
    "kind": "loop",
    "drive": {"by": "Downpour", "rateAtFull": 2, "strengthAtZero": 0.5},
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0.107}, {"timeMs": 55, "value": 0.088},
        {"timeMs": 125, "value": 0.086}, {"timeMs": 245, "value": 0.114},
        {"timeMs": 436, "value": 0.111}, {"timeMs": 500, "value": 0.11},
        {"timeMs": 565, "value": 0.078}, {"timeMs": 620, "value": 0.109},
        {"timeMs": 690, "value": 0.082}, {"timeMs": 815, "value": 0.112},
        {"timeMs": 938, "value": 0.107}, {"timeMs": 1000, "value": 0.104},
        {"timeMs": 1070, "value": 0.091}, {"timeMs": 1125, "value": 0.119},
        {"timeMs": 1180, "value": 0.076}, {"timeMs": 1200, "value": 0.078}
      ],
      "frequencyEnvelope": [{"timeMs": 0, "value": 0.7}, {"timeMs": 1200, "value": 0.7}],
      "transients": [
        {"timeMs": 32, "amplitude": 0.201, "frequency": 0.85},
        {"timeMs": 120, "amplitude": 0.208, "frequency": 0.85},
        {"timeMs": 166, "amplitude": 0.254, "frequency": 0.85},
        {"timeMs": 274, "amplitude": 0.354, "frequency": 0.85},
        {"timeMs": 321, "amplitude": 0.313, "frequency": 0.85},
        {"timeMs": 436, "amplitude": 0.392, "frequency": 0.85},
        {"timeMs": 526, "amplitude": 0.228, "frequency": 0.85},
        {"timeMs": 591, "amplitude": 0.298, "frequency": 0.85},
        {"timeMs": 703, "amplitude": 0.361, "frequency": 0.85},
        {"timeMs": 740, "amplitude": 0.389, "frequency": 0.85},
        {"timeMs": 858, "amplitude": 0.208, "frequency": 0.85},
        {"timeMs": 938, "amplitude": 0.274, "frequency": 0.85},
        {"timeMs": 1015, "amplitude": 0.245, "frequency": 0.85},
        {"timeMs": 1054, "amplitude": 0.296, "frequency": 0.85}
      ]
    }
  },
  "Warning": {
    "kind": "loop",
    "drive": {"by": "Urgency", "rateAtFull": 2.5, "strengthAtZero": 0.6},
    "clip": {
      "amplitudeEnvelope": [
        {"timeMs": 0, "value": 0}, {"timeMs": 2, "value": 0.533}, {"timeMs": 4, "value": 0.8},
        {"timeMs": 62, "value": 0.8}, {"timeMs": 64, "value": 0.773},
        {"timeMs": 92, "value": 0.027}, {"timeMs": 94, "value": 0}, {"timeMs": 150, "value": 0},
        {"timeMs": 152, "value": 0.533}, {"timeMs": 154, "value": 0.8},
        {"timeMs": 212, "value": 0.8}, {"timeMs": 214, "value": 0.773},
        {"timeMs": 242, "value": 0.027}, {"timeMs": 244, "value": 0}, {"timeMs": 800, "value": 0}
      ],
      "frequencyEnvelope": [{"timeMs": 0, "value": 0.7}, {"timeMs": 800, "value": 0.7}]
    }
  }
} as const;

export type HapticName = keyof typeof HAPTIC_LIBRARY;

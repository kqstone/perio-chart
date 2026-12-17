export interface ToothSideSvg {
  /** Closed outer contour path (cubic Bezier segments). */
  outline: string;
  /** Paths drawn behind the main outline (e.g. palatal root in buccal view, buccal roots in palatal view). */
  behindPaths: string[];
  /** Paths drawn on top of the main outline (e.g. flat CEJ line, palatal cingulum/fossa, grooves). */
  frontPaths: string[];
  /** Y coordinate of the CEJ / 0mm gingival baseline in viewBox (0 0 60 110). */
  cejY: number;
  /** Total cubic Bezier ('C') segments across outline + behindPaths + frontPaths. */
  bezierCount: number;
}

export interface ToothSvgSpec {
  fdi: number;
  name: string;
  buccal: ToothSideSvg;
  lingual: ToothSideSvg;
}

export const TOOTH_SVG_VIEWBOX = '0 0 60 110';

/**
 * Returns a balanced per-tooth viewBox that preserves natural anatomical width
 * proportions (molars widest, upper lateral incisors and lower anterior teeth
 * narrower) without creating excessive gaps inside fixed-width columns.
 */
export function getToothSvgViewBox(fdi: number): string {
  const num = fdi % 10;
  if (num >= 6) return '11 3 38 104';
  if (fdi === 11 || fdi === 21) return '14 3 32 104';
  if (fdi === 12 || fdi === 22) return '15 3 30 104';
  if (fdi === 31 || fdi === 32 || fdi === 41 || fdi === 42) return '17.5 3 25 104';
  return '14.5 3 31 104';
}

/** Count cubic Bezier ('C') commands in an SVG path string. */
export function countCubicBeziers(path: string): number {
  const matches = path.match(/\bC\b/g);
  return matches ? matches.length : 0;
}

/** Mirror an SVG path horizontally around x = width / 2 (default width = 60). */
function mirrorPathX(d: string, width = 60): string {
  return d
    .replace(/([MLCZ])\s*([^MLCZ]*)/gi, (_, cmd: string, args: string) => {
      const upper = cmd.toUpperCase();
      if (upper === 'Z') return 'Z';
      const nums = args.trim().split(/[\s,]+/).filter(Boolean).map(Number);
      const mirrored: string[] = [];
      for (let i = 0; i < nums.length; i += 2) {
        const x = Number((width - nums[i]).toFixed(2));
        const y = nums[i + 1];
        mirrored.push(`${x} ${y}`);
      }
      return `${upper} ${mirrored.join(', ')} `;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function mirrorSide(side: ToothSideSvg): ToothSideSvg {
  return {
    outline: mirrorPathX(side.outline),
    behindPaths: side.behindPaths.map((p) => mirrorPathX(p)),
    frontPaths: side.frontPaths.map((p) => mirrorPathX(p)),
    cejY: side.cejY,
    bezierCount: side.bezierCount,
  };
}

function mirrorTooth(fdi: number, name: string, source: ToothSvgSpec): ToothSvgSpec {
  return {
    fdi,
    name,
    buccal: mirrorSide(source.buccal),
    lingual: mirrorSide(source.lingual),
  };
}

/**
 * Right-side canonical tooth SVG specifications (Q1: 18-11, Q4: 48-41).
 * ViewBox: 0 0 60 110
 * Right quadrants (18-11, 48-41): Left (x < 30) = Distal, Right (x > 30) = Mesial.
 * - Upper Buccal: Roots UP (y < cejY), Crown DOWN (y > cejY), cejY = 62.
 * - Upper Lingual/Palatal: Crown UP (y < cejY), Roots DOWN (y > cejY), cejY = 48.
 * - Lower Lingual: Roots UP (y < cejY), Crown DOWN (y > cejY), cejY = 62.
 * - Lower Buccal: Crown UP (y < cejY), Roots DOWN (y > cejY), cejY = 48.
 * All views use 6-15 cubic Bezier segments and a flat horizontal CEJ baseline.
 */
const RIGHT_QUADRANT_SPECS: Record<number, ToothSvgSpec> = {
  // ─── Upper Right (Q1: 18 -> 11) ───────────────────────────────────────────
  18: {
    fdi: 18,
    name: '上颌右侧第三磨牙 (Upper Right Third Molar)',
    buccal: {
      cejY: 62,
      outline: [
        'M 21 20',
        'C 19 30, 19 46, 17 62',
        'C 14 70, 14 81, 20 88',
        'C 23 90, 27 89, 30 85',
        'C 33 89, 37 90, 40 88',
        'C 46 81, 46 70, 43 62',
        'C 42 46, 41 30, 38 19',
        'C 36 17, 33 34, 30 47',
        'C 27 34, 23 18, 21 20',
        'Z',
      ].join(' '),
      behindPaths: [
        'M 25 42 C 27 25, 29 16, 30 16 C 31 16, 33 25, 35 42',
      ],
      frontPaths: [
        'M 17 62 L 43 62',
        'M 30 85 C 30 79, 30 73, 30 68',
      ],
      bezierCount: 11,
    },
    lingual: {
      cejY: 48,
      outline: [
        'M 17 48',
        'C 14 39, 15 26, 20 21',
        'C 23 19, 27 21, 30 23',
        'C 33 21, 37 19, 40 21',
        'C 45 26, 46 39, 43 48',
        'C 40 60, 37 78, 34 88',
        'C 32 94, 28 94, 26 88',
        'C 23 78, 20 60, 17 48',
        'Z',
      ].join(' '),
      behindPaths: [
        'M 18 52 C 17 66, 17 80, 21 86',
        'M 42 52 C 43 66, 43 80, 39 86',
      ],
      frontPaths: [
        'M 17 48 L 43 48',
        'M 30 23 C 30 29, 30 35, 30 40',
      ],
      bezierCount: 10,
    },
  },
  17: {
    fdi: 17,
    name: '上颌右侧第二磨牙 (Upper Right Second Molar)',
    buccal: {
      cejY: 62,
      outline: [
        'M 18 16',
        'C 16 27, 17 46, 16 62',
        'C 13 70, 12 82, 18 89',
        'C 21 92, 25 90, 29 86',
        'C 34 90, 38 92, 42 89',
        'C 48 82, 47 70, 44 62',
        'C 43 46, 44 27, 41 15',
        'C 38 13, 34 33, 30 46',
        'C 26 33, 21 14, 18 16',
        'Z',
      ].join(' '),
      behindPaths: [
        'M 24 41 C 26 22, 28 11, 30 11 C 32 11, 34 22, 36 41',
      ],
      frontPaths: [
        'M 16 62 L 44 62',
        'M 29 86 C 29 79, 29 73, 29 68',
      ],
      bezierCount: 11,
    },
    lingual: {
      cejY: 48,
      outline: [
        'M 16 48',
        'C 12 39, 13 25, 19 19',
        'C 22 17, 26 19, 29 22',
        'C 33 19, 37 16, 42 19',
        'C 47 25, 48 39, 44 48',
        'C 42 61, 39 78, 35 90',
        'C 33 97, 27 97, 25 90',
        'C 21 78, 18 61, 16 48',
        'Z',
      ].join(' '),
      behindPaths: [
        'M 17 52 C 15 68, 15 84, 18 90 C 19 92, 21 89, 22 85',
        'M 43 52 C 45 68, 45 84, 42 90 C 41 92, 39 89, 38 85',
      ],
      frontPaths: [
        'M 16 48 L 44 48',
        'M 29 22 C 29 29, 29 35, 29 40',
      ],
      bezierCount: 12,
    },
  },
  16: {
    fdi: 16,
    name: '上颌右侧第一磨牙 (Upper Right First Molar)',
    buccal: {
      cejY: 62,
      outline: [
        'M 16 13',
        'C 14 23, 15 36, 15 48',
        'C 15 54, 15 58, 14 62',
        'C 11 70, 10 82, 16 90',
        'C 19 93, 24 92, 29 87',
        'C 34 92, 39 93, 43 90',
        'C 49 82, 49 70, 46 62',
        'C 45 56, 46 42, 45 28',
        'C 44 19, 43 13, 41 12',
        'C 38 11, 34 32, 30 46',
        'C 26 32, 20 11, 16 13',
        'Z',
      ].join(' '),
      behindPaths: [
        'M 23 40 C 25 22, 27 9, 30 9 C 33 9, 35 22, 37 40',
      ],
      frontPaths: [
        'M 14 62 L 46 62',
        'M 29 87 C 29 80, 29 74, 29 69',
        'M 26 53 C 29 49, 31 49, 34 53',
      ],
      bezierCount: 14,
    },
    lingual: {
      cejY: 48,
      outline: [
        'M 14 48',
        'C 10 38, 11 24, 17 18',
        'C 21 15, 25 18, 28 21',
        'C 32 18, 37 14, 43 18',
        'C 49 24, 49 38, 46 48',
        'C 44 60, 41 76, 37 89',
        'C 34 97, 32 100, 30 100',
        'C 28 100, 26 97, 23 89',
        'C 19 76, 16 60, 14 48',
        'Z',
      ].join(' '),
      behindPaths: [
        'M 15 52 C 13 68, 13 84, 16 92 C 17 94, 19 91, 21 86',
        'M 45 52 C 47 68, 47 85, 44 93 C 43 95, 41 92, 39 87',
      ],
      frontPaths: [
        'M 14 48 L 46 48',
        'M 28 21 C 28 28, 28 34, 29 39',
      ],
      bezierCount: 13,
    },
  },
  15: {
    fdi: 15,
    name: '上颌右侧第二前磨牙 (Upper Right Second Premolar)',
    buccal: {
      cejY: 62,
      outline: [
        'M 28 13',
        'C 25 25, 23 44, 21 62',
        'C 18 71, 18 81, 22 88',
        'C 25 91, 28 93, 30 93',
        'C 33 93, 36 91, 39 88',
        'C 42 81, 42 71, 39 62',
        'C 37 44, 35 25, 31 13',
        'C 30 11, 29 11, 28 13',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 21 62 L 39 62',
        'M 30 92 C 30 84, 30 76, 30 69',
      ],
      bezierCount: 8,
    },
    lingual: {
      cejY: 48,
      outline: [
        'M 21 48',
        'C 18 39, 18 28, 22 21',
        'C 25 18, 28 17, 30 17',
        'C 33 17, 36 18, 39 21',
        'C 42 28, 42 39, 39 48',
        'C 37 66, 35 84, 31 96',
        'C 30 98, 29 98, 28 96',
        'C 25 84, 23 66, 21 48',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 21 48 L 39 48',
        'M 23 23 C 25 32, 35 32, 37 23',
      ],
      bezierCount: 8,
    },
  },
  14: {
    fdi: 14,
    name: '上颌右侧第一前磨牙 (Upper Right First Premolar)',
    buccal: {
      cejY: 62,
      outline: [
        'M 27 14',
        'C 24 26, 22 44, 20 62',
        'C 17 71, 17 81, 21 88',
        'C 24 92, 28 94, 30 94',
        'C 33 94, 36 92, 39 88',
        'C 43 81, 43 71, 40 62',
        'C 38 44, 36 26, 33 14',
        'C 31 12, 30 22, 30 27',
        'C 29 22, 28 12, 27 14',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 20 62 L 40 62',
        'M 30 93 C 30 84, 30 76, 30 69',
      ],
      bezierCount: 9,
    },
    lingual: {
      cejY: 48,
      outline: [
        'M 20 48',
        'C 17 39, 18 28, 22 21',
        'C 25 17, 28 16, 30 16',
        'C 33 16, 36 17, 39 21',
        'C 42 28, 43 39, 40 48',
        'C 38 66, 36 84, 33 95',
        'C 31 97, 30 88, 30 83',
        'C 29 88, 28 97, 27 95',
        'C 24 84, 22 66, 20 48',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 20 48 L 40 48',
        'M 22 23 C 25 33, 35 33, 38 23',
      ],
      bezierCount: 9,
    },
  },
  13: {
    fdi: 13,
    name: '上颌右侧尖牙 (Upper Right Canine)',
    buccal: {
      cejY: 62,
      outline: [
        'M 28 9',
        'C 24 23, 21 43, 19 62',
        'C 17 72, 16 82, 20 89',
        'C 23 93, 27 96, 31 96',
        'C 35 96, 38 92, 41 88',
        'C 43 81, 43 71, 41 62',
        'C 39 43, 36 23, 32 9',
        'C 31 7, 29 7, 28 9',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 19 62 L 41 62',
        'M 31 95 C 31 85, 30 76, 30 68',
      ],
      bezierCount: 8,
    },
    lingual: {
      cejY: 48,
      outline: [
        'M 19 48',
        'C 17 38, 17 28, 20 21',
        'C 23 17, 27 14, 31 14',
        'C 35 14, 38 18, 41 22',
        'C 43 29, 43 39, 41 48',
        'C 39 67, 36 87, 32 100',
        'C 31 102, 29 102, 28 100',
        'C 24 87, 21 67, 19 48',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 19 48 L 41 48',
        'M 21 23 C 22 35, 25 42, 30 43 C 35 42, 38 35, 39 23',
        'M 30 15 C 30 25, 30 35, 30 42',
      ],
      bezierCount: 10,
    },
  },
  12: {
    fdi: 12,
    name: '上颌右侧侧切牙 (Upper Right Lateral Incisor)',
    buccal: {
      cejY: 62,
      outline: [
        'M 27 14',
        'C 24 26, 22 44, 21 62',
        'C 19 71, 18 81, 20 89',
        'C 22 93, 25 94, 29 94',
        'C 34 94, 38 94, 40 91',
        'C 41 83, 41 72, 39 62',
        'C 38 44, 35 26, 30 14',
        'C 29 12, 28 12, 27 14',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 21 62 L 39 62',
      ],
      bezierCount: 7,
    },
    lingual: {
      cejY: 48,
      outline: [
        'M 21 48',
        'C 19 39, 18 29, 20 21',
        'C 22 17, 25 16, 29 16',
        'C 34 16, 38 16, 40 19',
        'C 41 27, 41 38, 39 48',
        'C 38 66, 35 84, 30 96',
        'C 29 98, 28 98, 27 96',
        'C 24 84, 22 66, 21 48',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 21 48 L 39 48',
        'M 22 21 C 22 33, 25 41, 30 43 C 35 41, 38 33, 38 21',
        'M 25 42 C 28 39, 32 39, 35 42',
      ],
      bezierCount: 10,
    },
  },
  11: {
    fdi: 11,
    name: '上颌右侧中切牙 (Upper Right Central Incisor)',
    buccal: {
      cejY: 62,
      outline: [
        'M 29 12',
        'C 25 22, 22 36, 20 50',
        'C 19 55, 19 59, 19 62',
        'C 17 70, 16 80, 17 89',
        'C 18 93, 20 94, 24 95',
        'C 30 95, 37 95, 42 93',
        'C 43 84, 43 72, 41 62',
        'C 40 46, 37 26, 32 13',
        'C 31 11, 30 11, 29 12',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 19 62 L 41 62',
      ],
      bezierCount: 8,
    },
    lingual: {
      cejY: 48,
      outline: [
        'M 19 48',
        'C 17 38, 16 27, 17 19',
        'C 18 15, 20 14, 24 14',
        'C 30 14, 37 14, 42 16',
        'C 43 25, 43 37, 41 48',
        'C 40 62, 37 80, 32 96',
        'C 31 99, 30 99, 29 96',
        'C 25 82, 22 64, 20 52',
        'C 19 50, 19 49, 19 48',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 19 48 L 41 48',
        'M 20 19 C 20 31, 22 39, 25 43 C 28 45, 32 45, 35 43 C 38 39, 40 31, 40 19',
        'M 25 43 C 28 40, 32 40, 35 43',
      ],
      bezierCount: 12,
    },
  },

  // ─── Lower Right (Q4: 48 -> 41) ───────────────────────────────────────────
  // Lower Lingual: Roots UP (y < 62), Crown DOWN (y > 62), cejY = 62
  // Lower Buccal: Crown UP (y < 48), Roots DOWN (y > 48), cejY = 48
  48: {
    fdi: 48,
    name: '下颌右侧第三磨牙 (Lower Right Third Molar)',
    lingual: {
      cejY: 62,
      outline: [
        'M 18 22',
        'C 17 34, 17 48, 16 62',
        'C 13 70, 13 81, 19 88',
        'C 23 91, 27 89, 30 85',
        'C 33 89, 37 91, 41 88',
        'C 47 81, 47 70, 44 62',
        'C 43 48, 43 32, 39 20',
        'C 36 18, 33 34, 30 47',
        'C 26 35, 21 20, 18 22',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 16 62 L 44 62',
        'M 30 85 C 30 79, 30 73, 30 68',
      ],
      bezierCount: 9,
    },
    buccal: {
      cejY: 48,
      outline: [
        'M 16 48',
        'C 13 40, 13 29, 19 22',
        'C 23 19, 27 21, 30 25',
        'C 33 21, 37 19, 41 22',
        'C 47 29, 47 40, 44 48',
        'C 43 62, 43 78, 39 90',
        'C 36 92, 33 76, 30 63',
        'C 26 75, 21 90, 18 88',
        'C 17 76, 17 62, 16 48',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 16 48 L 44 48',
        'M 30 25 C 30 31, 30 37, 30 42',
      ],
      bezierCount: 9,
    },
  },
  47: {
    fdi: 47,
    name: '下颌右侧第二磨牙 (Lower Right Second Molar)',
    lingual: {
      cejY: 62,
      outline: [
        'M 16 17',
        'C 15 30, 15 46, 15 62',
        'C 12 70, 12 82, 18 89',
        'C 22 92, 26 90, 30 86',
        'C 34 90, 38 92, 42 89',
        'C 48 82, 48 70, 45 62',
        'C 45 46, 45 28, 41 16',
        'C 38 14, 34 33, 30 46',
        'C 26 33, 20 15, 16 17',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 15 62 L 45 62',
        'M 30 86 C 30 79, 30 73, 30 68',
      ],
      bezierCount: 9,
    },
    buccal: {
      cejY: 48,
      outline: [
        'M 15 48',
        'C 12 40, 12 28, 18 21',
        'C 22 18, 26 20, 30 24',
        'C 34 20, 38 18, 42 21',
        'C 48 28, 48 40, 45 48',
        'C 45 64, 45 82, 41 94',
        'C 38 96, 34 77, 30 64',
        'C 26 77, 20 95, 16 93',
        'C 15 80, 15 64, 15 48',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 15 48 L 45 48',
        'M 30 24 C 30 31, 30 37, 30 42',
      ],
      bezierCount: 9,
    },
  },
  46: {
    fdi: 46,
    name: '下颌右侧第一磨牙 (Lower Right First Molar)',
    lingual: {
      cejY: 62,
      outline: [
        'M 15 15',
        'C 13 28, 14 46, 13 62',
        'C 10 70, 10 83, 16 90',
        'C 20 93, 25 91, 30 86',
        'C 35 91, 40 93, 44 90',
        'C 50 83, 50 70, 47 62',
        'C 47 46, 47 26, 43 13',
        'C 40 11, 35 32, 30 46',
        'C 25 32, 19 13, 15 15',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 13 62 L 47 62',
        'M 30 86 C 30 79, 30 73, 30 68',
        'M 26 52 C 29 48, 31 48, 34 52',
      ],
      bezierCount: 10,
    },
    buccal: {
      cejY: 48,
      outline: [
        'M 13 48',
        'C 10 40, 10 27, 16 20',
        'C 19 17, 22 19, 25 22',
        'C 29 18, 34 18, 37 22',
        'C 40 18, 43 17, 46 20',
        'C 50 27, 50 40, 47 48',
        'C 47 64, 47 84, 43 97',
        'C 40 99, 35 78, 30 64',
        'C 25 78, 19 97, 15 95',
        'C 14 82, 13 64, 13 48',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 13 48 L 47 48',
        'M 25 22 C 25 29, 25 35, 25 40',
        'M 37 22 C 37 29, 37 35, 37 40',
        'M 26 58 C 29 62, 31 62, 34 58',
      ],
      bezierCount: 12,
    },
  },
  45: {
    fdi: 45,
    name: '下颌右侧第二前磨牙 (Lower Right Second Premolar)',
    lingual: {
      cejY: 62,
      outline: [
        'M 28 15',
        'C 24 27, 22 44, 21 62',
        'C 18 71, 18 81, 22 88',
        'C 25 91, 28 92, 30 92',
        'C 33 92, 36 91, 39 88',
        'C 42 81, 42 71, 39 62',
        'C 38 44, 35 27, 31 15',
        'C 30 13, 29 13, 28 15',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 21 62 L 39 62',
        'M 23 86 C 26 78, 34 78, 37 86',
      ],
      bezierCount: 8,
    },
    buccal: {
      cejY: 48,
      outline: [
        'M 21 48',
        'C 18 39, 18 28, 22 21',
        'C 25 17, 28 16, 30 16',
        'C 33 16, 36 17, 39 21',
        'C 42 28, 42 39, 39 48',
        'C 38 66, 35 83, 31 95',
        'C 30 97, 29 97, 28 95',
        'C 24 83, 22 66, 21 48',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 21 48 L 39 48',
        'M 30 17 C 30 25, 30 33, 30 41',
      ],
      bezierCount: 8,
    },
  },
  44: {
    fdi: 44,
    name: '下颌右侧第一前磨牙 (Lower Right First Premolar)',
    lingual: {
      cejY: 62,
      outline: [
        'M 28 16',
        'C 24 28, 22 45, 22 62',
        'C 19 71, 19 81, 23 88',
        'C 26 91, 28 92, 30 92',
        'C 32 92, 35 91, 38 88',
        'C 41 81, 41 71, 38 62',
        'C 38 45, 35 28, 31 16',
        'C 30 14, 29 14, 28 16',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 22 62 L 38 62',
        'M 24 86 C 27 79, 33 79, 36 86',
      ],
      bezierCount: 8,
    },
    buccal: {
      cejY: 48,
      outline: [
        'M 22 48',
        'C 19 39, 19 28, 23 21',
        'C 26 17, 28 15, 30 15',
        'C 33 15, 35 17, 38 21',
        'C 41 28, 41 39, 38 48',
        'C 38 65, 35 82, 31 94',
        'C 30 96, 29 96, 28 94',
        'C 24 82, 22 65, 22 48',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 22 48 L 38 48',
        'M 30 16 C 30 25, 30 33, 30 41',
      ],
      bezierCount: 8,
    },
  },
  43: {
    fdi: 43,
    name: '下颌右侧尖牙 (Lower Right Canine)',
    lingual: {
      cejY: 62,
      outline: [
        'M 28 11',
        'C 25 25, 22 44, 21 62',
        'C 19 72, 19 82, 22 89',
        'C 25 93, 28 95, 31 95',
        'C 34 95, 37 92, 39 88',
        'C 41 81, 41 71, 39 62',
        'C 38 44, 35 25, 32 11',
        'C 31 9, 29 9, 28 11',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 21 62 L 39 62',
        'M 23 87 C 24 75, 26 68, 30 67 C 34 68, 36 75, 37 87',
      ],
      bezierCount: 9,
    },
    buccal: {
      cejY: 48,
      outline: [
        'M 21 48',
        'C 19 39, 19 29, 22 22',
        'C 25 18, 28 15, 31 15',
        'C 34 15, 37 18, 39 22',
        'C 41 29, 41 39, 39 48',
        'C 38 66, 35 85, 32 99',
        'C 31 101, 29 101, 28 99',
        'C 25 85, 22 66, 21 48',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 21 48 L 39 48',
        'M 31 16 C 31 26, 30 34, 30 42',
      ],
      bezierCount: 8,
    },
  },
  42: {
    fdi: 42,
    name: '下颌右侧侧切牙 (Lower Right Lateral Incisor)',
    lingual: {
      cejY: 62,
      outline: [
        'M 28 15',
        'C 25 28, 24 45, 23 62',
        'C 21 71, 20 82, 22 90',
        'C 25 93, 35 93, 38 91',
        'C 39 83, 39 72, 37 62',
        'C 36 45, 34 28, 31 15',
        'C 30 13, 29 13, 28 15',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 23 62 L 37 62',
        'M 24 88 C 25 77, 27 69, 30 68 C 33 69, 35 77, 36 88',
      ],
      bezierCount: 8,
    },
    buccal: {
      cejY: 48,
      outline: [
        'M 23 48',
        'C 21 39, 20 28, 22 20',
        'C 25 17, 35 17, 38 19',
        'C 39 27, 39 38, 37 48',
        'C 36 65, 34 82, 31 95',
        'C 30 97, 29 97, 28 95',
        'C 25 82, 24 65, 23 48',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 23 48 L 37 48',
      ],
      bezierCount: 6,
    },
  },
  41: {
    fdi: 41,
    name: '下颌右侧中切牙 (Lower Right Central Incisor)',
    lingual: {
      cejY: 62,
      outline: [
        'M 29 16',
        'C 26 29, 25 46, 24 62',
        'C 22 72, 22 83, 23 91',
        'C 26 93, 34 93, 37 91',
        'C 38 83, 38 72, 36 62',
        'C 35 46, 34 29, 31 16',
        'C 30 14, 29 14, 29 16',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 24 62 L 36 62',
        'M 25 88 C 26 78, 27 70, 30 69 C 33 70, 34 78, 35 88',
      ],
      bezierCount: 8,
    },
    buccal: {
      cejY: 48,
      outline: [
        'M 24 48',
        'C 22 38, 22 27, 23 19',
        'C 26 17, 34 17, 37 19',
        'C 38 27, 38 38, 36 48',
        'C 35 64, 34 81, 31 94',
        'C 30 96, 29 96, 29 94',
        'C 26 81, 25 64, 24 48',
        'Z',
      ].join(' '),
      behindPaths: [],
      frontPaths: [
        'M 24 48 L 36 48',
      ],
      bezierCount: 6,
    },
  },
};

export const TOOTH_SVG_SPECS: Record<number, ToothSvgSpec> = {
  ...RIGHT_QUADRANT_SPECS,
  // ─── Upper Left (Q2: 21 -> 28, horizontal mirror of Q1) ──────────────────
  21: mirrorTooth(21, '上颌左侧中切牙 (Upper Left Central Incisor)', RIGHT_QUADRANT_SPECS[11]),
  22: mirrorTooth(22, '上颌左侧侧切牙 (Upper Left Lateral Incisor)', RIGHT_QUADRANT_SPECS[12]),
  23: mirrorTooth(23, '上颌左侧尖牙 (Upper Left Canine)', RIGHT_QUADRANT_SPECS[13]),
  24: mirrorTooth(24, '上颌左侧第一前磨牙 (Upper Left First Premolar)', RIGHT_QUADRANT_SPECS[14]),
  25: mirrorTooth(25, '上颌左侧第二前磨牙 (Upper Left Second Premolar)', RIGHT_QUADRANT_SPECS[15]),
  26: mirrorTooth(26, '上颌左侧第一磨牙 (Upper Left First Molar)', RIGHT_QUADRANT_SPECS[16]),
  27: mirrorTooth(27, '上颌左侧第二磨牙 (Upper Left Second Molar)', RIGHT_QUADRANT_SPECS[17]),
  28: mirrorTooth(28, '上颌左侧第三磨牙 (Upper Left Third Molar)', RIGHT_QUADRANT_SPECS[18]),

  // ─── Lower Left (Q3: 31 -> 38, horizontal mirror of Q4) ──────────────────
  31: mirrorTooth(31, '下颌左侧中切牙 (Lower Left Central Incisor)', RIGHT_QUADRANT_SPECS[41]),
  32: mirrorTooth(32, '下颌左侧侧切牙 (Lower Left Lateral Incisor)', RIGHT_QUADRANT_SPECS[42]),
  33: mirrorTooth(33, '下颌左侧尖牙 (Lower Left Canine)', RIGHT_QUADRANT_SPECS[43]),
  34: mirrorTooth(34, '下颌左侧第一前磨牙 (Lower Left First Premolar)', RIGHT_QUADRANT_SPECS[44]),
  35: mirrorTooth(35, '下颌左侧第二前磨牙 (Lower Left Second Premolar)', RIGHT_QUADRANT_SPECS[45]),
  36: mirrorTooth(36, '下颌左侧第一磨牙 (Lower Left First Molar)', RIGHT_QUADRANT_SPECS[46]),
  37: mirrorTooth(37, '下颌左侧第二磨牙 (Lower Left Second Molar)', RIGHT_QUADRANT_SPECS[47]),
  38: mirrorTooth(38, '下颌左侧第三磨牙 (Lower Left Third Molar)', RIGHT_QUADRANT_SPECS[48]),
};

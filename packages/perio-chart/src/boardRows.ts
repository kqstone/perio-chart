import type { ToothRowKind } from './ToothColumn';
import { normalizeVisibleItems, type PerioItem } from './visibleItems';

export interface ArchRowSpec {
  key: string;
  label: string;
  hint?: string;
  row: ToothRowKind;
  side?: 'buccal' | 'lingual';
  colorRole: 'primary' | 'secondary' | 'neutral';
}

// Display labels only; underlying data fields keep their original names
// (recession_* / plaque / mobility / furcation_*).
const INDEX_HINTS = {
  PD: 'Probing Depth',
  GM: 'Gingival Margin',
  CAL: 'Clinical Attachment Level',
  BOP: 'Bleeding on Probing',
  PI: 'Plaque Index',
  MOB: 'Mobility',
  FURC: 'Furcation Involvement',
} as const;

/**
 * Entry-row order for one side, top to bottom. Buccal order follows the
 * arch (upper PD first, lower FURC first). Lingual order matches the
 * buccal order of the same arch in normal display; the legacy inverted
 * lingual display mirrors it (upper FURC first, lower PD first).
 */
export function getArchRowSpecs(
  isUpper: boolean,
  showCalRow: boolean,
  invertLingual = false,
  hideToothChart = false,
  visibleItems?: readonly PerioItem[] | null,
  chartOnly = false,
): ArchRowSpec[] {
  const visible = new Set(normalizeVisibleItems(visibleItems));
  // CAL is derived from PD + GM: only shown when both are visible.
  const showCal = showCalRow && visible.has('pd') && visible.has('gm');
  const topSide: 'buccal' | 'lingual' = isUpper ? 'buccal' : 'lingual';
  const bottomSide: 'buccal' | 'lingual' = isUpper ? 'lingual' : 'buccal';

  const sideRows = (
    prefix: 'top' | 'bottom',
    side: 'buccal' | 'lingual',
    colorRole: 'primary' | 'secondary',
  ): ArchRowSpec[] => {
    const buccalPdFirst = isUpper;
    const pdFirst =
      side === 'buccal' ? buccalPdFirst : invertLingual ? !buccalPdFirst : buccalPdFirst;
    const cal: ArchRowSpec = {
      key: `${prefix}-cal`, label: 'CAL', hint: INDEX_HINTS.CAL, row: 'cal', side, colorRole,
    };
    const pdFirstRows: ArchRowSpec[] = [
      { key: `${prefix}-pd`, label: 'PD', hint: INDEX_HINTS.PD, row: 'pd', side, colorRole },
      { key: `${prefix}-rec`, label: 'GM', hint: INDEX_HINTS.GM, row: 'rec', side, colorRole },
      ...(showCal ? [cal] : []),
      { key: `${prefix}-bop`, label: 'BOP', hint: INDEX_HINTS.BOP, row: 'bop', side, colorRole },
      { key: `${prefix}-plq`, label: 'PI', hint: INDEX_HINTS.PI, row: 'plq', side, colorRole },
      { key: `${prefix}-furc`, label: 'FURC', hint: INDEX_HINTS.FURC, row: 'furc', side, colorRole },
    ];
    const rowItem: Partial<Record<ToothRowKind, PerioItem>> = {
      pd: 'pd', rec: 'gm', bop: 'bop', plq: 'pi', furc: 'furc',
    };
    const shown = pdFirstRows.filter((spec) => {
      const item = rowItem[spec.row];
      return item === undefined || visible.has(item);
    });
    return pdFirst ? shown : [...shown].reverse();
  };

  const svgRow = (
    key: string,
    side: 'buccal' | 'lingual',
    colorRole: 'primary' | 'secondary',
  ): ArchRowSpec[] =>
    hideToothChart
      ? []
      : [{
          key,
          label: side === 'buccal' ? 'Buccal' : 'Lingual',
          row: 'svg',
          side,
          colorRole,
        }];

  if (chartOnly) {
    // Tooth chart only (history / single-tooth compare): buccal + lingual
    // chart rows with depth lines and markers, FDI and mobility between
    // them, no entry rows. Mobility always shown in this mode.
    return [
      ...svgRow('top-svg', topSide, 'primary'),
      { key: 'fdi', label: '', row: 'fdi', colorRole: 'neutral' },
      { key: 'mob', label: 'MOB', hint: INDEX_HINTS.MOB, row: 'mob', colorRole: 'neutral' },
      ...svgRow('bottom-svg', bottomSide, 'secondary'),
    ];
  }

  return [
    ...sideRows('top', topSide, 'primary'),
    ...svgRow('top-svg', topSide, 'primary'),
    { key: 'fdi', label: '', row: 'fdi', colorRole: 'neutral' },
    ...(visible.has('mob')
      ? [{ key: 'mob', label: 'MOB', hint: INDEX_HINTS.MOB, row: 'mob' as const, colorRole: 'neutral' as const }]
      : []),
    ...svgRow('bottom-svg', bottomSide, 'secondary'),
    ...sideRows('bottom', bottomSide, 'secondary'),
  ];
}


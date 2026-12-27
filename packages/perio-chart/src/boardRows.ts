import type { ToothRowKind } from './ToothColumn';
import { PERIO_MESSAGES, type PerioMessages } from './i18n';
import { normalizeVisibleItems, type PerioItem } from './visibleItems';

export interface ArchRowSpec {
  key: string;
  label: string;
  hint?: string;
  row: ToothRowKind;
  side?: 'buccal' | 'lingual';
  colorRole: 'primary' | 'secondary' | 'neutral';
}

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
  messages: PerioMessages = PERIO_MESSAGES.zh,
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
      key: `${prefix}-cal`, label: messages.calLabel, hint: messages.calTitle, row: 'cal', side, colorRole,
    };
    const pdFirstRows: ArchRowSpec[] = [
      { key: `${prefix}-pd`, label: messages.pdLabel, hint: messages.pdTitle, row: 'pd', side, colorRole },
      { key: `${prefix}-rec`, label: messages.gmLabel, hint: messages.gmTitle, row: 'rec', side, colorRole },
      // KTW is buccal-only (1 value per tooth), placed adjacent to GM.
      ...(side === 'buccal'
        ? [{ key: `${prefix}-ktw`, label: messages.ktwLabel, hint: messages.ktwTitle, row: 'ktw' as const, side, colorRole }]
        : []),
      ...(showCal ? [cal] : []),
      { key: `${prefix}-bop`, label: messages.bopLabel, hint: messages.bopTitle, row: 'bop', side, colorRole },
      // SUP sits immediately adjacent to BOP on both buccal and lingual sides.
      { key: `${prefix}-sup`, label: messages.supLabel, hint: messages.supTitle, row: 'sup', side, colorRole },
      { key: `${prefix}-plq`, label: messages.piLabel, hint: messages.piTitle, row: 'plq', side, colorRole },
      { key: `${prefix}-furc`, label: messages.furcLabel, hint: messages.furcTitle, row: 'furc', side, colorRole },
    ];
    const rowItem: Partial<Record<ToothRowKind, PerioItem>> = {
      pd: 'pd', rec: 'gm', ktw: 'ktw', bop: 'bop', sup: 'sup', plq: 'pi', furc: 'furc',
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
          label: side === 'buccal' ? messages.buccal : isUpper ? messages.palatal : messages.lingual,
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
      { key: 'mob', label: messages.mobLabel, hint: messages.mobTitle, row: 'mob', colorRole: 'neutral' },
      ...svgRow('bottom-svg', bottomSide, 'secondary'),
    ];
  }

  return [
    ...sideRows('top', topSide, 'primary'),
    ...svgRow('top-svg', topSide, 'primary'),
    { key: 'fdi', label: '', row: 'fdi', colorRole: 'neutral' },
    ...(visible.has('mob')
      ? [{ key: 'mob', label: messages.mobLabel, hint: messages.mobTitle, row: 'mob' as const, colorRole: 'neutral' as const }]
      : []),
    ...svgRow('bottom-svg', bottomSide, 'secondary'),
    ...sideRows('bottom', bottomSide, 'secondary'),
  ];
}


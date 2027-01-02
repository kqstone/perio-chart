import type { CursorTarget, PerioCursorPosition, PerioCursorRowKind } from '@kqstone/perio-chart';
import type { SetVoiceCursorInput, VoiceCursor, VoiceMetric, VoiceSide } from './voice';
import type { VoiceDslSiteWrite } from './voiceDslBridge';

const METRIC_TO_ROW: Record<VoiceMetric, PerioCursorRowKind> = {
  PD: 'pd',
  GM: 'rec',
  KTW: 'ktw',
  BOP: 'bop',
  SUP: 'sup',
  PI: 'plq',
  FURC: 'furc',
  MOB: 'mob',
};

const ROW_TO_METRIC: Record<string, VoiceMetric | undefined> = {
  pd: 'PD',
  rec: 'GM',
  ktw: 'KTW',
  bop: 'BOP',
  sup: 'SUP',
  plq: 'PI',
  furc: 'FURC',
  mob: 'MOB',
};

/**
 * Convert a VoiceSessionEngine cursor into a PerioChartBoard controlled cursor position.
 */
export function voiceCursorToBoardCursor(cursor: VoiceCursor): PerioCursorPosition {
  const row = METRIC_TO_ROW[cursor.metric];
  if (row === 'mob') {
    return { fdi: cursor.fdi, row, siteIndex: 0 };
  }
  if (row === 'ktw') {
    return { fdi: cursor.fdi, row, side: 'buccal', siteIndex: 0 };
  }
  if (row === 'plq' && cursor.side === 'lingual') {
    return { fdi: cursor.fdi, row, side: 'lingual', siteIndex: 0 };
  }
  if (row === 'furc') {
    return { fdi: cursor.fdi, row, side: cursor.side, siteIndex: cursor.siteIndex };
  }
  return {
    fdi: cursor.fdi,
    row,
    side: cursor.side,
    siteIndex: cursor.siteIndex,
  };
}

/**
 * Convert a manual PerioChartBoard cursor target into a VoiceSessionEngine.setCursor patch.
 * Returns null for non-entry rows (svg/fdi) or unknown row kinds.
 */
export function boardCursorToVoiceCursorPatch(
  target: CursorTarget | null,
): SetVoiceCursorInput | null {
  if (!target) return null;
  const metric = ROW_TO_METRIC[target.row];
  if (!metric) return null;
  const side: VoiceSide | undefined =
    metric === 'KTW'
      ? 'buccal'
      : metric === 'MOB'
        ? undefined
        : target.side;
  const siteIndex =
    metric === 'KTW'
      ? 1
      : metric === 'MOB'
        ? 0
        : metric === 'PI' && side === 'lingual'
          ? 0
          : target.siteIndex;
  return {
    fdi: target.fdi,
    metric,
    ...(side ? { side } : {}),
    ...(siteIndex !== undefined ? { siteIndex } : {}),
  };
}

/**
 * Choose which cursor position should be displayed while streaming partials are active:
 * - If a partial wrote provisional site values, keep the hero card & board cursor
 *   anchored on the last written tooth/metric/side so the cursor does not jump ahead
 *   to the next empty tooth before the segment commits.
 * - If a partial only switched context (no writes), show the previewed target cursor.
 * - Otherwise show the committed cursor.
 */
export function resolveDisplayedVoiceCursor(
  committedCursor: VoiceCursor,
  preview?: { cursor: VoiceCursor; lastWrite?: VoiceDslSiteWrite } | null,
): VoiceCursor {
  if (!preview) return committedCursor;
  if (preview.lastWrite) {
    return {
      ...preview.cursor,
      fdi: preview.lastWrite.fdi,
      side: preview.lastWrite.side,
      metric: preview.lastWrite.metric,
      siteIndex: preview.lastWrite.siteIndex,
    };
  }
  return preview.cursor;
}

import { createContext, useContext } from 'react';
import { GM_MAX, GM_MIN, PD_MAX } from './types';

/**
 * Touch entry keypad for the periodontal chart.
 *
 * PD/GM cells are read-only inputs (no soft keyboard, no caret), so touch
 * devices need an in-app keypad. Tapping any entry cell (PD/GM/BOP/PI/
 * MOB/FURC) with touch or pen opens a fixed panel whose keys follow the
 * field kind; mouse clicks only focus the cell (never mutate values or open
 * the panel). Entering
 * a value advances focus to the next cell and the panel follows. The panel
 * docks to the bottom when the active cell is in the upper part of the
 * viewport and to the top when it is in the lower part, so it never covers
 * the cell being entered. Physical-keyboard entry is unchanged.
 */

export type EntryKind = 'pd' | 'gm' | 'bop' | 'sup' | 'pi' | 'mob' | 'furc' | 'ktw';

export type EntryValue = number | boolean | null | undefined;

export interface EntryTarget {
  kind: EntryKind;
  /** Human label, e.g. "18 颊侧近中 PD". */
  label: string;
  value: EntryValue;
  tabIndex?: number;
  commit: (value: EntryValue) => void;
  /** Optional quick action for SUP cells to mark both BOP+SUP positive on the current side. */
  onMarkBopAndSup?: () => void;
  /** Optional quick action for SUP cells to mark the current side negative and jump to the next side. */
  onNoSupAndNext?: () => void;
  /** Optional quick action for side-level BOP/SUP cells to reset the current side to unexamined (null). */
  onClearSide?: () => void;
}

export interface TouchKeypadContextValue {
  enabled: boolean;
  /** Open the panel for a cell (tap/click). */
  activate: (target: EntryTarget, el: HTMLElement) => void;
  /** If the panel is open, retarget it to a newly focused cell (advance). */
  syncIfOpen: (target: EntryTarget, el: HTMLElement) => void;
  /** Close the panel (mouse click on a cell switches back to mouse entry). */
  close: () => void;
}

/** Only touch / pen taps open the keypad; mouse (and keyboard) clicks don't. */
export function isTouchPointer(pointerType: string | undefined): boolean {
  return pointerType === 'touch' || pointerType === 'pen';
}

export const TouchKeypadContext = createContext<TouchKeypadContextValue>({
  enabled: false,
  activate: () => undefined,
  syncIfOpen: () => undefined,
  close: () => undefined,
});

export function useTouchKeypad(): TouchKeypadContextValue {
  return useContext(TouchKeypadContext);
}

/** Value a digit key commits for PD/GM given the +10 / negative toggles. */
export function touchDigitValue(
  kind: 'pd' | 'gm',
  digit: number,
  plus10: boolean,
  negative: boolean,
): number {
  const base = digit + (plus10 ? 10 : 0);
  if (kind === 'gm' && negative) return base === 0 ? 0 : Math.max(GM_MIN, -base);
  return kind === 'gm' ? Math.min(GM_MAX, base) : Math.min(PD_MAX, base);
}

export type KeypadPlacement = 'bottom' | 'top';

/**
 * Dock the panel opposite the active cell: cell in the upper half -> panel
 * at the bottom, cell in the lower half -> panel at the top. If the cell
 * would sit under a bottom panel but clears a top panel, flip to top (and
 * vice versa) so the entered row stays visible.
 */
export function decideKeypadPlacement(
  cell: { top: number; bottom: number },
  viewportHeight: number,
  panelHeight: number,
): KeypadPlacement {
  const margin = 12;
  const bottomPanelTop = viewportHeight - panelHeight - margin;
  const topPanelBottom = panelHeight + margin;
  const coveredByBottom = cell.bottom > bottomPanelTop - 8;
  const coveredByTop = cell.top < topPanelBottom + 8;
  if (coveredByBottom && !coveredByTop) return 'top';
  if (coveredByTop && !coveredByBottom) return 'bottom';
  return (cell.top + cell.bottom) / 2 < viewportHeight / 2 ? 'bottom' : 'top';
}


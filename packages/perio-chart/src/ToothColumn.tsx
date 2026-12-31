import React, { createContext, useCallback, useContext, useEffect, useMemo, memo, useRef, useState } from 'react';
import { Popover } from 'antd';
import { ToothSvg } from './ToothSvg';
import {
  isMolar, isRightSideTooth, isUpperMolar, siteDisplayOrder,
  normalizeBoolTriple,
  normalizePlaque,
  TOOTH_TYPE_CONFIG,
} from './types';
import type { BoolSiteValue, BoolTriple, PlaqueQuad, SiteTriple, ToothData, ToothFieldValue, ToothType, ToothUncertain } from './types';
import { GM_MAX, GM_MIN, KTW_MAX, KTW_MIN, PD_MAX, normalizeKtw } from './types';
import { computeCalValue } from './calValue';
import { getPdSeverityLevel, pdSeverityCellStyle } from './pdSeverity';
import { gmShortcutValue } from './gmEntry';
import { TouchKeypadProvider } from './TouchKeypad';
import { isTouchPointer, useTouchKeypad, type EntryTarget } from './touchKeypadLogic';
import { normalizeVisibleItems, type PerioItem } from './visibleItems';
import {
  buildEntryRankMap,
  entryCellKey,
  entryScopeFromEl,
  findNextToothEntry,
  focusAdjacentEntry,
  normalizeEntryOrder,
  type EntryOrderConfig,
} from './entrySequence';
import { OptionalEntryOrderProvider, serializeEntryOrderKey, useEntryOrder } from './EntryOrderContext';
import { PerioI18nProvider, resolvePerioMessages, usePerioI18n, type PerioLocale, type PerioMessages } from './i18n';

interface ToothColumnProps {
  fdi: number;
  data: ToothData;
  isUpper: boolean;
  /** Legacy inverted lingual display. Defaults to false. */
  invertLingual?: boolean;
  /** Hide tooth-chart SVGs, entry rows only. Defaults to false. */
  hideToothChart?: boolean;
  /** Entry items to show; hidden items render no rows. Defaults to all. */
  visibleItems?: readonly PerioItem[] | null;
  /** Optional entry progression override for standalone ToothColumn. */
  entryOrder?: Partial<EntryOrderConfig> | null;
  uncertain?: ToothUncertain;
  locale?: PerioLocale;
  messages?: Partial<PerioMessages>;
  onChange: (
    fdi: number,
    field: keyof ToothData,
    value: ToothFieldValue,
  ) => void;
}

// Roman numeral display for furcation
const FURCATION_LABELS = ['0', 'I', 'II', 'III', 'IV'];

const siteNames = (m: PerioMessages) => [m.mesial, m.middle, m.distal];

// Click events carry the pointer type in modern browsers: only touch/pen
// taps open the touch keypad; mouse clicks keep the original behaviour.
function clickIsTouch(e: React.MouseEvent): boolean {
  return isTouchPointer((e.nativeEvent as PointerEvent).pointerType);
}

function sideName(isUpper: boolean, side: 'buccal' | 'lingual', m: PerioMessages): string {
  return side === 'buccal' ? m.buccal : isUpper ? m.palatal : m.lingual;
}

function joinSideSite(
  isUpper: boolean,
  side: 'buccal' | 'lingual',
  site: string,
  locale: PerioLocale,
  m: PerioMessages,
): string {
  const sep = locale === 'en' ? ' ' : '';
  return site ? `${sideName(isUpper, side, m)}${sep}${site}` : sideName(isUpper, side, m);
}

function siteEntryLabels(
  fdi: number,
  isUpper: boolean,
  side: 'buccal' | 'lingual',
  kindLabel: string,
  locale: PerioLocale,
  m: PerioMessages,
): [string, string, string] {
  return siteNames(m).map(
    (site) => `${fdi} ${joinSideSite(isUpper, side, site, locale, m)} ${kindLabel}`,
  ) as [string, string, string];
}

/**
 * Shared non-mutating keyboard navigation for entry cells:
 * - ArrowLeft / ArrowRight walk previous / next cell without skipping filled cells.
 * - Shift+Enter jumps to the next tooth in the active progression order.
 */
function handleEntryNavKeyDown(
  e: React.KeyboardEvent<HTMLElement>,
  currentTabIndex?: number,
): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.key === 'ArrowRight') {
    e.preventDefault();
    focusAdjacentEntry(currentTabIndex, 1, entryScopeFromEl(e.currentTarget));
    return true;
  }
  if (e.key === 'ArrowLeft') {
    e.preventDefault();
    focusAdjacentEntry(currentTabIndex, -1, entryScopeFromEl(e.currentTarget));
    return true;
  }
  if (e.key === 'Enter' && e.shiftKey) {
    e.preventDefault();
    findNextToothEntry(e.currentTarget, entryScopeFromEl(e.currentTarget))?.focus();
    return true;
  }
  return false;
}

// ─── Memoized sub-components ─────────────────────────────────────────────────

// Unified boolean status dot for BOP (circle), SUP (diamond), and PI (rounded square).
// Mouse clicks only focus (never mutate). Touch/pen taps open the touch keypad.
// Tapping Ctrl toggles, but Ctrl as part of a chord (Ctrl+Z undo, Ctrl+digit) must not:
// toggle only on Ctrl keyup when no other key was pressed while Ctrl was held.
// Space/Enter also toggle; Backspace/Delete clears (whole side for BOP/SUP, single site for PI).
const StatusDot = memo(({ className, active, examined, uncertain, disabled, tabIndex, dataSide, dataMetric, dataSiteIndex, onToggle, onClear, onMarkBoth, entry }: {
  className: string;
  active: boolean;
  examined: boolean;
  uncertain?: boolean;
  disabled?: boolean;
  tabIndex?: number;
  dataSide?: 'buccal' | 'lingual';
  dataMetric?: PerioItem;
  dataSiteIndex?: number;
  onToggle: (scope: ParentNode) => void;
  onClear?: () => void;
  onMarkBoth?: (scope: ParentNode) => void;
  entry?: EntryTarget;
}) => {
  const chordRef = useRef(false);
  const keypad = useTouchKeypad();
  return (
    <div
      className={`${className} ${examined ? 'examined' : 'unexamined'} ${active ? 'active' : ''} ${uncertain ? 'uncertain' : ''}`.trim()}
      tabIndex={disabled ? -1 : (tabIndex ?? 0)}
      data-perio-entry="true"
      data-side={dataSide}
      data-metric={dataMetric}
      data-site-index={dataSiteIndex}
      data-filled={examined ? 'true' : undefined}
      aria-label={entry?.label}
      onFocus={(e) => { if (!disabled && entry) keypad.syncIfOpen(entry, e.currentTarget); }}
      onClick={(e) => {
        if (disabled) return;
        if (clickIsTouch(e) && keypad.enabled && entry) keypad.activate(entry, e.currentTarget);
        else keypad.close();
      }}
      onKeyDown={e => {
        if (disabled) return;
        if (e.key === 'Control') { chordRef.current = false; return; }
        if (e.ctrlKey || e.metaKey || e.altKey) { chordRef.current = true; return; }
        if (handleEntryNavKeyDown(e, tabIndex)) return;
        if ((e.key === 'Backspace' || e.key === 'Delete') && onClear) {
          e.preventDefault();
          if (!e.repeat) onClear();
          return;
        }
        if (onMarkBoth && (e.key === 'b' || e.key === 'B' || (e.key === ' ' && e.shiftKey))) {
          e.preventDefault();
          if (!e.repeat) onMarkBoth(entryScopeFromEl(e.currentTarget));
          return;
        }
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          if (!e.repeat) onToggle(entryScopeFromEl(e.currentTarget));
        }
      }}
      onKeyUp={e => {
        if (disabled || e.key !== 'Control' || chordRef.current) return;
        e.preventDefault();
        onToggle(entryScopeFromEl(e.currentTarget));
      }}
    />
  );
});

const ProbingRow = memo(({ values, bopValues, onChange, disabled, uncertain, tabIndices, entryLabels, siteOrder = [0, 1, 2] }: {
  values: SiteTriple;
  /** Screen order of site indices (right quadrants [2,1,0]). */
  siteOrder?: readonly number[];
  /** Same-site BOP, for PD text colour: PD=4 BOP- is safe, PD=4 BOP+ yellow. */
  bopValues?: BoolTriple | null;
  onChange: (idx: number, val: number | null) => void;
  disabled?: boolean;
  uncertain?: [boolean, boolean, boolean];
  tabIndices?: [number, number, number];
  entryLabels?: [string, string, string];
}) => {
  const keypad = useTouchKeypad();
  const { skipFilled } = useEntryOrder();
  const entryFor = (i: number): EntryTarget | undefined => (entryLabels ? {
    kind: 'pd',
    label: entryLabels[i],
    value: values[i],
    tabIndex: tabIndices?.[i],
    commit: (val) => onChange(i, val as number | null),
  } : undefined);
  return (
  <div className="three-cell-row">
    {siteOrder.map((i) => { const v = values[i]; return (
      <div
        key={i}
        data-perio-entry="true"
        data-metric="pd"
        data-site-index={i}
        data-filled={v != null ? 'true' : undefined}
        data-value={v == null ? '' : v}
        tabIndex={disabled ? -1 : tabIndices?.[i]}
        aria-disabled={disabled || undefined}
        aria-label={entryLabels?.[i]}
        className={`perio-num-cell ${v != null ? `pd-severity pd-severity-${getPdSeverityLevel(v, bopValues?.[i])}` : ''} ${v != null && String(v).length >= 2 ? 'two-digit' : ''} ${uncertain?.[i] ? 'uncertain' : ''}`.trim()}
        style={v != null ? (pdSeverityCellStyle(v, bopValues?.[i]) as React.CSSProperties) : undefined}
        onFocus={(e) => { const entry = entryFor(i); if (!disabled && entry) keypad.syncIfOpen(entry, e.currentTarget); }}
        onClick={(e) => { const entry = entryFor(i); if (!disabled && entry && clickIsTouch(e)) keypad.activate(entry, e.currentTarget); else keypad.close(); }}
        onKeyDown={e => {
          if (disabled || e.altKey || e.metaKey) return;
          if (handleEntryNavKeyDown(e, tabIndices?.[i])) return;
          if (e.key === 'Backspace' || e.key === 'Delete') {
            e.preventDefault();
            onChange(i, null);
            return;
          }
          if (!/^[0-9]$/.test(e.key)) return; // Ctrl+Z/Y bubble to host undo/redo
          e.preventDefault();
          const val = Math.min(PD_MAX, (e.ctrlKey ? 10 : 0) + Number(e.key));
          onChange(i, val);
          focusAdjacentEntry(tabIndices?.[i], 1, entryScopeFromEl(e.currentTarget), { skipFilled });
        }}
      >
        {v == null ? '' : v}
      </div>
    ); })}
  </div>
  );
});

const BleedingRow = memo(({ values, side, onChange, onClearSide, disabled, uncertain, tabIndices, entryLabels, siteOrder = [0, 1, 2] }: {
  values?: BoolTriple | null;
  side?: 'buccal' | 'lingual';
  siteOrder?: readonly number[];
  onChange: (idx: number, val: boolean) => void;
  onClearSide: () => void;
  disabled?: boolean;
  uncertain?: [boolean, boolean, boolean];
  tabIndices?: [number, number, number];
  entryLabels?: [string, string, string];
}) => {
  const { skipFilled } = useEntryOrder();
  const examined = Array.isArray(values);
  return (
    <div className="bleeding-row" style={{ pointerEvents: disabled ? 'none' : 'auto' }}>
      {siteOrder.map((i) => {
        const siteVal = examined ? Boolean(values[i]) : undefined;
        return (
          <StatusDot
            key={i}
            className="bleed-dot"
            active={Boolean(siteVal)}
            examined={examined}
            uncertain={uncertain?.[i]}
            disabled={disabled}
            tabIndex={tabIndices?.[i]}
            dataSide={side}
            dataMetric="bop"
            dataSiteIndex={i}
            entry={entryLabels ? {
              kind: 'bop',
              label: entryLabels[i],
              value: siteVal,
              tabIndex: tabIndices?.[i],
              commit: (val) => onChange(i, val === true),
              onClearSide,
            } : undefined}
            onToggle={(scope) => { onChange(i, !siteVal); focusAdjacentEntry(tabIndices?.[i], 1, scope, { skipFilled }); }}
            onClear={onClearSide}
          />
        );
      })}
    </div>
  );
});

// SUP (suppuration) dot row: mirrors BOP 3-site layout, using a distinct yellow
// diamond shape (plaque stays an orange rounded square) (accessible for color-blind & grayscale print).
// Unexamined (`values == null`) stays visually distinct from examined false.
const SuppurationRow = memo(({ values, side, onChange, onMarkBoth, onNoSupAndNext, onClearSide, disabled, uncertain, tabIndices, entryLabels, siteOrder = [0, 1, 2] }: {
  values?: BoolTriple | null;
  side?: 'buccal' | 'lingual';
  siteOrder?: readonly number[];
  onChange: (idx: number, val: boolean) => void;
  onMarkBoth: (idx: number) => void;
  onNoSupAndNext: () => void;
  onClearSide: () => void;
  disabled?: boolean;
  uncertain?: [boolean, boolean, boolean];
  tabIndices?: [number, number, number];
  entryLabels?: [string, string, string];
}) => {
  const { skipFilled } = useEntryOrder();
  const examined = Array.isArray(values);
  return (
    <div className="suppuration-row" style={{ pointerEvents: disabled ? 'none' : 'auto' }}>
      {siteOrder.map((i) => {
        const siteVal = examined ? Boolean(values[i]) : undefined;
        return (
          <StatusDot
            key={i}
            className="sup-dot"
            active={Boolean(siteVal)}
            examined={examined}
            uncertain={uncertain?.[i]}
            disabled={disabled}
            tabIndex={tabIndices?.[i]}
            dataSide={side}
            dataMetric="sup"
            dataSiteIndex={i}
            entry={entryLabels ? {
              kind: 'sup',
              label: entryLabels[i],
              value: siteVal,
              tabIndex: tabIndices?.[i],
              commit: (val) => onChange(i, val === true),
              onMarkBopAndSup: () => onMarkBoth(i),
              onNoSupAndNext,
              onClearSide,
            } : undefined}
            onToggle={(scope) => { onChange(i, !siteVal); focusAdjacentEntry(tabIndices?.[i], 1, scope, { skipFilled }); }}
            onClear={onClearSide}
            onMarkBoth={(scope) => { onMarkBoth(i); focusAdjacentEntry(tabIndices?.[i], 1, scope, { skipFilled }); }}
          />
        );
      })}
    </div>
  );
});

// KTW / KMW single buccal cell (integer 0..15 mm).
// null = unrecorded (blank); 0 = measured 0 mm (bold emphasized).
// Decision #4: only KTW < 2 is warning; KTW === 2 and above are normal color.
const KtwCell = memo(({ value, isImplant, onChange, disabled, tabIndex, entryLabel }: {
  value: number | null;
  isImplant: boolean;
  onChange: (val: number | null) => void;
  disabled?: boolean;
  tabIndex?: number;
  entryLabel?: string;
}) => {
  const { messages: m } = usePerioI18n();
  const { skipFilled } = useEntryOrder();
  const [draftOne, setDraftOne] = useState(false);
  const timerRef = useRef<number | null>(null);
  const cellRef = useRef<HTMLDivElement | null>(null);
  const keypad = useTouchKeypad();
  const normVal = normalizeKtw(value);

  const clearTimer = () => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const commit = (next: number | null, advance: boolean, scope?: ParentNode) => {
    clearTimer();
    setDraftOne(false);
    if (next == null) {
      onChange(null);
    } else if (next >= KTW_MIN && next <= KTW_MAX) {
      onChange(next);
    }
    if (advance) focusAdjacentEntry(tabIndex, 1, scope ?? entryScopeFromEl(cellRef.current), { skipFilled });
  };

  const entry: EntryTarget | undefined = entryLabel ? {
    kind: 'ktw',
    label: entryLabel,
    value: normVal,
    tabIndex,
    commit: (val) => onChange(val == null ? null : normalizeKtw(Number(val))),
  } : undefined;

  const severityClass =
    normVal === 0 ? 'ktw-zero' : normVal != null && normVal < 2 ? 'ktw-low' : '';
  const baseTitle = isImplant ? m.kmwTitle : m.ktwTitle;
  const titleText =
    normVal === 0
      ? `${baseTitle} · ${m.ktwZeroWarning}`
      : normVal != null && normVal > 10
        ? `${baseTitle} · ${m.ktwHighHint}`
        : normVal == null
          ? `${baseTitle} · ${m.ktwUnrecorded}`
          : `${baseTitle}: ${normVal} mm`;

  return (
    <div className="ktw-cell-wrap">
      <div
        ref={cellRef}
        data-perio-entry="true"
        data-metric="ktw"
        data-site-index={0}
        data-filled={normVal != null ? 'true' : undefined}
        data-value={draftOne ? '1' : normVal == null ? '' : normVal}
        tabIndex={disabled ? -1 : tabIndex}
        aria-disabled={disabled || undefined}
        title={titleText}
        aria-label={entryLabel ?? baseTitle}
        className={`ktw-input ${severityClass} ${normVal != null && normVal >= 10 ? 'two-digit' : ''}`.trim()}
        onFocus={(e) => { if (!disabled && entry) keypad.syncIfOpen(entry, e.currentTarget); }}
        onClick={(e) => {
          if (!disabled && entry && clickIsTouch(e)) keypad.activate(entry, e.currentTarget);
          else keypad.close();
        }}
        onBlur={() => {
          if (draftOne) {
            commit(1, false);
          }
        }}
        onKeyDown={(e) => {
          if (disabled || e.altKey || e.metaKey) return;
          if (handleEntryNavKeyDown(e, tabIndex)) return;
          if (e.key === 'Backspace' || e.key === 'Delete') {
            e.preventDefault();
            commit(null, false);
            return;
          }
          if (e.key === 'Enter' && draftOne) {
            e.preventDefault();
            commit(1, true);
            return;
          }
          if (!/^[0-9]$/.test(e.key)) return;
          e.preventDefault();
          const digit = Number(e.key);
          if (e.ctrlKey) {
            const val = 10 + digit;
            if (val <= KTW_MAX) commit(val, true);
            return;
          }
          if (draftOne) {
            if (digit <= 5) {
              commit(10 + digit, true);
            } else {
              commit(1, true);
            }
            return;
          }
          if (digit === 1) {
            clearTimer();
            setDraftOne(true);
            timerRef.current = window.setTimeout(() => {
              commit(1, true);
            }, 650);
            return;
          }
          commit(digit, true);
        }}
      >
        {draftOne ? '1' : normVal == null ? '' : normVal}
      </div>
    </div>
  );
});

// PI site cycles blank (null) -> positive (true) -> negative (false) -> blank (null),
// matching MOB/FURC site-level cycling. Backspace/Delete sets the site directly to null.
const nextPlaqueState = (current: BoolSiteValue): BoolSiteValue => (
  current === null ? true : current ? false : null
);

const PlaqueBuccalRow = memo(({ values, onChange, disabled, uncertain, tabIndices, entryLabels, siteOrder = [0, 1, 2] }: {
  values: [BoolSiteValue, BoolSiteValue, BoolSiteValue];
  siteOrder?: readonly number[];
  onChange: (idx: number, val: BoolSiteValue) => void;
  disabled?: boolean;
  uncertain?: [boolean, boolean, boolean];
  tabIndices?: [number, number, number];
  entryLabels?: [string, string, string];
}) => {
  const { skipFilled } = useEntryOrder();
  return (
    <div className="plaque-row" style={{ pointerEvents: disabled ? 'none' : 'auto' }}>
      {siteOrder.map((i) => {
        const siteVal = values[i];
        return (
          <StatusDot
            key={i}
            className="plaque-dot"
            active={siteVal === true}
            examined={siteVal !== null}
            uncertain={uncertain?.[i]}
            disabled={disabled}
            tabIndex={tabIndices?.[i]}
            dataSide="buccal"
            dataMetric="pi"
            dataSiteIndex={i}
            entry={entryLabels ? {
              kind: 'pi',
              label: entryLabels[i],
              value: siteVal,
              tabIndex: tabIndices?.[i],
              commit: (val) => onChange(i, val === true ? true : val === false ? false : null),
            } : undefined}
            onToggle={(scope) => { onChange(i, nextPlaqueState(siteVal)); focusAdjacentEntry(tabIndices?.[i], 1, scope, { skipFilled }); }}
            onClear={() => onChange(i, null)}
          />
        );
      })}
    </div>
  );
});

const PlaqueLingualRow = memo(({ value, onChange, disabled, uncertain, tabIndex, entryLabel }: {
  value: BoolSiteValue;
  onChange: (val: BoolSiteValue) => void;
  disabled?: boolean;
  uncertain?: boolean;
  tabIndex?: number;
  entryLabel?: string;
}) => {
  const { skipFilled } = useEntryOrder();
  return (
    <div className="plaque-row plaque-row-lingual" style={{ pointerEvents: disabled ? 'none' : 'auto' }}>
      <StatusDot
        className="plaque-dot"
        active={value === true}
        examined={value !== null}
        uncertain={uncertain}
        disabled={disabled}
        tabIndex={tabIndex}
        dataSide="lingual"
        dataMetric="pi"
        dataSiteIndex={0}
        entry={entryLabel ? {
          kind: 'pi',
          label: entryLabel,
          value,
          tabIndex,
          commit: (val) => onChange(val === true ? true : val === false ? false : null),
        } : undefined}
        onToggle={(scope) => { onChange(nextPlaqueState(value)); focusAdjacentEntry(tabIndex, 1, scope, { skipFilled }); }}
        onClear={() => onChange(null)}
      />
    </div>
  );
});

// GM cell: blank (null) is unrecorded, 0 is a measured margin at the CEJ,
// negative is coronal to the CEJ. Entry: see gmShortcutValue tiers,
// or type "-" then a digit.
const GmCell = memo(({ value, onChange, disabled, uncertain, tabIndex, entryLabel, dataSiteIndex }: {
  value: number | null;
  onChange: (val: number | null) => void;
  disabled?: boolean;
  uncertain?: boolean;
  tabIndex?: number;
  entryLabel?: string;
  dataSiteIndex?: number;
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const keypad = useTouchKeypad();
  const { skipFilled } = useEntryOrder();
  const entry: EntryTarget | undefined = entryLabel ? {
    kind: 'gm', label: entryLabel, value, tabIndex,
    commit: (val) => onChange(val as number | null),
  } : undefined;
  const commit = (val: number | null) => {
    setDraft(null);
    onChange(val == null ? null : Math.min(GM_MAX, Math.max(GM_MIN, val)));
  };
  return (
    <div
      data-perio-entry="true"
      data-metric="gm"
      data-site-index={dataSiteIndex}
      data-filled={value != null ? 'true' : undefined}
      data-value={draft ?? (value == null ? '' : value)}
      tabIndex={disabled ? -1 : tabIndex}
      aria-disabled={disabled || undefined}
      aria-label={entryLabel}
      className={`perio-num-cell ${value != null && String(value).length >= 2 ? 'two-digit' : ''} ${uncertain ? 'uncertain' : ''}`.trim()}
      onFocus={(e) => { if (!disabled && entry) keypad.syncIfOpen(entry, e.currentTarget); }}
      onClick={(e) => { if (!disabled && entry && clickIsTouch(e)) keypad.activate(entry, e.currentTarget); else keypad.close(); }}
      onBlur={() => setDraft(null)}
      onKeyDown={e => {
        if (disabled || e.metaKey) return;
        if (handleEntryNavKeyDown(e, tabIndex)) return;
        if (e.key === 'Backspace' || e.key === 'Delete') {
          e.preventDefault();
          setDraft(null);
          onChange(null);
          return;
        }
        if (e.key === '-' && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          setDraft('-');
          return;
        }
        if (!/^[0-9]$/.test(e.key)) return;
        e.preventDefault();
        const digit = Number(e.key);
        if (draft === '-') {
          commit(-digit);
        } else {
          commit(gmShortcutValue(digit, e.ctrlKey, e.altKey));
        }
        focusAdjacentEntry(tabIndex, 1, entryScopeFromEl(e.currentTarget), { skipFilled });
      }}
    >
      {draft ?? (value == null ? '' : value)}
    </div>
  );
});

const RecessionRow = memo(({ values, onChange, disabled, uncertain, tabIndices, entryLabels, siteOrder = [0, 1, 2] }: {
  values: SiteTriple;
  siteOrder?: readonly number[];
  onChange: (idx: number, val: number | null) => void;
  disabled?: boolean;
  uncertain?: [boolean, boolean, boolean];
  tabIndices?: [number, number, number];
  entryLabels?: [string, string, string];
}) => (
  <div className="three-cell-row">
    {siteOrder.map((i) => (
      <GmCell
        key={i}
        value={values[i]}
        onChange={(val) => onChange(i, val)}
        disabled={disabled}
        uncertain={uncertain?.[i]}
        tabIndex={tabIndices?.[i]}
        entryLabel={entryLabels?.[i]}
        dataSiteIndex={i}
      />
    ))}
  </div>
));

// Single grade cell: mouse click only focuses (never mutates).
// Touch/pen tap opens the touch keypad (0/I/II/III/IV/清空).
// Press 0-4 keys for direct entry; Backspace/Delete clears to blank (null).
// Blank (null) means not recorded; explicit 0 is a recorded grade.
const FurcationCell = memo(({ value, onChange, disabled, tabIndex, entryLabel, dataSiteIndex }: {
  value: number | null;
  onChange: (val: number | null) => void;
  disabled?: boolean;
  tabIndex?: number;
  entryLabel?: string;
  dataSiteIndex?: number;
}) => {
  const keypad = useTouchKeypad();
  const { skipFilled } = useEntryOrder();
  const entry: EntryTarget | undefined = entryLabel ? {
    kind: 'furc', label: entryLabel, value, tabIndex,
    commit: (val) => onChange(val as number | null),
  } : undefined;
  const handleKey = (e: React.KeyboardEvent<HTMLElement>) => {
    if (disabled || e.ctrlKey || e.metaKey || e.altKey) return;
    if (handleEntryNavKeyDown(e, tabIndex)) return;
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      onChange(null);
      return;
    }
    const n = parseInt(e.key);
    if (n >= 0 && n <= 4) {
      onChange(n);
      focusAdjacentEntry(tabIndex, 1, entryScopeFromEl(e.currentTarget), { skipFilled });
    }
  };
  return (
    <div
      className={`furcation-btn ${value != null && value > 0 ? `f${value}` : ''}`}
      data-perio-entry="true"
      data-metric="furc"
      data-site-index={dataSiteIndex}
      data-filled={value != null ? 'true' : undefined}
      onClick={(e) => {
        if (disabled) return;
        if (clickIsTouch(e) && keypad.enabled && entry) keypad.activate(entry, e.currentTarget);
        else keypad.close();
      }}
      onFocus={(e) => { if (!disabled && entry) keypad.syncIfOpen(entry, e.currentTarget); }}
      onKeyDown={handleKey}
      tabIndex={disabled ? -1 : (tabIndex ?? 0)}
      style={{ userSelect: 'none', cursor: disabled ? 'not-allowed' : 'pointer' }}
    >
      {value == null ? '' : FURCATION_LABELS[value]}
    </div>
  );
});

// Mobility grade cell: mouse click only focuses (never mutates).
// Touch/pen tap opens the touch keypad (0/I/II/III/清空).
// Press 0-3 keys for direct entry; Backspace/Delete clears to blank (null).
const MobilityCell = memo(({ value, onChange, disabled, tabIndex, entryLabel }: {
  value: number | null;
  onChange: (val: number | null) => void;
  disabled?: boolean;
  tabIndex?: number;
  entryLabel?: string;
}) => {
  const keypad = useTouchKeypad();
  const { skipFilled } = useEntryOrder();
  const entry: EntryTarget | undefined = entryLabel ? {
    kind: 'mob', label: entryLabel, value, tabIndex,
    commit: (val) => onChange(val as number | null),
  } : undefined;
  return (
    <div
      className={`furcation-btn ${value != null && value > 0 ? `f${value}` : ''}`}
      data-perio-entry="true"
      data-metric="mob"
      data-site-index={0}
      data-filled={value != null ? 'true' : undefined}
      onClick={(e) => {
        if (disabled) return;
        if (clickIsTouch(e) && keypad.enabled && entry) keypad.activate(entry, e.currentTarget);
        else keypad.close();
      }}
      onFocus={(e) => { if (!disabled && entry) keypad.syncIfOpen(entry, e.currentTarget); }}
      onKeyDown={e => {
        if (disabled || e.ctrlKey || e.metaKey || e.altKey) return;
        if (handleEntryNavKeyDown(e, tabIndex)) return;
        if (e.key === 'Backspace' || e.key === 'Delete') {
          e.preventDefault();
          onChange(null);
          return;
        }
        const n = parseInt(e.key);
        if (n >= 0 && n <= 3) {
          onChange(n);
          focusAdjacentEntry(tabIndex, 1, entryScopeFromEl(e.currentTarget), { skipFilled });
        }
      }}
      tabIndex={disabled ? -1 : (tabIndex ?? 0)}
      style={{ userSelect: 'none', cursor: disabled ? 'not-allowed' : 'pointer' }}
    >
      {value == null ? '' : FURCATION_LABELS[value]}
    </div>
  );
});

interface ActiveTypePicker {
  fdi: number;
  current: ToothType;
  onChange: (t: ToothType) => void;
  anchorEl: HTMLElement;
  rect: { left: number; top: number; width: number; height: number };
}

interface ToothTypePickerContextValue {
  hasHost: boolean;
  toggle: (next: Omit<ActiveTypePicker, 'rect'>) => void;
}

const ToothTypePickerContext = createContext<ToothTypePickerContextValue>({
  hasHost: false,
  toggle: () => undefined,
});

const ToothTypePickerContent: React.FC<{
  fdi: number;
  current: ToothType;
  onPick: (t: ToothType) => void;
}> = ({ fdi, current, onPick }) => {
  const { messages: m, toothTypeLabel } = usePerioI18n();
  const types = Object.keys(TOOTH_TYPE_CONFIG) as ToothType[];
  return (
    <div className="perio-tooth-type-picker" role="radiogroup" aria-label={m.toothTypeTitle}>
      {types.map((type, idx) => (
        <button
          key={type}
          type="button"
          role="radio"
          aria-checked={current === type}
          className={`perio-tooth-type-option${current === type ? ' is-selected' : ''}${type === 'missing' ? ' is-missing' : ''}`}
          onClick={() => onPick(type)}
          onKeyDown={(e) => {
            const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1
              : e.key === 'ArrowDown' ? 3 : e.key === 'ArrowUp' ? -3 : 0;
            if (!delta) return;
            e.preventDefault();
            const next = types[(idx + delta + types.length) % types.length];
            const el = (e.currentTarget.parentElement?.children[
              types.indexOf(next)] as HTMLElement | undefined);
            el?.focus();
          }}
        >
          {current === type && <span className="perio-tooth-type-check">✓</span>}
          <span className="perio-tooth-type-thumb">
            {/* Buccal view of the clicked tooth: upper crown down, lower crown up. */}
            <ToothSvg fdi={fdi} side="buccal" toothType={type} />
            {type === 'missing' && <span className="tooth-svg-missing-x">✕</span>}
          </span>
          <span className="perio-tooth-type-label">{toothTypeLabel(type)}</span>
        </button>
      ))}
    </div>
  );
};

/**
 * Single shared Popover host per board: avoids mounting 96 antd Popover
 * instances (3 per tooth) and eagerly building 576 ToothSvg thumbnail elements
 * when entering the chart.
 */
export const ToothTypePickerHost: React.FC<{
  enabled?: boolean;
  children: React.ReactNode;
}> = ({ enabled = true, children }) => {
  const { messages: m } = usePerioI18n();
  const [active, setActive] = useState<ActiveTypePicker | null>(null);
  const activeRef = useRef<ActiveTypePicker | null>(null);

  const close = useCallback(() => {
    activeRef.current = null;
    setActive(null);
  }, []);

  const toggle = useCallback((next: Omit<ActiveTypePicker, 'rect'>) => {
    if (!enabled) return;
    if (activeRef.current?.anchorEl === next.anchorEl) {
      close();
      return;
    }
    const r = next.anchorEl.getBoundingClientRect();
    const entry: ActiveTypePicker = {
      ...next,
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
    };
    activeRef.current = entry;
    setActive(entry);
  }, [close, enabled]);

  useEffect(() => {
    if (!active) return undefined;
    const onPointerDown = (e: PointerEvent) => {
      const node = e.target as HTMLElement | null;
      if (!node) return;
      if (node.closest('.ant-popover')) return;
      if (node.closest('[data-perio-type-trigger="true"]')) return;
      close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const onMove = () => close();
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [active, close]);

  const contextValue = useMemo<ToothTypePickerContextValue>(
    () => ({ hasHost: true, toggle }),
    [toggle],
  );

  return (
    <ToothTypePickerContext.Provider value={contextValue}>
      {children}
      {active && (
        <Popover
          content={
            <ToothTypePickerContent
              fdi={active.fdi}
              current={active.current}
              onPick={(type) => {
                active.onChange(type);
                close();
              }}
            />
          }
          title={<span>{m.toothTypeTitle}<span style={{ float: 'right', color: '#888' }}>{active.fdi}</span></span>}
          placement="bottom"
          open
        >
          <span
            aria-hidden="true"
            style={{
              position: 'fixed',
              left: active.rect.left,
              top: active.rect.top,
              width: active.rect.width,
              height: active.rect.height,
              pointerEvents: 'none',
            }}
          />
        </Popover>
      )}
    </ToothTypePickerContext.Provider>
  );
};

const ToothTypePicker = memo(({ fdi, current, onChange, children }: {
  fdi: number;
  current: ToothType;
  onChange: (t: ToothType) => void;
  children: React.ReactElement<{ onClick?: React.MouseEventHandler<HTMLElement>; 'data-perio-type-trigger'?: string }>;
}) => {
  const { messages: m } = usePerioI18n();
  const host = useContext(ToothTypePickerContext);
  const [open, setOpen] = useState(false);

  if (host.hasHost) {
    const prevOnClick = children.props.onClick;
    return React.cloneElement(children, {
      'data-perio-type-trigger': 'true',
      onClick: (e: React.MouseEvent<HTMLElement>) => {
        prevOnClick?.(e);
        host.toggle({ fdi, current, onChange, anchorEl: e.currentTarget });
      },
    });
  }

  return (
    <Popover
      content={
        open ? (
          <ToothTypePickerContent
            fdi={fdi}
            current={current}
            onPick={(type) => {
              onChange(type);
              setOpen(false);
            }}
          />
        ) : null
      }
      title={<span>{m.toothTypeTitle}<span style={{ float: 'right', color: '#888' }}>{fdi}</span></span>}
      trigger="click"
      placement="bottom"
      open={open}
      onOpenChange={setOpen}
    >
      {children}
    </Popover>
  );
});

/**
 * FDI number, clickable to change tooth type (same picker as clicking the
 * tooth chart) so type stays editable when the chart is hidden. When the
 * chart is hidden, non-natural types show as small text under the number.
 */
const FdiNumber = memo(({ fdi, data, hideToothChart, readOnly, onTypeChange }: {
  fdi: number;
  data: ToothData;
  hideToothChart?: boolean;
  readOnly?: boolean;
  onTypeChange: (t: ToothType) => void;
}) => {
  const { toothTypeLabel } = usePerioI18n();
  const number = (
    <div
      className={`tooth-fdi${readOnly ? '' : ' tooth-fdi-clickable'}`}
    >
      {fdi}
    </div>
  );
  return (
    <div className="tooth-fdi-wrap">
      {readOnly ? number : (
        <ToothTypePicker fdi={fdi} current={data.tooth_type} onChange={onTypeChange}>
          {number}
        </ToothTypePicker>
      )}
      {hideToothChart && (
        <div className="tooth-type-small">
          {data.tooth_type !== 'natural' ? toothTypeLabel(data.tooth_type) : ''}
        </div>
      )}
    </div>
  );
});

// ─── Row-oriented cell for PerioChartBoard ──────────────────────────────────

export type ToothRowKind = 'pd' | 'rec' | 'ktw' | 'cal' | 'bop' | 'sup' | 'plq' | 'furc' | 'svg' | 'fdi' | 'mob';

const CalRow = memo(({ pdValues, gmValues, disabled, siteOrder = [0, 1, 2] }: {
  pdValues: SiteTriple;
  gmValues: SiteTriple;
  disabled?: boolean;
  siteOrder?: readonly number[];
}) => (
  <div className="three-cell-row cal-row" aria-hidden="true">
    {siteOrder.map((i) => {
      const cal = disabled ? null : computeCalValue(pdValues[i], gmValues[i]);
      return (
        <span key={i} className="cal-cell">{cal == null ? '' : cal}</span>
      );
    })}
  </div>
));

export interface ToothRowCellProps {
  fdi: number;
  data: ToothData;
  isUpper: boolean;
  row: ToothRowKind;
  side?: 'buccal' | 'lingual';
  /** Read-only board (e.g. another session holds the edit lock). */
  readOnly?: boolean;
  /** Legacy inverted lingual display. Defaults to false. */
  invertLingual?: boolean;
  /** Tooth-chart rows hidden: show non-natural type under the FDI number. */
  hideToothChart?: boolean;
  /** False when BOP is hidden: PD colour must not leak BOP state. */
  bopVisible?: boolean;
  /** Highlight this tooth column (chart-only compare selection). */
  selected?: boolean;
  /** Click handler for the whole cell (chart-only selection). */
  onSelect?: (fdi: number) => void;
  uncertain?: ToothUncertain;
  onChange: (
    fdi: number,
    field: keyof ToothData,
    value: ToothFieldValue,
  ) => void;
}

export const ToothRowCell = memo(({ fdi, data, isUpper, row, side = 'buccal', readOnly = false, invertLingual = false, hideToothChart = false, bopVisible = true, selected = false, onSelect, uncertain, onChange }: ToothRowCellProps) => {
  const { locale, messages: m } = usePerioI18n();
  const { getTabIndex } = useEntryOrder();
  const isMissing = data.tooth_type === 'missing';
  const cfg = TOOTH_TYPE_CONFIG[data.tooth_type];
  const hasFurcation = isMolar(fdi);
  const isIndicesDisabled =
    readOnly || ['missing', 'bridge', 'removable'].includes(data.tooth_type);
  const isFurcationDisabled = isIndicesDisabled || data.tooth_type === 'implant';

  const handleToothType = useCallback(
    (t: ToothType) => {
      onChange(fdi, 'tooth_type', t);
      if (t === 'missing') {
        // Missing tooth clears KTW, BOP, SUP, and PI (alongside UI disabling).
        onChange(fdi, 'keratinized_tissue_width', null);
        onChange(fdi, 'bleeding_buccal', null);
        onChange(fdi, 'bleeding_lingual', null);
        onChange(fdi, 'suppuration_buccal', null);
        onChange(fdi, 'suppuration_lingual', null);
        onChange(fdi, 'plaque', [null, null, null, null]);
      } else if (t === 'implant') {
        // Implants have no furcation: clear FURC only; preserve KTW (KMW), BOP, SUP, and PI.
        onChange(fdi, 'furcation_buccal', null);
        onChange(fdi, 'furcation_lingual', null);
      }
    },
    [fdi, onChange],
  );

  const cellClass = `perio-tooth-cell row-${row} ${data.tooth_type !== 'natural' ? data.tooth_type : ''}${selected ? ' perio-tooth-selected' : ''}${onSelect ? ' perio-tooth-selectable' : ''}`.trim();

  let content: React.ReactNode = null;

  switch (row) {
    case 'pd': {
      const field = side === 'buccal' ? 'probing_depth_buccal' : 'probing_depth_lingual';
      const values = data[field];
      const tabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'pd', side, i)) as [number, number, number];
      content = (
        <ProbingRow siteOrder={siteDisplayOrder(fdi)}
          values={values}
          bopValues={bopVisible ? data[side === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual'] : undefined}
          onChange={(i, v) => {
            const next = [...values] as SiteTriple;
            next[i] = v;
            onChange(fdi, field, next);
          }}
          disabled={isIndicesDisabled}
          uncertain={uncertain?.[field]}
          tabIndices={tabs}
          entryLabels={siteEntryLabels(fdi, isUpper, side, m.pdLabel, locale, m)}
        />
      );
      break;
    }
    case 'rec': {
      const field = side === 'buccal' ? 'recession_buccal' : 'recession_lingual';
      const values = data[field];
      const tabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'gm', side, i)) as [number, number, number];
      content = (
        <RecessionRow siteOrder={siteDisplayOrder(fdi)}
          values={values}
          onChange={(i, v) => {
            const next = [...values] as SiteTriple;
            next[i] = v;
            onChange(fdi, field, next);
          }}
          disabled={isIndicesDisabled}
          uncertain={uncertain?.[field]}
          tabIndices={tabs}
          entryLabels={siteEntryLabels(fdi, isUpper, side, m.gmLabel, locale, m)}
        />
      );
      break;
    }
    case 'cal': {
      const pdField = side === 'buccal' ? 'probing_depth_buccal' : 'probing_depth_lingual';
      const gmField = side === 'buccal' ? 'recession_buccal' : 'recession_lingual';
      content = (
        <CalRow siteOrder={siteDisplayOrder(fdi)} pdValues={data[pdField]} gmValues={data[gmField]} disabled={['missing', 'bridge', 'removable'].includes(data.tooth_type)} />
      );
      break;
    }
    case 'ktw': {
      const ktwTabIndex = getTabIndex(fdi, 'ktw', 'buccal', 0);
      content = (
        <KtwCell
          value={data.keratinized_tissue_width ?? null}
          isImplant={data.tooth_type === 'implant'}
          onChange={(val) => onChange(fdi, 'keratinized_tissue_width', val)}
          disabled={isIndicesDisabled}
          tabIndex={ktwTabIndex}
          entryLabel={`${fdi} ${data.tooth_type === 'implant' ? 'KMW' : m.ktwLabel}`}
        />
      );
      break;
    }
    case 'bop': {
      const field = side === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual';
      const values = data[field];
      const tabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'bop', side, i)) as [number, number, number];
      content = (
        <BleedingRow siteOrder={siteDisplayOrder(fdi)}
          values={values}
          side={side}
          onChange={(i, v) => {
            const cur = normalizeBoolTriple(values);
            const next = (cur ? [...cur] : [false, false, false]) as BoolTriple;
            next[i] = v;
            onChange(fdi, field, next);
          }}
          onClearSide={() => onChange(fdi, field, null)}
          disabled={isIndicesDisabled}
          uncertain={uncertain?.[field]}
          tabIndices={tabs}
          entryLabels={siteEntryLabels(fdi, isUpper, side, m.bopLabel, locale, m)}
        />
      );
      break;
    }
    case 'sup': {
      const field = side === 'buccal' ? 'suppuration_buccal' : 'suppuration_lingual';
      const bopField = side === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual';
      const tabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'sup', side, i)) as [number, number, number];
      content = (
        <SuppurationRow siteOrder={siteDisplayOrder(fdi)}
          values={data[field]}
          side={side}
          onChange={(i, v) => {
            const cur = normalizeBoolTriple(data[field]);
            const next = (cur ? [...cur] : [false, false, false]) as BoolTriple;
            next[i] = v;
            onChange(fdi, field, next);
          }}
          onMarkBoth={(i) => {
            const curBop = normalizeBoolTriple(data[bopField]);
            const nextBop = (curBop ? [...curBop] : [false, false, false]) as BoolTriple;
            nextBop[i] = true;
            onChange(fdi, bopField, nextBop);
            const curSup = normalizeBoolTriple(data[field]);
            const nextSup = (curSup ? [...curSup] : [false, false, false]) as BoolTriple;
            nextSup[i] = true;
            onChange(fdi, field, nextSup);
          }}
          onNoSupAndNext={() => {
            onChange(fdi, field, [false, false, false]);
          }}
          onClearSide={() => onChange(fdi, field, null)}
          disabled={isIndicesDisabled}
          uncertain={uncertain?.[field]}
          tabIndices={tabs}
          entryLabels={siteEntryLabels(fdi, isUpper, side, m.supLabel, locale, m)}
        />
      );
      break;
    }
    case 'plq': {
      const plaque = normalizePlaque(data.plaque);
      if (side === 'buccal') {
        const tabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'pi', 'buccal', i)) as [number, number, number];
        content = (
          <PlaqueBuccalRow siteOrder={siteDisplayOrder(fdi)}
            values={[plaque[0], plaque[1], plaque[2]]}
            onChange={(i, v) => {
              const next = [...plaque] as PlaqueQuad;
              next[i] = v;
              onChange(fdi, 'plaque', next);
            }}
            disabled={isIndicesDisabled}
            uncertain={uncertain?.plaque ? [uncertain.plaque[0], uncertain.plaque[1], uncertain.plaque[2]] : undefined}
            tabIndices={tabs}
            entryLabels={siteEntryLabels(fdi, isUpper, 'buccal', m.piLabel, locale, m)}
          />
        );
      } else {
        const tab = getTabIndex(fdi, 'pi', 'lingual', 0);
        content = (
          <PlaqueLingualRow
            value={plaque[3]}
            onChange={(v) => {
              const next = [...plaque] as PlaqueQuad;
              next[3] = v;
              onChange(fdi, 'plaque', next);
            }}
            disabled={isIndicesDisabled}
            uncertain={uncertain?.plaque?.[3]}
            tabIndex={tab}
            entryLabel={`${fdi} ${sideName(isUpper, 'lingual', m)} ${m.piLabel}`}
          />
        );
      }
      break;
    }
    case 'furc': {
      const field = side === 'buccal' ? 'furcation_buccal' : 'furcation_lingual';
      const count = side === 'lingual' && isUpperMolar(fdi) ? 2 : 1;
      const furcVals = data[field] ?? Array<number | null>(count).fill(null);
      content = (
        <div className="furcation-placeholder">
          {hasFurcation && furcVals.map((_, i) => i)
            .sort((a, b) => (isRightSideTooth(fdi) ? b - a : a - b))
            .map((i) => { const v = furcVals[i]; return (
            <FurcationCell
              key={i}
              value={data.tooth_type === 'implant' ? null : v}
              onChange={(val) => {
                const next = [...furcVals];
                next[i] = val;
                onChange(fdi, field, next.every((x) => x == null) ? null : next);
              }}
              disabled={isFurcationDisabled}
              tabIndex={getTabIndex(fdi, 'furc', side, i)}
              dataSiteIndex={i}
              entryLabel={`${fdi} ${joinSideSite(isUpper, side, furcVals.length > 1 ? (i === 0 ? m.mesial : m.distal) : '', locale, m)} ${m.furcLabel}`}
            />
          ); })}
        </div>
      );
      break;
    }
    case 'svg': {
      content = (
        readOnly ? (
          <div className={`tooth-svg-slot ${cfg.className}`}>
            <ToothSvg fdi={fdi} side={side} toothType={data.tooth_type} invertLingual={invertLingual} />
            {isMissing && <span className="tooth-svg-missing-x">✕</span>}
          </div>
        ) : (
          <ToothTypePicker fdi={fdi} current={data.tooth_type} onChange={handleToothType}>
            <div className={`tooth-svg-slot ${cfg.className}`}>
              <ToothSvg fdi={fdi} side={side} toothType={data.tooth_type} invertLingual={invertLingual} />
              {isMissing && <span className="tooth-svg-missing-x">✕</span>}
            </div>
          </ToothTypePicker>
        )
      );
      break;
    }
    case 'fdi': {
      content = (
        <FdiNumber fdi={fdi} data={data} hideToothChart={hideToothChart} readOnly={readOnly} onTypeChange={handleToothType} />
      );
      break;
    }
    case 'mob': {
      const mobTabIndex = getTabIndex(fdi, 'mob', undefined, 0);
      content = (
        <MobilityCell
          value={data.mobility ?? null}
          onChange={(val) => onChange(fdi, 'mobility', val)}
          disabled={isMissing || readOnly}
          tabIndex={mobTabIndex}
          entryLabel={`${fdi} ${m.mobLabel}`}
        />
      );
      break;
    }
  }

  return (
    <div
      className={cellClass}
      data-fdi={fdi}
      onClick={onSelect ? () => onSelect(fdi) : undefined}
      title={onSelect ? `${fdi} ${m.historyCompare}` : undefined}
    >
      {content}
    </div>
  );
}, (prev, next) => (
  prev.fdi === next.fdi &&
  prev.isUpper === next.isUpper &&
  prev.row === next.row &&
  prev.side === next.side &&
  prev.onChange === next.onChange &&
  prev.data === next.data &&
  prev.uncertain === next.uncertain &&
  prev.readOnly === next.readOnly &&
  prev.invertLingual === next.invertLingual &&
  prev.hideToothChart === next.hideToothChart &&
  prev.bopVisible === next.bopVisible &&
  prev.selected === next.selected &&
  prev.onSelect === next.onSelect
));

// ─── Main ToothColumn ────────────────────────────────────────────────────────

export const ToothColumn = memo(({ fdi, data, isUpper, invertLingual = false, hideToothChart = false, visibleItems, entryOrder, uncertain, locale, messages, onChange }: ToothColumnProps) => {
  const outer = usePerioI18n();
  const outerEntryOrder = useEntryOrder();
  const effectiveEntryOrder = entryOrder ?? null;
  const entryOrderSig = entryOrder ? serializeEntryOrderKey(normalizeEntryOrder(entryOrder)) : '';
  const visibleItemsSig = normalizeVisibleItems(visibleItems).join(',');
  const localRankMap = useMemo(
    () => (entryOrder ? buildEntryRankMap(entryOrder, normalizeVisibleItems(visibleItems)) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entryOrderSig, visibleItemsSig],
  );
  const getTabIndex = useCallback(
    (tooth: number, metric: PerioItem, side?: 'buccal' | 'lingual', siteIdx = 0) =>
      localRankMap
        ? localRankMap.get(entryCellKey(tooth, metric, side, siteIdx)) ?? 0
        : outerEntryOrder.getTabIndex(tooth, metric, side, siteIdx),
    [localRankMap, outerEntryOrder],
  );
  const effectiveLocale = locale ?? outer.locale;
  const m = locale || messages
    ? resolvePerioMessages(effectiveLocale, messages)
    : outer.messages;
  const visible = new Set(normalizeVisibleItems(visibleItems));
  const isMissing = data.tooth_type === 'missing';
  const cfg = TOOTH_TYPE_CONFIG[data.tooth_type];
  const hasFurcation = isMolar(fdi);

  const isIndicesDisabled = ['missing', 'bridge', 'removable'].includes(data.tooth_type);
  const isFurcationDisabled = isIndicesDisabled || data.tooth_type === 'implant';

  // Default furcation arrays based on jaw/tooth type
  const buccalCount = 1; // always 1
  const lingualCount = isUpperMolar(fdi) ? 2 : 1;
  const defaultBuccal = Array<number | null>(buccalCount).fill(null);
  const defaultLingual = Array<number | null>(lingualCount).fill(null);

  const furcBuccal = data.furcation_buccal ?? defaultBuccal;
  const furcLingual = data.furcation_lingual ?? defaultLingual;

  // Stable callbacks
  const handleProbingBuccal = useCallback(
    (i: number, v: number | null) => {
      const next = [...data.probing_depth_buccal] as SiteTriple;
      next[i] = v;
      onChange(fdi, 'probing_depth_buccal', next);
    }, [fdi, onChange, data.probing_depth_buccal]);

  const handleBleedingBuccal = useCallback(
    (i: number, v: boolean) => {
      const cur = normalizeBoolTriple(data.bleeding_buccal);
      const next = (cur ? [...cur] : [false, false, false]) as BoolTriple;
      next[i] = v;
      onChange(fdi, 'bleeding_buccal', next);
    }, [fdi, onChange, data.bleeding_buccal]);

  const handleClearBleedingBuccal = useCallback(() => {
    onChange(fdi, 'bleeding_buccal', null);
  }, [fdi, onChange]);

  const handleRecessionBuccal = useCallback(
    (i: number, v: number | null) => {
      const next = [...data.recession_buccal] as SiteTriple;
      next[i] = v;
      onChange(fdi, 'recession_buccal', next);
    }, [fdi, onChange, data.recession_buccal]);

  const handleProbingLingual = useCallback(
    (i: number, v: number | null) => {
      const next = [...data.probing_depth_lingual] as SiteTriple;
      next[i] = v;
      onChange(fdi, 'probing_depth_lingual', next);
    }, [fdi, onChange, data.probing_depth_lingual]);

  const handleBleedingLingual = useCallback(
    (i: number, v: boolean) => {
      const cur = normalizeBoolTriple(data.bleeding_lingual);
      const next = (cur ? [...cur] : [false, false, false]) as BoolTriple;
      next[i] = v;
      onChange(fdi, 'bleeding_lingual', next);
    }, [fdi, onChange, data.bleeding_lingual]);

  const handleClearBleedingLingual = useCallback(() => {
    onChange(fdi, 'bleeding_lingual', null);
  }, [fdi, onChange]);

  const handleRecessionLingual = useCallback(
    (i: number, v: number | null) => {
      const next = [...data.recession_lingual] as SiteTriple;
      next[i] = v;
      onChange(fdi, 'recession_lingual', next);
    }, [fdi, onChange, data.recession_lingual]);

  const plaque = normalizePlaque(data.plaque);

  const handlePlaqueBuccal = useCallback(
    (i: number, v: BoolSiteValue) => {
      const next = [...normalizePlaque(data.plaque)] as PlaqueQuad;
      next[i] = v;
      onChange(fdi, 'plaque', next);
    }, [fdi, onChange, data.plaque]);

  const handlePlaqueLingual = useCallback(
    (v: BoolSiteValue) => {
      const next = [...normalizePlaque(data.plaque)] as PlaqueQuad;
      next[3] = v;
      onChange(fdi, 'plaque', next);
    }, [fdi, onChange, data.plaque]);

  const handleFurcBuccal = useCallback(
    (i: number, v: number | null) => {
      const next = [...furcBuccal];
      next[i] = v;
      onChange(fdi, 'furcation_buccal', next.every((x) => x == null) ? null : next);
    }, [fdi, onChange, furcBuccal]);

  const handleFurcLingual = useCallback(
    (i: number, v: number | null) => {
      const next = [...furcLingual];
      next[i] = v;
      onChange(fdi, 'furcation_lingual', next.every((x) => x == null) ? null : next);
    }, [fdi, onChange, furcLingual]);

  const handleToothType = useCallback(
    (t: ToothType) => {
      onChange(fdi, 'tooth_type', t);
      if (t === 'missing') {
        onChange(fdi, 'keratinized_tissue_width', null);
        onChange(fdi, 'bleeding_buccal', null);
        onChange(fdi, 'bleeding_lingual', null);
        onChange(fdi, 'suppuration_buccal', null);
        onChange(fdi, 'suppuration_lingual', null);
        onChange(fdi, 'plaque', [null, null, null, null]);
      } else if (t === 'implant') {
        onChange(fdi, 'furcation_buccal', null);
        onChange(fdi, 'furcation_lingual', null);
      }
    },
    [fdi, onChange]);

  const handleSupBuccal = useCallback(
    (i: number, v: boolean) => {
      const cur = normalizeBoolTriple(data.suppuration_buccal);
      const next = (cur ? [...cur] : [false, false, false]) as BoolTriple;
      next[i] = v;
      onChange(fdi, 'suppuration_buccal', next);
    }, [fdi, onChange, data.suppuration_buccal]);

  const handleSupLingual = useCallback(
    (i: number, v: boolean) => {
      const cur = normalizeBoolTriple(data.suppuration_lingual);
      const next = (cur ? [...cur] : [false, false, false]) as BoolTriple;
      next[i] = v;
      onChange(fdi, 'suppuration_lingual', next);
    }, [fdi, onChange, data.suppuration_lingual]);

  const handleSupBothBuccal = useCallback(
    (i: number) => {
      const curBop = normalizeBoolTriple(data.bleeding_buccal);
      const nextBop = (curBop ? [...curBop] : [false, false, false]) as BoolTriple;
      nextBop[i] = true;
      onChange(fdi, 'bleeding_buccal', nextBop);
      handleSupBuccal(i, true);
    }, [fdi, onChange, data.bleeding_buccal, handleSupBuccal]);

  const handleSupBothLingual = useCallback(
    (i: number) => {
      const curBop = normalizeBoolTriple(data.bleeding_lingual);
      const nextBop = (curBop ? [...curBop] : [false, false, false]) as BoolTriple;
      nextBop[i] = true;
      onChange(fdi, 'bleeding_lingual', nextBop);
      handleSupLingual(i, true);
    }, [fdi, onChange, data.bleeding_lingual, handleSupLingual]);

  const handleNoSupBuccal = useCallback(() => {
    onChange(fdi, 'suppuration_buccal', [false, false, false]);
  }, [fdi, onChange]);

  const handleNoSupLingual = useCallback(() => {
    onChange(fdi, 'suppuration_lingual', [false, false, false]);
  }, [fdi, onChange]);

  const handleClearSupBuccal = useCallback(() => {
    onChange(fdi, 'suppuration_buccal', null);
  }, [fdi, onChange]);

  const handleClearSupLingual = useCallback(() => {
    onChange(fdi, 'suppuration_lingual', null);
  }, [fdi, onChange]);

  const mobTabIndex = getTabIndex(fdi, 'mob', undefined, 0);
  const ktwTabIndex = getTabIndex(fdi, 'ktw', 'buccal', 0);
  const supBuccalTabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'sup', 'buccal', i)) as [number, number, number];
  const supLingualTabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'sup', 'lingual', i)) as [number, number, number];
  const pdBuccalTabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'pd', 'buccal', i)) as [number, number, number];
  const pdLingualTabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'pd', 'lingual', i)) as [number, number, number];
  const recBuccalTabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'gm', 'buccal', i)) as [number, number, number];
  const recLingualTabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'gm', 'lingual', i)) as [number, number, number];
  const bopBuccalTabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'bop', 'buccal', i)) as [number, number, number];
  const bopLingualTabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'bop', 'lingual', i)) as [number, number, number];
  const plqBuccalTabs: [number, number, number] = [0, 1, 2].map((i) => getTabIndex(fdi, 'pi', 'buccal', i)) as [number, number, number];
  const plqLingualTab = getTabIndex(fdi, 'pi', 'lingual', 0);

  const mobVal = data.mobility ?? null;

  const mobilityInput = (
    <MobilityCell
      value={mobVal}
      onChange={(val) => onChange(fdi, 'mobility', val)}
      disabled={isMissing}
      tabIndex={mobTabIndex}
      entryLabel={`${fdi} ${m.mobLabel}`}
    />
  );

  const renderToothSide = (side: 'buccal' | 'lingual') =>
    hideToothChart ? null : (
    <ToothTypePicker fdi={fdi} current={data.tooth_type} onChange={handleToothType}>
      <div className={`tooth-svg-slot ${cfg.className}`}>
        <ToothSvg fdi={fdi} side={side} toothType={data.tooth_type} invertLingual={invertLingual} />
        {isMissing && <span className="tooth-svg-missing-x">✕</span>}
      </div>
    </ToothTypePicker>
    );

  // Lingual entry rows: normal display matches the buccal order of the same
  // arch (upper PD first, lower FURC first); inverted display mirrors it.
  const lingualFurcation = (
    <div className="furcation-placeholder" key="furc">
      {hasFurcation &&
        furcLingual.map((_, i) => i)
          .sort((a, b) => (isRightSideTooth(fdi) ? b - a : a - b))
          .map((i) => { const v = furcLingual[i]; return (
          <FurcationCell
            key={i}
            value={data.tooth_type === 'implant' ? null : v}
            onChange={(val) => handleFurcLingual(i, val)}
            disabled={isFurcationDisabled}
            tabIndex={getTabIndex(fdi, 'furc', 'lingual', i)}
            dataSiteIndex={i}
            entryLabel={`${fdi} ${joinSideSite(isUpper, 'lingual', furcLingual.length > 1 ? (i === 0 ? m.mesial : m.distal) : '', effectiveLocale, m)} ${m.furcLabel}`}
          />
        ); })}
    </div>
  );
  const lingualPdFirstRows = [
    <ProbingRow siteOrder={siteDisplayOrder(fdi)} key="pd" values={data.probing_depth_lingual} bopValues={visible.has('bop') ? data.bleeding_lingual : undefined} onChange={handleProbingLingual} disabled={isIndicesDisabled} uncertain={uncertain?.probing_depth_lingual} tabIndices={pdLingualTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'lingual', m.pdLabel, effectiveLocale, m)} />,
    <RecessionRow siteOrder={siteDisplayOrder(fdi)} key="gm" values={data.recession_lingual} onChange={handleRecessionLingual} disabled={isIndicesDisabled} uncertain={uncertain?.recession_lingual} tabIndices={recLingualTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'lingual', m.gmLabel, effectiveLocale, m)} />,
    <BleedingRow siteOrder={siteDisplayOrder(fdi)} key="bop" values={data.bleeding_lingual} side="lingual" onChange={handleBleedingLingual} onClearSide={handleClearBleedingLingual} disabled={isIndicesDisabled} uncertain={uncertain?.bleeding_lingual} tabIndices={bopLingualTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'lingual', m.bopLabel, effectiveLocale, m)} />,
    <SuppurationRow siteOrder={siteDisplayOrder(fdi)} key="sup" values={data.suppuration_lingual} side="lingual" onChange={handleSupLingual} onMarkBoth={handleSupBothLingual} onNoSupAndNext={handleNoSupLingual} onClearSide={handleClearSupLingual} disabled={isIndicesDisabled} uncertain={uncertain?.suppuration_lingual} tabIndices={supLingualTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'lingual', m.supLabel, effectiveLocale, m)} />,
    <PlaqueLingualRow key="pi" value={plaque[3]} onChange={handlePlaqueLingual} disabled={isIndicesDisabled} uncertain={uncertain?.plaque?.[3]} tabIndex={plqLingualTab} entryLabel={`${fdi} ${sideName(isUpper, 'lingual', m)} ${m.piLabel}`} />,
    lingualFurcation,
  ];
  const lingualPdFirst = isUpper !== invertLingual;
  const lingualShown = lingualPdFirstRows.filter((row) =>
    visible.has(row.key as PerioItem));
  const lingualRows = lingualPdFirst ? lingualShown : [...lingualShown].reverse();
  const buccalFurcation = visible.has('furc') ? (
    <div className="furcation-placeholder">
      {hasFurcation && (
        <FurcationCell value={data.tooth_type === 'implant' ? null : furcBuccal[0]} onChange={v => handleFurcBuccal(0, v)} disabled={isFurcationDisabled} tabIndex={getTabIndex(fdi, 'furc', 'buccal', 0)} dataSiteIndex={0} entryLabel={`${fdi} ${m.buccal} ${m.furcLabel}`} />
      )}
    </div>
  ) : null;

  // Furcation rendered inline within each side's section
  return (
    <PerioI18nProvider locale={locale ?? outer.locale} messages={messages}>
    <OptionalEntryOrderProvider entryOrder={effectiveEntryOrder} visibleItems={visibleItems}>
    <TouchKeypadProvider>
    <div className={`perio-tooth-col ${data.tooth_type !== 'natural' ? data.tooth_type : ''}`}>
      {isUpper ? (
        <>
          {/* Buccal section (top for upper) */}
          {visible.has('pd') ? (
          <ProbingRow siteOrder={siteDisplayOrder(fdi)} values={data.probing_depth_buccal} bopValues={visible.has('bop') ? data.bleeding_buccal : undefined} onChange={handleProbingBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.probing_depth_buccal} tabIndices={pdBuccalTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'buccal', m.pdLabel, effectiveLocale, m)} />
          ) : null}
          {visible.has('gm') ? (
          <RecessionRow siteOrder={siteDisplayOrder(fdi)} values={data.recession_buccal} onChange={handleRecessionBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.recession_buccal} tabIndices={recBuccalTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'buccal', m.gmLabel, effectiveLocale, m)} />
          ) : null}
          {visible.has('ktw') ? (
          <KtwCell value={data.keratinized_tissue_width ?? null} isImplant={data.tooth_type === 'implant'} onChange={(val) => onChange(fdi, 'keratinized_tissue_width', val)} disabled={isIndicesDisabled} tabIndex={ktwTabIndex} entryLabel={`${fdi} ${data.tooth_type === 'implant' ? 'KMW' : m.ktwLabel}`} />
          ) : null}
          {visible.has('bop') ? (
          <BleedingRow siteOrder={siteDisplayOrder(fdi)} values={data.bleeding_buccal} side="buccal" onChange={handleBleedingBuccal} onClearSide={handleClearBleedingBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.bleeding_buccal} tabIndices={bopBuccalTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'buccal', m.bopLabel, effectiveLocale, m)} />
          ) : null}
          {visible.has('sup') ? (
          <SuppurationRow siteOrder={siteDisplayOrder(fdi)} values={data.suppuration_buccal} side="buccal" onChange={handleSupBuccal} onMarkBoth={handleSupBothBuccal} onNoSupAndNext={handleNoSupBuccal} onClearSide={handleClearSupBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.suppuration_buccal} tabIndices={supBuccalTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'buccal', m.supLabel, effectiveLocale, m)} />
          ) : null}
          {visible.has('pi') ? (
          <PlaqueBuccalRow siteOrder={siteDisplayOrder(fdi)} values={[plaque[0], plaque[1], plaque[2]]} onChange={handlePlaqueBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.plaque ? [uncertain.plaque[0], uncertain.plaque[1], uncertain.plaque[2]] : undefined} tabIndices={plqBuccalTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'buccal', m.piLabel, effectiveLocale, m)} />
          ) : null}
          {/* Buccal furcation placeholder — fixed height for all teeth */}
          {buccalFurcation}
          {renderToothSide('buccal')}
          {/* Center: FDI + type badge + mobility */}
          <FdiNumber fdi={fdi} data={data} hideToothChart={hideToothChart} onTypeChange={handleToothType} />
          {visible.has('mob') ? mobilityInput : null}
          {renderToothSide('lingual')}
          {lingualRows}
        </>
      ) : (
        <>
          {lingualRows}
          {renderToothSide('lingual')}
          {/* Center: FDI + type badge + mobility */}
          <FdiNumber fdi={fdi} data={data} hideToothChart={hideToothChart} onTypeChange={handleToothType} />
          {visible.has('mob') ? mobilityInput : null}
          {renderToothSide('buccal')}
          {/* Buccal furcation placeholder — fixed height */}
          {buccalFurcation}
          {/* Buccal section (bottom for lower) */}
          {visible.has('pi') ? (
          <PlaqueBuccalRow siteOrder={siteDisplayOrder(fdi)} values={[plaque[0], plaque[1], plaque[2]]} onChange={handlePlaqueBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.plaque ? [uncertain.plaque[0], uncertain.plaque[1], uncertain.plaque[2]] : undefined} tabIndices={plqBuccalTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'buccal', m.piLabel, effectiveLocale, m)} />
          ) : null}
          {visible.has('sup') ? (
          <SuppurationRow siteOrder={siteDisplayOrder(fdi)} values={data.suppuration_buccal} side="buccal" onChange={handleSupBuccal} onMarkBoth={handleSupBothBuccal} onNoSupAndNext={handleNoSupBuccal} onClearSide={handleClearSupBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.suppuration_buccal} tabIndices={supBuccalTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'buccal', m.supLabel, effectiveLocale, m)} />
          ) : null}
          {visible.has('bop') ? (
          <BleedingRow siteOrder={siteDisplayOrder(fdi)} values={data.bleeding_buccal} side="buccal" onChange={handleBleedingBuccal} onClearSide={handleClearBleedingBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.bleeding_buccal} tabIndices={bopBuccalTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'buccal', m.bopLabel, effectiveLocale, m)} />
          ) : null}
          {visible.has('ktw') ? (
          <KtwCell value={data.keratinized_tissue_width ?? null} isImplant={data.tooth_type === 'implant'} onChange={(val) => onChange(fdi, 'keratinized_tissue_width', val)} disabled={isIndicesDisabled} tabIndex={ktwTabIndex} entryLabel={`${fdi} ${data.tooth_type === 'implant' ? 'KMW' : m.ktwLabel}`} />
          ) : null}
          {visible.has('gm') ? (
          <RecessionRow siteOrder={siteDisplayOrder(fdi)} values={data.recession_buccal} onChange={handleRecessionBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.recession_buccal} tabIndices={recBuccalTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'buccal', m.gmLabel, effectiveLocale, m)} />
          ) : null}
          {visible.has('pd') ? (
          <ProbingRow siteOrder={siteDisplayOrder(fdi)} values={data.probing_depth_buccal} bopValues={visible.has('bop') ? data.bleeding_buccal : undefined} onChange={handleProbingBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.probing_depth_buccal} tabIndices={pdBuccalTabs} entryLabels={siteEntryLabels(fdi, isUpper, 'buccal', m.pdLabel, effectiveLocale, m)} />
          ) : null}
        </>
      )}
    </div>
    </TouchKeypadProvider>
    </OptionalEntryOrderProvider>
    </PerioI18nProvider>
  );
}, (prev, next) => {
  return prev.fdi === next.fdi &&
    prev.isUpper === next.isUpper &&
    prev.onChange === next.onChange &&
    prev.data === next.data &&
    prev.uncertain === next.uncertain &&
    prev.invertLingual === next.invertLingual &&
    prev.hideToothChart === next.hideToothChart &&
    prev.locale === next.locale &&
    prev.messages === next.messages &&
    prev.entryOrder === next.entryOrder &&
    normalizeVisibleItems(prev.visibleItems).join() ===
      normalizeVisibleItems(next.visibleItems).join();
});

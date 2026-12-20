import React, { useCallback, memo, useRef, useState } from 'react';
import { Popover } from 'antd';
import { ToothSvg } from './ToothSvg';
import {
  isMolar, isUpperMolar,
  LOWER_TEETH_LEFT_TO_RIGHT,
  normalizePlaque,
  TOOTH_TYPE_CONFIG,
  UPPER_TEETH_LEFT_TO_RIGHT,
} from './types';
import type { SiteTriple, ToothData, ToothType, ToothUncertain } from './types';
import { computeCalValue } from './calValue';
import { gmShortcutValue } from './gmEntry';

interface ToothColumnProps {
  fdi: number;
  data: ToothData;
  isUpper: boolean;
  uncertain?: ToothUncertain;
  onChange: (
    fdi: number,
    field: keyof ToothData,
    value: ToothType | number | null | number[] | Array<number | null> | boolean[],
  ) => void;
}

// Roman numeral display for furcation
const FURCATION_LABELS = ['0', 'I', 'II', 'III'];

function getSiteTabIndex(
  base: number,
  fdi: number,
  isUpper: boolean,
  side: 'buccal' | 'lingual',
  siteIdx: number,
  siteCount = 3,
): number {
  const teeth = isUpper ? UPPER_TEETH_LEFT_TO_RIGHT : LOWER_TEETH_LEFT_TO_RIGHT;
  const toothPos = teeth.indexOf(fdi);
  const archOffset = isUpper ? 0 : 96;
  if (side === 'buccal') {
    return base + archOffset + toothPos * 3 + siteIdx;
  }
  return base + archOffset + 48 + (15 - toothPos) * 3 + (siteCount - 1 - siteIdx);
}

function focusNextTabIndex(currentTabIndex?: number) {
  if (currentTabIndex == null || currentTabIndex < 1) return;
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>('[tabindex]'),
  )
    .filter((el) => el.tabIndex > currentTabIndex && !(el as HTMLInputElement).disabled)
    .sort((a, b) => a.tabIndex - b.tabIndex);
  const next = candidates[0];
  if (next) next.focus();
}

// ─── Memoized sub-components ─────────────────────────────────────────────────

// BOP/PI dot. Tapping Ctrl toggles, but Ctrl as part of a chord
// (Ctrl+Z undo, Ctrl+digit) must not: toggle only on Ctrl keyup when no
// other key was pressed while Ctrl was held. Space/Enter also toggle.
const EntryDot = memo(({ className, active, uncertain, disabled, tabIndex, onToggle }: {
  className: string;
  active: boolean;
  uncertain?: boolean;
  disabled?: boolean;
  tabIndex?: number;
  onToggle: () => void;
}) => {
  const chordRef = useRef(false);
  return (
    <div
      className={`${className} ${active ? 'active' : ''} ${uncertain ? 'uncertain' : ''}`.trim()}
      tabIndex={disabled ? -1 : (tabIndex ?? 0)}
      data-perio-entry="true"
      onClick={() => !disabled && onToggle()}
      onKeyDown={e => {
        if (disabled) return;
        if (e.key === 'Control') { chordRef.current = false; return; }
        if (e.ctrlKey || e.metaKey || e.altKey) { chordRef.current = true; return; }
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          if (!e.repeat) onToggle();
        }
      }}
      onKeyUp={e => {
        if (disabled || e.key !== 'Control' || chordRef.current) return;
        e.preventDefault();
        onToggle();
      }}
    />
  );
});

const ProbingRow = memo(({ values, onChange, disabled, uncertain, tabIndices }: {
  values: SiteTriple;
  onChange: (idx: number, val: number | null) => void;
  disabled?: boolean;
  uncertain?: [boolean, boolean, boolean];
  tabIndices?: [number, number, number];
}) => (
  <div className="three-cell-row">
    {values.map((v, i) => (
      <input
        key={i}
        type="text"
        readOnly
        inputMode="none"
        data-perio-entry="true"
        value={v == null ? '' : v}
        tabIndex={tabIndices?.[i]}
        className={`${v != null && v >= 4 ? 'abnormal' : ''} ${v != null && String(v).length >= 2 ? 'two-digit' : ''} ${uncertain?.[i] ? 'uncertain' : ''}`.trim()}
        disabled={disabled}
        onKeyDown={e => {
          if (disabled || e.altKey || e.metaKey) return;
          if (e.key === 'Backspace' || e.key === 'Delete') {
            e.preventDefault();
            onChange(i, null);
            return;
          }
          if (!/^[0-9]$/.test(e.key)) return; // Ctrl+Z/Y bubble to host undo/redo
          e.preventDefault();
          const val = (e.ctrlKey ? 10 : 0) + Number(e.key);
          onChange(i, val);
          focusNextTabIndex(tabIndices?.[i]);
        }}
      />
    ))}
  </div>
));

const BleedingRow = memo(({ values, onChange, disabled, uncertain, tabIndices }: {
  values: [boolean, boolean, boolean];
  onChange: (idx: number, val: boolean) => void;
  disabled?: boolean;
  uncertain?: [boolean, boolean, boolean];
  tabIndices?: [number, number, number];
}) => (
  <div className="bleeding-row" style={{ pointerEvents: disabled ? 'none' : 'auto' }}>
    {values.map((v, i) => (
      <EntryDot key={i} className="bleed-dot" active={v} uncertain={uncertain?.[i]}
        disabled={disabled} tabIndex={tabIndices?.[i]}
        onToggle={() => { onChange(i, !v); focusNextTabIndex(tabIndices?.[i]); }} />
    ))}
  </div>
));

const PlaqueBuccalRow = memo(({ values, onChange, disabled, uncertain, tabIndices }: {
  values: [boolean, boolean, boolean];
  onChange: (idx: number, val: boolean) => void;
  disabled?: boolean;
  uncertain?: [boolean, boolean, boolean];
  tabIndices?: [number, number, number];
}) => (
  <div className="plaque-row" style={{ pointerEvents: disabled ? 'none' : 'auto' }}>
    {values.map((v, i) => (
      <EntryDot key={i} className="plaque-dot" active={v} uncertain={uncertain?.[i]}
        disabled={disabled} tabIndex={tabIndices?.[i]}
        onToggle={() => { onChange(i, !v); focusNextTabIndex(tabIndices?.[i]); }} />
    ))}
  </div>
));

const PlaqueLingualRow = memo(({ value, onChange, disabled, uncertain, tabIndex }: {
  value: boolean;
  onChange: (val: boolean) => void;
  disabled?: boolean;
  uncertain?: boolean;
  tabIndex?: number;
}) => (
  <div className="plaque-row plaque-row-lingual" style={{ pointerEvents: disabled ? 'none' : 'auto' }}>
    <EntryDot className="plaque-dot" active={value} uncertain={uncertain}
      disabled={disabled} tabIndex={tabIndex}
      onToggle={() => { onChange(!value); focusNextTabIndex(tabIndex); }} />
  </div>
));

// GM cell: blank (null) is unrecorded, 0 is a measured margin at the CEJ,
// negative is coronal to the CEJ. Entry: see gmShortcutValue tiers,
// or type "-" then a digit.
const GmCell = memo(({ value, onChange, disabled, uncertain, tabIndex }: {
  value: number | null;
  onChange: (val: number | null) => void;
  disabled?: boolean;
  uncertain?: boolean;
  tabIndex?: number;
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (val: number | null) => {
    setDraft(null);
    onChange(val == null ? null : Math.min(20, Math.max(-19, val)));
  };
  return (
    <input
      type="text"
      readOnly
      inputMode="none"
      data-perio-entry="true"
      value={draft ?? (value == null ? '' : value)}
      tabIndex={tabIndex}
      className={`${value != null && String(value).length >= 2 ? 'two-digit' : ''} ${uncertain ? 'uncertain' : ''}`.trim()}
      disabled={disabled}
      onBlur={() => setDraft(null)}
      onKeyDown={e => {
        if (disabled || e.metaKey) return;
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
        focusNextTabIndex(tabIndex);
      }}
    />
  );
});

const RecessionRow = memo(({ values, onChange, disabled, uncertain, tabIndices }: {
  values: SiteTriple;
  onChange: (idx: number, val: number | null) => void;
  disabled?: boolean;
  uncertain?: [boolean, boolean, boolean];
  tabIndices?: [number, number, number];
}) => (
  <div className="three-cell-row">
    {values.map((v, i) => (
      <GmCell
        key={i}
        value={v}
        onChange={(val) => onChange(i, val)}
        disabled={disabled}
        uncertain={uncertain?.[i]}
        tabIndex={tabIndices?.[i]}
      />
    ))}
  </div>
));

// Single grade cell: click to cycle blank→0→I→II→III→blank, or press 0/1/2/3 key.
// Blank (null) means not recorded; explicit 0 is a recorded grade.
const FurcationCell = memo(({ value, onChange, disabled, tabIndex }: {
  value: number | null;
  onChange: (val: number | null) => void;
  disabled?: boolean;
  tabIndex?: number;
}) => {
  const cycle = () => !disabled && onChange(value == null ? 0 : value >= 3 ? null : value + 1);
  const handleKey = (e: React.KeyboardEvent) => {
    if (disabled || e.ctrlKey || e.metaKey || e.altKey) return;
    const n = parseInt(e.key);
    if (n >= 0 && n <= 3) {
      onChange(n);
      focusNextTabIndex(tabIndex);
    }
  };
  return (
    <div
      className={`furcation-btn ${value != null && value > 0 ? `f${value}` : ''}`}
      onClick={cycle}
      onKeyDown={handleKey}
      tabIndex={disabled ? -1 : (tabIndex ?? 0)}
      style={{ userSelect: 'none', cursor: disabled ? 'not-allowed' : 'pointer' }}
    >
      {value == null ? '' : FURCATION_LABELS[value]}
    </div>
  );
});

const ToothTypePicker = memo(({ current, onChange, children }: {
  current: ToothType;
  onChange: (t: ToothType) => void;
  children: React.ReactNode;
}) => {
  const content = (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, width: 180 }}>
      {(Object.keys(TOOTH_TYPE_CONFIG) as ToothType[]).map(type => (
        <div
          key={type}
          onClick={() => onChange(type)}
          style={{
            padding: '4px 8px',
            borderRadius: 4,
            cursor: 'pointer',
            background: current === type ? '#e6f4ff' : '#f5f5f5',
            border: current === type ? '1px solid #1677ff' : '1px solid transparent',
            fontSize: 11,
            whiteSpace: 'nowrap',
          }}
        >
          {TOOTH_TYPE_CONFIG[type].symbol} {TOOTH_TYPE_CONFIG[type].label}
        </div>
      ))}
    </div>
  );
  return (
    <Popover content={content} title="牙齿类型" trigger="click" placement="bottom">
      {children}
    </Popover>
  );
});

// ─── Row-oriented cell for PerioChartBoard ──────────────────────────────────

export type ToothRowKind = 'pd' | 'rec' | 'cal' | 'bop' | 'plq' | 'furc' | 'svg' | 'fdi' | 'mob';

const CalRow = memo(({ pdValues, gmValues, disabled }: {
  pdValues: SiteTriple;
  gmValues: SiteTriple;
  disabled?: boolean;
}) => (
  <div className="three-cell-row cal-row" aria-hidden="true">
    {pdValues.map((pd, i) => {
      const cal = disabled ? null : computeCalValue(pd, gmValues[i]);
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
  uncertain?: ToothUncertain;
  onChange: (
    fdi: number,
    field: keyof ToothData,
    value: ToothType | number | null | number[] | Array<number | null> | boolean[],
  ) => void;
}

export const ToothRowCell = memo(({ fdi, data, isUpper, row, side = 'buccal', readOnly = false, uncertain, onChange }: ToothRowCellProps) => {
  const isMissing = data.tooth_type === 'missing';
  const cfg = TOOTH_TYPE_CONFIG[data.tooth_type];
  const hasFurcation = isMolar(fdi);
  const isIndicesDisabled =
    readOnly || ['missing', 'bridge', 'removable'].includes(data.tooth_type);
  const isFurcationDisabled = isIndicesDisabled || data.tooth_type === 'implant';

  const handleToothType = useCallback(
    (t: ToothType) => onChange(fdi, 'tooth_type', t),
    [fdi, onChange],
  );

  const cellClass = `perio-tooth-cell row-${row} ${data.tooth_type !== 'natural' ? data.tooth_type : ''}`.trim();

  let content: React.ReactNode = null;

  switch (row) {
    case 'pd': {
      const field = side === 'buccal' ? 'probing_depth_buccal' : 'probing_depth_lingual';
      const values = data[field];
      const tabs: [number, number, number] = [0, 1, 2].map((i) => getSiteTabIndex(1, fdi, isUpper, side, i)) as [number, number, number];
      content = (
        <ProbingRow
          values={values}
          onChange={(i, v) => {
            const next = [...values] as SiteTriple;
            next[i] = v;
            onChange(fdi, field, next);
          }}
          disabled={isIndicesDisabled}
          uncertain={uncertain?.[field]}
          tabIndices={tabs}
        />
      );
      break;
    }
    case 'rec': {
      const field = side === 'buccal' ? 'recession_buccal' : 'recession_lingual';
      const values = data[field];
      const tabs: [number, number, number] = [0, 1, 2].map((i) => getSiteTabIndex(201, fdi, isUpper, side, i)) as [number, number, number];
      content = (
        <RecessionRow
          values={values}
          onChange={(i, v) => {
            const next = [...values] as SiteTriple;
            next[i] = v;
            onChange(fdi, field, next);
          }}
          disabled={isIndicesDisabled}
          uncertain={uncertain?.[field]}
          tabIndices={tabs}
        />
      );
      break;
    }
    case 'cal': {
      const pdField = side === 'buccal' ? 'probing_depth_buccal' : 'probing_depth_lingual';
      const gmField = side === 'buccal' ? 'recession_buccal' : 'recession_lingual';
      content = (
        <CalRow pdValues={data[pdField]} gmValues={data[gmField]} disabled={['missing', 'bridge', 'removable'].includes(data.tooth_type)} />
      );
      break;
    }
    case 'bop': {
      const field = side === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual';
      const values = data[field];
      const tabs: [number, number, number] = [0, 1, 2].map((i) => getSiteTabIndex(401, fdi, isUpper, side, i)) as [number, number, number];
      content = (
        <BleedingRow
          values={values}
          onChange={(i, v) => {
            const next = [...values] as [boolean, boolean, boolean];
            next[i] = v;
            onChange(fdi, field, next);
          }}
          disabled={isIndicesDisabled}
          uncertain={uncertain?.[field]}
          tabIndices={tabs}
        />
      );
      break;
    }
    case 'plq': {
      const plaque = normalizePlaque(data.plaque);
      if (side === 'buccal') {
        const tabs: [number, number, number] = [0, 1, 2].map((i) => getSiteTabIndex(601, fdi, isUpper, 'buccal', i)) as [number, number, number];
        content = (
          <PlaqueBuccalRow
            values={[plaque[0], plaque[1], plaque[2]]}
            onChange={(i, v) => {
              const next = [...plaque] as [boolean, boolean, boolean, boolean];
              next[i] = v;
              onChange(fdi, 'plaque', next);
            }}
            disabled={isIndicesDisabled}
            uncertain={uncertain?.plaque ? [uncertain.plaque[0], uncertain.plaque[1], uncertain.plaque[2]] : undefined}
            tabIndices={tabs}
          />
        );
      } else {
        const tab = getSiteTabIndex(601, fdi, isUpper, 'lingual', 0, 1);
        content = (
          <PlaqueLingualRow
            value={plaque[3]}
            onChange={(v) => {
              const next = [...plaque] as [boolean, boolean, boolean, boolean];
              next[3] = v;
              onChange(fdi, 'plaque', next);
            }}
            disabled={isIndicesDisabled}
            uncertain={uncertain?.plaque?.[3]}
            tabIndex={tab}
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
          {hasFurcation && furcVals.map((v, i) => (
            <FurcationCell
              key={i}
              value={v}
              onChange={(val) => {
                const next = [...furcVals];
                next[i] = val;
                onChange(fdi, field, next.every((x) => x == null) ? null : next);
              }}
              disabled={isFurcationDisabled}
              tabIndex={getSiteTabIndex(801, fdi, isUpper, side, i, furcVals.length)}
            />
          ))}
        </div>
      );
      break;
    }
    case 'svg': {
      content = (
        readOnly ? (
          <div className={`tooth-svg-slot ${cfg.className}`}>
            <ToothSvg fdi={fdi} side={side} toothType={data.tooth_type} />
            {isMissing && <span className="tooth-svg-missing-x">✕</span>}
          </div>
        ) : (
          <ToothTypePicker current={data.tooth_type} onChange={handleToothType}>
            <div className={`tooth-svg-slot ${cfg.className}`}>
              <ToothSvg fdi={fdi} side={side} toothType={data.tooth_type} />
              {isMissing && <span className="tooth-svg-missing-x">✕</span>}
            </div>
          </ToothTypePicker>
        )
      );
      break;
    }
    case 'fdi': {
      content = <div className="tooth-fdi">{fdi}</div>;
      break;
    }
    case 'mob': {
      const mobTabIndex = 1001 + (isUpper ? 0 : 16) + (isUpper ? UPPER_TEETH_LEFT_TO_RIGHT : LOWER_TEETH_LEFT_TO_RIGHT).indexOf(fdi);
      const mobVal = data.mobility ?? null;
      content = (
        <div
          className={`furcation-btn ${mobVal != null && mobVal > 0 ? `f${mobVal}` : ''}`}
          onClick={() =>
            !isMissing && !readOnly &&
            onChange(fdi, 'mobility', mobVal == null ? 0 : mobVal >= 3 ? null : mobVal + 1)
          }
          onKeyDown={e => {
            if (isMissing || readOnly || e.ctrlKey || e.metaKey || e.altKey) return;
            const n = parseInt(e.key);
            if (n >= 0 && n <= 3) {
              onChange(fdi, 'mobility', n);
              focusNextTabIndex(mobTabIndex);
            }
          }}
          tabIndex={isMissing || readOnly ? -1 : mobTabIndex}
          style={{ userSelect: 'none', cursor: isMissing ? 'not-allowed' : 'pointer' }}
        >
          {mobVal == null ? '' : FURCATION_LABELS[mobVal]}
        </div>
      );
      break;
    }
  }

  return <div className={cellClass}>{content}</div>;
}, (prev, next) => (
  prev.fdi === next.fdi &&
  prev.isUpper === next.isUpper &&
  prev.row === next.row &&
  prev.side === next.side &&
  prev.onChange === next.onChange &&
  prev.data === next.data &&
  prev.uncertain === next.uncertain &&
  prev.readOnly === next.readOnly
));

// ─── Main ToothColumn ────────────────────────────────────────────────────────

export const ToothColumn = memo(({ fdi, data, isUpper, uncertain, onChange }: ToothColumnProps) => {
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
      const next = [...data.bleeding_buccal] as [boolean, boolean, boolean];
      next[i] = v;
      onChange(fdi, 'bleeding_buccal', next);
    }, [fdi, onChange, data.bleeding_buccal]);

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
      const next = [...data.bleeding_lingual] as [boolean, boolean, boolean];
      next[i] = v;
      onChange(fdi, 'bleeding_lingual', next);
    }, [fdi, onChange, data.bleeding_lingual]);

  const handleRecessionLingual = useCallback(
    (i: number, v: number | null) => {
      const next = [...data.recession_lingual] as SiteTriple;
      next[i] = v;
      onChange(fdi, 'recession_lingual', next);
    }, [fdi, onChange, data.recession_lingual]);

  const plaque = normalizePlaque(data.plaque);

  const handlePlaqueBuccal = useCallback(
    (i: number, v: boolean) => {
      const next = [...normalizePlaque(data.plaque)] as [boolean, boolean, boolean, boolean];
      next[i] = v;
      onChange(fdi, 'plaque', next);
    }, [fdi, onChange, data.plaque]);

  const handlePlaqueLingual = useCallback(
    (v: boolean) => {
      const next = [...normalizePlaque(data.plaque)] as [boolean, boolean, boolean, boolean];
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
    (t: ToothType) => onChange(fdi, 'tooth_type', t),
    [fdi, onChange]);

  const mobTabIndex = 1001 + (isUpper ? 0 : 16) + (isUpper ? UPPER_TEETH_LEFT_TO_RIGHT : LOWER_TEETH_LEFT_TO_RIGHT).indexOf(fdi);
  const pdBuccalTabs: [number, number, number] = [0, 1, 2].map((i) => getSiteTabIndex(1, fdi, isUpper, 'buccal', i)) as [number, number, number];
  const pdLingualTabs: [number, number, number] = [0, 1, 2].map((i) => getSiteTabIndex(1, fdi, isUpper, 'lingual', i)) as [number, number, number];
  const recBuccalTabs: [number, number, number] = [0, 1, 2].map((i) => getSiteTabIndex(201, fdi, isUpper, 'buccal', i)) as [number, number, number];
  const recLingualTabs: [number, number, number] = [0, 1, 2].map((i) => getSiteTabIndex(201, fdi, isUpper, 'lingual', i)) as [number, number, number];
  const bopBuccalTabs: [number, number, number] = [0, 1, 2].map((i) => getSiteTabIndex(401, fdi, isUpper, 'buccal', i)) as [number, number, number];
  const bopLingualTabs: [number, number, number] = [0, 1, 2].map((i) => getSiteTabIndex(401, fdi, isUpper, 'lingual', i)) as [number, number, number];
  const plqBuccalTabs: [number, number, number] = [0, 1, 2].map((i) => getSiteTabIndex(601, fdi, isUpper, 'buccal', i)) as [number, number, number];
  const plqLingualTab = getSiteTabIndex(601, fdi, isUpper, 'lingual', 0, 1);

  const mobVal = data.mobility ?? null;

  const mobilityInput = (
    <div
      className={`furcation-btn ${mobVal != null && mobVal > 0 ? `f${mobVal}` : ''}`}
      onClick={() =>
        !isMissing &&
        onChange(fdi, 'mobility', mobVal == null ? 0 : mobVal >= 3 ? null : mobVal + 1)
      }
      onKeyDown={e => {
        if (isMissing || e.ctrlKey || e.metaKey || e.altKey) return;
        const n = parseInt(e.key);
        if (n >= 0 && n <= 3) {
          onChange(fdi, 'mobility', n);
          focusNextTabIndex(mobTabIndex);
        }
      }}
      tabIndex={isMissing ? -1 : mobTabIndex}
      style={{ userSelect: 'none', cursor: isMissing ? 'not-allowed' : 'pointer' }}
    >
      {mobVal == null ? '' : FURCATION_LABELS[mobVal]}
    </div>
  );

  const renderToothSide = (side: 'buccal' | 'lingual') => (
    <ToothTypePicker current={data.tooth_type} onChange={handleToothType}>
      <div className={`tooth-svg-slot ${cfg.className}`}>
        <ToothSvg fdi={fdi} side={side} toothType={data.tooth_type} />
        {isMissing && <span className="tooth-svg-missing-x">✕</span>}
      </div>
    </ToothTypePicker>
  );

  // Furcation rendered inline within each side's section
  return (
    <div className={`perio-tooth-col ${data.tooth_type !== 'natural' ? data.tooth_type : ''}`}>
      {isUpper ? (
        <>
          {/* Buccal section (top for upper) */}
          <ProbingRow values={data.probing_depth_buccal} onChange={handleProbingBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.probing_depth_buccal} tabIndices={pdBuccalTabs} />
          <RecessionRow values={data.recession_buccal} onChange={handleRecessionBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.recession_buccal} tabIndices={recBuccalTabs} />
          <BleedingRow values={data.bleeding_buccal} onChange={handleBleedingBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.bleeding_buccal} tabIndices={bopBuccalTabs} />
          <PlaqueBuccalRow values={[plaque[0], plaque[1], plaque[2]]} onChange={handlePlaqueBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.plaque ? [uncertain.plaque[0], uncertain.plaque[1], uncertain.plaque[2]] : undefined} tabIndices={plqBuccalTabs} />
          {/* Buccal furcation placeholder — fixed height for all teeth */}
          <div className="furcation-placeholder">
            {hasFurcation && (
              <FurcationCell value={furcBuccal[0]} onChange={v => handleFurcBuccal(0, v)} disabled={isFurcationDisabled} tabIndex={getSiteTabIndex(801, fdi, isUpper, 'buccal', 0, 1)} />
            )}
          </div>
          {renderToothSide('buccal')}
          {/* Center: FDI + type badge + mobility */}
          <div className="tooth-fdi">{fdi}</div>
          {mobilityInput}
          {renderToothSide('lingual')}
          {/* Lingual furcation placeholder — fixed height for all teeth */}
          <div className="furcation-placeholder">
            {hasFurcation && (
              furcLingual.map((v, i) => (
                <FurcationCell
                  key={i}
                  value={v}
                  onChange={val => handleFurcLingual(i, val)}
                  disabled={isFurcationDisabled}
                  tabIndex={getSiteTabIndex(801, fdi, isUpper, 'lingual', i, furcLingual.length)}
                />
              ))
            )}
          </div>
          {/* Lingual section (bottom for upper) */}
          <PlaqueLingualRow value={plaque[3]} onChange={handlePlaqueLingual} disabled={isIndicesDisabled} uncertain={uncertain?.plaque?.[3]} tabIndex={plqLingualTab} />
          <BleedingRow values={data.bleeding_lingual} onChange={handleBleedingLingual} disabled={isIndicesDisabled} uncertain={uncertain?.bleeding_lingual} tabIndices={bopLingualTabs} />
          <RecessionRow values={data.recession_lingual} onChange={handleRecessionLingual} disabled={isIndicesDisabled} uncertain={uncertain?.recession_lingual} tabIndices={recLingualTabs} />
          <ProbingRow values={data.probing_depth_lingual} onChange={handleProbingLingual} disabled={isIndicesDisabled} uncertain={uncertain?.probing_depth_lingual} tabIndices={pdLingualTabs} />
        </>
      ) : (
        <>
          {/* Lingual section (top for lower) */}
          <ProbingRow values={data.probing_depth_lingual} onChange={handleProbingLingual} disabled={isIndicesDisabled} uncertain={uncertain?.probing_depth_lingual} tabIndices={pdLingualTabs} />
          <RecessionRow values={data.recession_lingual} onChange={handleRecessionLingual} disabled={isIndicesDisabled} uncertain={uncertain?.recession_lingual} tabIndices={recLingualTabs} />
          <BleedingRow values={data.bleeding_lingual} onChange={handleBleedingLingual} disabled={isIndicesDisabled} uncertain={uncertain?.bleeding_lingual} tabIndices={bopLingualTabs} />
          <PlaqueLingualRow value={plaque[3]} onChange={handlePlaqueLingual} disabled={isIndicesDisabled} uncertain={uncertain?.plaque?.[3]} tabIndex={plqLingualTab} />
          {/* Lingual furcation placeholder — fixed height */}
          <div className="furcation-placeholder">
            {hasFurcation && (
              <FurcationCell value={furcLingual[0]} onChange={v => handleFurcLingual(0, v)} disabled={isFurcationDisabled} tabIndex={getSiteTabIndex(801, fdi, isUpper, 'lingual', 0, 1)} />
            )}
          </div>
          {renderToothSide('lingual')}
          {/* Center: FDI + type badge + mobility */}
          <div className="tooth-fdi">{fdi}</div>
          {mobilityInput}
          {renderToothSide('buccal')}
          {/* Buccal furcation placeholder — fixed height */}
          <div className="furcation-placeholder">
            {hasFurcation && (
              <FurcationCell value={furcBuccal[0]} onChange={v => handleFurcBuccal(0, v)} disabled={isFurcationDisabled} tabIndex={getSiteTabIndex(801, fdi, isUpper, 'buccal', 0, 1)} />
            )}
          </div>
          {/* Buccal section (bottom for lower) */}
          <PlaqueBuccalRow values={[plaque[0], plaque[1], plaque[2]]} onChange={handlePlaqueBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.plaque ? [uncertain.plaque[0], uncertain.plaque[1], uncertain.plaque[2]] : undefined} tabIndices={plqBuccalTabs} />
          <BleedingRow values={data.bleeding_buccal} onChange={handleBleedingBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.bleeding_buccal} tabIndices={bopBuccalTabs} />
          <RecessionRow values={data.recession_buccal} onChange={handleRecessionBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.recession_buccal} tabIndices={recBuccalTabs} />
          <ProbingRow values={data.probing_depth_buccal} onChange={handleProbingBuccal} disabled={isIndicesDisabled} uncertain={uncertain?.probing_depth_buccal} tabIndices={pdBuccalTabs} />
        </>
      )}
    </div>
  );
}, (prev, next) => {
  return prev.fdi === next.fdi &&
    prev.isUpper === next.isUpper &&
    prev.onChange === next.onChange &&
    prev.data === next.data &&
    prev.uncertain === next.uncertain;
});

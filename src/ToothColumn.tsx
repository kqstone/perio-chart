import React, { useCallback, memo } from 'react';
import { Tooltip, Popover } from 'antd';
import { ToothSvg } from './ToothSvg';
import {
  isMolar, isUpperMolar,
  LOWER_TEETH_LEFT_TO_RIGHT,
  normalizePlaque,
  TOOTH_TYPE_CONFIG,
  UPPER_TEETH_LEFT_TO_RIGHT,
} from './types';
import type { ToothData, ToothType, ToothUncertain } from './types';

interface ToothColumnProps {
  fdi: number;
  data: ToothData;
  isUpper: boolean;
  uncertain?: ToothUncertain;
  onChange: (
    fdi: number,
    field: keyof ToothData,
    value: ToothType | number | null | number[] | boolean[],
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
  if (next) {
    next.focus();
    if (next instanceof HTMLInputElement) {
      next.select();
    }
  }
}

// ─── Memoized sub-components ─────────────────────────────────────────────────

const ProbingRow = memo(({ values, onChange, disabled, uncertain, tabIndices }: {
  values: [number, number, number];
  onChange: (idx: number, val: number) => void;
  disabled?: boolean;
  uncertain?: [boolean, boolean, boolean];
  tabIndices?: [number, number, number];
}) => (
  <div className="three-cell-row">
    {values.map((v, i) => (
      <input
        key={i}
        type="number"
        inputMode="numeric"
        min={0}
        max={20}
        step={1}
        value={v === 0 ? '' : v}
        tabIndex={tabIndices?.[i]}
        className={`${v >= 4 ? 'abnormal' : ''} ${uncertain?.[i] ? 'uncertain' : ''}`.trim()}
        disabled={disabled}
        onChange={e => {
          const n = Math.min(20, Math.max(0, parseInt(e.target.value) || 0));
          onChange(i, n);
        }}
        onKeyDown={e => {
          if (disabled || e.altKey || e.metaKey || !/^[0-9]$/.test(e.key)) return;
          e.preventDefault();
          const val = (e.ctrlKey ? 10 : 0) + Number(e.key);
          onChange(i, val);
          focusNextTabIndex(tabIndices?.[i]);
        }}
        onFocus={e => e.target.select()}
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
      <Tooltip key={i} title={['MB', 'B', 'DB'][i]} mouseEnterDelay={0.8}>
        <div
          className={`bleed-dot ${v ? 'active' : ''} ${uncertain?.[i] ? 'uncertain' : ''}`}
          tabIndex={disabled ? -1 : (tabIndices?.[i] ?? 0)}
          onClick={() => !disabled && onChange(i, !v)}
          onKeyDown={e => {
            if (disabled || e.repeat || e.key !== 'Control') return;
            e.preventDefault();
            onChange(i, !v);
            focusNextTabIndex(tabIndices?.[i]);
          }}
        />
      </Tooltip>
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
      <Tooltip key={i} title={['近中', '颊侧', '远中'][i]} mouseEnterDelay={0.8}>
        <div
          className={`plaque-dot ${v ? 'active' : ''} ${uncertain?.[i] ? 'uncertain' : ''}`}
          tabIndex={disabled ? -1 : (tabIndices?.[i] ?? 0)}
          onClick={() => !disabled && onChange(i, !v)}
          onKeyDown={e => {
            if (disabled || e.repeat || e.key !== 'Control') return;
            e.preventDefault();
            onChange(i, !v);
            focusNextTabIndex(tabIndices?.[i]);
          }}
        />
      </Tooltip>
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
    <Tooltip title="舌侧" mouseEnterDelay={0.8}>
      <div
        className={`plaque-dot ${value ? 'active' : ''} ${uncertain ? 'uncertain' : ''}`}
        tabIndex={disabled ? -1 : (tabIndex ?? 0)}
        onClick={() => !disabled && onChange(!value)}
        onKeyDown={e => {
          if (disabled || e.repeat || e.key !== 'Control') return;
          e.preventDefault();
          onChange(!value);
          focusNextTabIndex(tabIndex);
        }}
      />
    </Tooltip>
  </div>
));

const RecessionRow = memo(({ values, onChange, disabled, uncertain, tabIndices }: {
  values: [number, number, number];
  onChange: (idx: number, val: number) => void;
  disabled?: boolean;
  uncertain?: [boolean, boolean, boolean];
  tabIndices?: [number, number, number];
}) => (
  <div className="three-cell-row">
    {values.map((v, i) => (
      <input
        key={i}
        type="number"
        inputMode="numeric"
        min={-10}
        max={20}
        step={1}
        value={v === 0 ? '' : v}
        tabIndex={tabIndices?.[i]}
        className={uncertain?.[i] ? 'uncertain' : ''}
        disabled={disabled}
        onChange={e => {
          const n = parseInt(e.target.value);
          onChange(i, isNaN(n) ? 0 : Math.min(20, Math.max(-10, n)));
        }}
        onKeyDown={e => {
          if (disabled || e.altKey || e.metaKey || !/^[0-9]$/.test(e.key)) return;
          e.preventDefault();
          const val = (e.ctrlKey ? 10 : 0) + Number(e.key);
          onChange(i, val);
          focusNextTabIndex(tabIndices?.[i]);
        }}
        onFocus={e => e.target.select()}
      />
    ))}
  </div>
));

// Single furcation cell: click to cycle 0→I→II→III, or press 0/1/2/3 key
const FurcationCell = memo(({ value, label, onChange, disabled, tabIndex }: {
  value: number;
  label: string;
  onChange: (val: number) => void;
  disabled?: boolean;
  tabIndex?: number;
}) => {
  const cycle = () => !disabled && onChange((value + 1) % 4);
  const handleKey = (e: React.KeyboardEvent) => {
    if (disabled) return;
    const n = parseInt(e.key);
    if (n >= 0 && n <= 3) {
      onChange(n);
      focusNextTabIndex(tabIndex);
    }
  };
  return (
    <Tooltip title={`${label} 根分叉 ${FURCATION_LABELS[value]}`} mouseEnterDelay={0.8}>
      <div
        className={`furcation-btn ${value > 0 ? `f${value}` : ''}`}
        onClick={cycle}
        onKeyDown={handleKey}
        tabIndex={disabled ? -1 : (tabIndex ?? 0)}
        style={{ userSelect: 'none', cursor: disabled ? 'not-allowed' : 'pointer' }}
      >
        {FURCATION_LABELS[value]}
      </div>
    </Tooltip>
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
  const defaultBuccal = Array(buccalCount).fill(0);
  const defaultLingual = Array(lingualCount).fill(0);

  const furcBuccal = (data.furcation_buccal ?? defaultBuccal) as number[];
  const furcLingual = (data.furcation_lingual ?? defaultLingual) as number[];

  // Stable callbacks
  const handleProbingBuccal = useCallback(
    (i: number, v: number) => {
      const next = [...data.probing_depth_buccal] as [number, number, number];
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
    (i: number, v: number) => {
      const next = [...data.recession_buccal] as [number, number, number];
      next[i] = v;
      onChange(fdi, 'recession_buccal', next);
    }, [fdi, onChange, data.recession_buccal]);

  const handleProbingLingual = useCallback(
    (i: number, v: number) => {
      const next = [...data.probing_depth_lingual] as [number, number, number];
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
    (i: number, v: number) => {
      const next = [...data.recession_lingual] as [number, number, number];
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
    (i: number, v: number) => {
      const next = [...furcBuccal];
      next[i] = v;
      onChange(fdi, 'furcation_buccal', next);
    }, [fdi, onChange, furcBuccal]);

  const handleFurcLingual = useCallback(
    (i: number, v: number) => {
      const next = [...furcLingual];
      next[i] = v;
      onChange(fdi, 'furcation_lingual', next);
    }, [fdi, onChange, furcLingual]);

  const handleMobility = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) =>
      onChange(fdi, 'mobility', e.target.value === '' ? null : Number(e.target.value)),
    [fdi, onChange]);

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

  const mobVal = data.mobility ?? 0;

  const mobilityInput = (
    <Tooltip title={`松动度 ${FURCATION_LABELS[mobVal]}`} mouseEnterDelay={0.8}>
      <div
        className={`furcation-btn ${mobVal > 0 ? `f${mobVal}` : ''}`}
        onClick={() => !isMissing && onChange(fdi, 'mobility', (mobVal + 1) % 4)}
        onKeyDown={e => {
          if (isMissing) return;
          const n = parseInt(e.key);
          if (n >= 0 && n <= 3) {
            onChange(fdi, 'mobility', n);
            focusNextTabIndex(mobTabIndex);
          }
        }}
        tabIndex={isMissing ? -1 : mobTabIndex}
        style={{ userSelect: 'none', cursor: isMissing ? 'not-allowed' : 'pointer' }}
      >
        {FURCATION_LABELS[mobVal]}
      </div>
    </Tooltip>
  );

  const renderToothSide = (side: 'buccal' | 'lingual') => (
    <ToothTypePicker current={data.tooth_type} onChange={handleToothType}>
      <div className={`tooth-svg-slot ${cfg.className}`} title={`${fdi} ${side === 'buccal' ? '颊侧' : '舌/腭侧'} (${cfg.label})`}>
        <ToothSvg fdi={fdi} side={side} toothType={data.tooth_type} />
        {isMissing && <span className="tooth-svg-missing-x">✕</span>}
      </div>
    </ToothTypePicker>
  );

  const typeBadge = data.tooth_type !== 'natural' ? (
    <span className={`tooth-type-badge ${cfg.className}`}>{cfg.label}</span>
  ) : null;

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
              <FurcationCell value={furcBuccal[0]} label="颊" onChange={v => handleFurcBuccal(0, v)} disabled={isFurcationDisabled} tabIndex={getSiteTabIndex(801, fdi, isUpper, 'buccal', 0, 1)} />
            )}
          </div>
          {renderToothSide('buccal')}
          {/* Center: FDI + type badge + mobility */}
          <div className="tooth-fdi">{fdi}{typeBadge}</div>
          {mobilityInput}
          {renderToothSide('lingual')}
          {/* Lingual furcation placeholder — fixed height for all teeth */}
          <div className="furcation-placeholder">
            {hasFurcation && (
              furcLingual.map((v, i) => (
                <FurcationCell
                  key={i}
                  value={v}
                  label={i === 0 ? '近舌' : '远舌'}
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
              <FurcationCell value={furcLingual[0]} label="舌" onChange={v => handleFurcLingual(0, v)} disabled={isFurcationDisabled} tabIndex={getSiteTabIndex(801, fdi, isUpper, 'lingual', 0, 1)} />
            )}
          </div>
          {renderToothSide('lingual')}
          {/* Center: FDI + type badge + mobility */}
          <div className="tooth-fdi">{fdi}{typeBadge}</div>
          {mobilityInput}
          {renderToothSide('buccal')}
          {/* Buccal furcation placeholder — fixed height */}
          <div className="furcation-placeholder">
            {hasFurcation && (
              <FurcationCell value={furcBuccal[0]} label="颊" onChange={v => handleFurcBuccal(0, v)} disabled={isFurcationDisabled} tabIndex={getSiteTabIndex(801, fdi, isUpper, 'buccal', 0, 1)} />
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

import React, { useMemo, useRef, useState } from 'react';
import { Button, Input, Modal, Popover } from 'antd';
import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  getPdSeverity,
  isMolar,
  isRightSideTooth,
  isUpperMolar,
  normalizePlaque,
  siteDisplayOrder,
  type ToothData,
} from '@kqstone/perio-chart';
import {
  deriveMerge,
  type ConflictItem,
  type MergeSourceChart,
  type MergeStrategy,
} from '../mergeCharts';

const UPPER_RIGHT = UPPER_TEETH_LEFT_TO_RIGHT.slice(0, 8);
const UPPER_LEFT = UPPER_TEETH_LEFT_TO_RIGHT.slice(8);
const LOWER_RIGHT = LOWER_TEETH_LEFT_TO_RIGHT.slice(0, 8);
const LOWER_LEFT = LOWER_TEETH_LEFT_TO_RIGHT.slice(8);

const FURC_ROMAN = ['0', 'I', 'II', 'III', 'IV'];
const MOB_ROMAN = ['0', 'I', 'II', 'III'];

const STRATEGY_OPTIONS: Array<{ key: MergeStrategy; label: string }> = [
  { key: 'worst', label: '全部最严重' },
  { key: 'latest', label: '取最新' },
  { key: 'earliest', label: '取最早' },
];

type TableRowKind = 'pd' | 'gm' | 'ktw' | 'bop' | 'sup' | 'pi' | 'furc';

const ROW_LABELS: Record<TableRowKind, string> = {
  pd: 'PD',
  gm: 'GM',
  ktw: 'KTW',
  bop: 'BOP',
  sup: 'SUP',
  pi: 'PI',
  furc: 'FURC',
};

function sideRowOrder(isUpper: boolean, side: 'buccal' | 'lingual', invertLingual: boolean): TableRowKind[] {
  const buccalPdFirst = isUpper;
  const pdFirst = side === 'buccal' ? buccalPdFirst : invertLingual ? !buccalPdFirst : buccalPdFirst;
  const base: TableRowKind[] = side === 'buccal'
    ? ['pd', 'gm', 'ktw', 'bop', 'sup', 'pi', 'furc']
    : ['pd', 'gm', 'bop', 'sup', 'pi', 'furc'];
  return pdFirst ? base : [...base].reverse();
}

function formatOptionPdColor(conflict: ConflictItem, value: unknown): string | undefined {
  if (conflict.field !== 'pd' || typeof value !== 'number') return undefined;
  return getPdSeverity(value, false).textColor;
}

const ConflictCellPopover: React.FC<{
  conflict: ConflictItem | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (key: string, sourceId: string) => void;
  children: React.ReactNode;
}> = ({ conflict, open, onOpenChange, onPick, children }) => {
  if (!conflict) return <>{children}</>;

  const content = (
    <div className="mc-popover">
      <div className="mc-popover-title">{conflict.label}</div>
      <div className="mc-popover-sub">各次检查值，点击即采用并关闭</div>
      <div className="mc-popover-list">
        {conflict.needsReview ? (
          <div style={{ fontSize: 11.5, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 4, padding: '4px 8px', marginBottom: 6 }}>
            两侧 KTW 差值 ≥ 2 mm，建议人工复核测量误差。
          </div>
        ) : null}
        {conflict.options.map((opt) => {
          const isAdopted = opt.sourceId === conflict.adoptedSourceId;
          const valColor = formatOptionPdColor(conflict, opt.value);
          return (
            <button
              key={opt.sourceId}
              type="button"
              className={`mc-popover-opt${isAdopted ? ' is-adopted' : ''}`}
              onClick={() => {
                onPick(conflict.key, opt.sourceId);
                onOpenChange(false);
              }}
            >
              <span className={`mc-radio${isAdopted ? ' on' : ''}`} />
              <span className="mc-popover-val" style={valColor ? { color: valColor } : undefined}>
                {opt.displayValue}
              </span>
              <span className="mc-popover-date">{opt.chartDate} 检查</span>
              <span className="mc-popover-badges">
                {conflict.kind !== 'tooth_type' && opt.isWorst ? (
                  <span className="mc-badge mc-badge-worst">★ 最严重</span>
                ) : null}
                {conflict.kind === 'tooth_type' && opt.isLatest ? (
                  <span className="mc-badge mc-badge-latest">最新</span>
                ) : null}
                {isAdopted ? (
                  <span className="mc-badge mc-badge-adopted">当前采用</span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
      <div className="mc-popover-foot">
        点选任意一行（含再点当前采用值=确认保留）即算处理完成，该格标注消失；只点开关闭不算。消标后仍可再点改选。
      </div>
    </div>
  );

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      trigger="click"
      placement="bottom"
      content={content}
      overlayClassName="mc-popover-overlay"
      destroyOnHidden
    >
      {children}
    </Popover>
  );
};

export interface MergeConflictModalProps {
  open: boolean;
  isEditing: boolean;
  sources: MergeSourceChart[];
  initialDisplayDate: string;
  initialStrategy: MergeStrategy;
  initialResolutions: Record<string, string>;
  invertLingual?: boolean;
  onCancel: () => void;
  onConfirm: (result: {
    displayDate: string;
    strategy: MergeStrategy;
    resolutions: Record<string, string>;
  }) => void;
}

export const MergeConflictModal: React.FC<MergeConflictModalProps> = ({
  open,
  isEditing,
  sources,
  initialDisplayDate,
  initialStrategy,
  initialResolutions,
  invertLingual = false,
  onCancel,
  onConfirm,
}) => {
  const [displayDate, setDisplayDate] = useState(initialDisplayDate);
  const [strategy, setStrategy] = useState<MergeStrategy>(initialStrategy);
  const [resolutions, setResolutions] = useState<Record<string, string>>(initialResolutions);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const lastJumpIndexRef = useRef(-1);
  const cellRefs = useRef<Map<string, HTMLElement>>(new Map());

  const derived = useMemo(
    () => deriveMerge(sources, strategy, resolutions),
    [sources, strategy, resolutions],
  );

  const visibleSet = useMemo(() => new Set(derived.visibleItems), [derived.visibleItems]);
  const totalConflicts = derived.conflicts.length;
  const resolvedCount = derived.conflicts.filter((c) => c.resolved).length;
  const pendingCount = totalConflicts - resolvedCount;
  const praConflicts = useMemo(
    () => derived.conflicts.filter((c) => c.kind === 'pra'),
    [derived.conflicts],
  );

  const handleStrategyChange = (next: MergeStrategy) => {
    setStrategy(next);
    // Switching batch strategy resets explicit overrides so every cell reflects the chosen rule.
    setResolutions({});
    setOpenKey(null);
    lastJumpIndexRef.current = -1;
  };

  const handlePick = (key: string, sourceId: string) => {
    setResolutions((prev) => ({ ...prev, [key]: sourceId }));
  };

  const handleNextConflict = () => {
    const unresolved = derived.conflicts.filter((c) => !c.resolved);
    if (unresolved.length === 0) return;
    const nextIdx = (lastJumpIndexRef.current + 1) % unresolved.length;
    lastJumpIndexRef.current = nextIdx;
    const target = unresolved[nextIdx];
    const el = cellRefs.current.get(target.key);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    }
    setOpenKey(target.key);
  };

  const setCellRef = (key: string | undefined) => (el: HTMLElement | null) => {
    if (!key) return;
    if (el) cellRefs.current.set(key, el);
    else cellRefs.current.delete(key);
  };

  const renderCellStateClass = (conflict: ConflictItem | undefined, variant: 'site' | 'tooth' | 'fdi') => {
    if (!conflict) return '';
    if (conflict.resolved) return ' mc-conflict-resolved';
    return ` mc-conflict-${variant}`;
  };

  const renderSiteCell = (
    fdi: number,
    tooth: ToothData,
    side: 'buccal' | 'lingual',
    row: TableRowKind,
    siteIdx: number,
  ) => {
    const isMissing = tooth.tooth_type === 'missing';
    let conflictKey: string | undefined;
    let display: React.ReactNode = null;
    let textColor: string | undefined;

    if (row === 'pd') {
      conflictKey = `${fdi}.pd.${side}.${siteIdx}`;
      const arr = side === 'buccal' ? tooth.probing_depth_buccal : tooth.probing_depth_lingual;
      const bopArr = side === 'buccal' ? tooth.bleeding_buccal : tooth.bleeding_lingual;
      const v = arr[siteIdx];
      if (!isMissing && v != null) {
        display = v;
        textColor = getPdSeverity(v, Boolean(bopArr?.[siteIdx])).textColor;
      }
    } else if (row === 'gm') {
      conflictKey = `${fdi}.gm.${side}.${siteIdx}`;
      const arr = side === 'buccal' ? tooth.recession_buccal : tooth.recession_lingual;
      const v = arr[siteIdx];
      if (!isMissing && v != null) display = v;
    } else if (row === 'bop') {
      conflictKey = `${fdi}.bop.${side}.${siteIdx}`;
      const arr = side === 'buccal' ? tooth.bleeding_buccal : tooth.bleeding_lingual;
      if (!isMissing) {
        if (!Array.isArray(arr)) display = <span className="mc-unexamined" title="未检查" />;
        else if (arr[siteIdx]) display = <span className="mc-dot mc-dot-bop" />;
      }
    } else if (row === 'sup') {
      conflictKey = `${fdi}.sup.${side}.${siteIdx}`;
      const arr = side === 'buccal' ? tooth.suppuration_buccal : tooth.suppuration_lingual;
      if (!isMissing) {
        if (!Array.isArray(arr)) display = <span className="mc-unexamined mc-unexamined-sup" title="未检查" />;
        else if (arr[siteIdx]) display = <span className="mc-dot mc-dot-sup" />;
      }
    } else if (row === 'pi') {
      const piIdx = side === 'buccal' ? siteIdx : 3;
      conflictKey = `${fdi}.pi.${piIdx}`;
      const plq = normalizePlaque(tooth.plaque);
      if (!isMissing) {
        if (plq[piIdx] === null) display = <span className="mc-unexamined mc-unexamined-pi" title="未检查" />;
        else if (plq[piIdx]) display = <span className="mc-dot mc-dot-pi" />;
      }
    }

    const conflict = conflictKey ? derived.conflictByKey[conflictKey] : undefined;
    const isClickable = Boolean(conflict);

    const cellEl = (
      <div
        ref={conflict ? setCellRef(conflict.key) : undefined}
        className={`mc-site-cell${row === 'pi' && side === 'lingual' ? ' is-single' : ''}${isClickable ? ' is-conflict-target' : ''}${renderCellStateClass(conflict, 'site')}`}
        style={textColor ? { color: textColor, fontWeight: 700 } : undefined}
        title={conflict ? `${conflict.label}${conflict.resolved ? '（已处理，点击可改选）' : '（点击选择采用值）'}` : undefined}
        role={isClickable ? 'button' : undefined}
        tabIndex={isClickable ? 0 : undefined}
      >
        {display}
        {conflict && !conflict.resolved ? <span className="mc-corner-fold" aria-hidden="true" /> : null}
      </div>
    );

    if (!conflict) return <React.Fragment key={siteIdx}>{cellEl}</React.Fragment>;
    return (
      <ConflictCellPopover
        key={siteIdx}
        conflict={conflict}
        open={openKey === conflict.key}
        onOpenChange={(next) => setOpenKey(next ? conflict.key : openKey === conflict.key ? null : openKey)}
        onPick={handlePick}
      >
        {cellEl}
      </ConflictCellPopover>
    );
  };

  const renderFurcCell = (fdi: number, tooth: ToothData, side: 'buccal' | 'lingual') => {
    if (!isMolar(fdi) || tooth.tooth_type === 'missing' || tooth.tooth_type === 'implant') {
      return <div className="mc-furc-row" />;
    }
    const count = side === 'lingual' && isUpperMolar(fdi) ? 2 : 1;
    const arr = (side === 'buccal' ? tooth.furcation_buccal : tooth.furcation_lingual) ?? Array<number | null>(count).fill(null);
    const indices = Array.from({ length: count }, (_, i) => i).sort((a, b) =>
      isRightSideTooth(fdi) ? b - a : a - b,
    );

    return (
      <div className="mc-furc-row">
        {indices.map((idx) => {
          const val = arr[idx];
          const conflictKey = `${fdi}.furc.${side}.${idx}`;
          const conflict = derived.conflictByKey[conflictKey];
          const el = (
            <div
              ref={conflict ? setCellRef(conflict.key) : undefined}
              className={`mc-furc-cell${conflict ? ' is-conflict-target' : ''}${renderCellStateClass(conflict, 'tooth')}`}
              title={conflict ? `${conflict.label}${conflict.resolved ? '（已处理，点击可改选）' : '（点击选择采用值）'}` : undefined}
              role={conflict ? 'button' : undefined}
              tabIndex={conflict ? 0 : undefined}
            >
              {val != null ? FURC_ROMAN[val] ?? val : ''}
              {conflict && !conflict.resolved ? <span className="mc-diamond-badge" aria-hidden="true" /> : null}
            </div>
          );
          if (!conflict) return <React.Fragment key={idx}>{el}</React.Fragment>;
          return (
            <ConflictCellPopover
              key={idx}
              conflict={conflict}
              open={openKey === conflict.key}
              onOpenChange={(next) => setOpenKey(next ? conflict.key : openKey === conflict.key ? null : openKey)}
              onPick={handlePick}
            >
              {el}
            </ConflictCellPopover>
          );
        })}
      </div>
    );
  };

  const renderToothRowCell = (fdi: number, side: 'buccal' | 'lingual', row: TableRowKind) => {
    const tooth = derived.data[String(fdi)];
    if (!tooth) return <div key={fdi} className="mc-tooth-cell" />;
    if (row === 'furc') {
      return (
        <div key={fdi} className={`mc-tooth-cell${tooth.tooth_type === 'missing' ? ' is-missing' : ''}`}>
          {renderFurcCell(fdi, tooth, side)}
        </div>
      );
    }
    if (row === 'ktw') {
      const conflictKey = `${fdi}.ktw`;
      const conflict = derived.conflictByKey[conflictKey];
      const val = tooth.tooth_type === 'missing' ? null : (tooth.keratinized_tissue_width ?? null);
      const valStyle =
        val === 0
          ? { color: '#b91c1c', fontWeight: 800 }
          : val != null && val < 2
            ? { color: '#b45309', fontWeight: 700 }
            : undefined;
      const el = (
        <div
          ref={conflict ? setCellRef(conflict.key) : undefined}
          className={`mc-site-cell is-single${conflict ? ' is-conflict-target' : ''}${renderCellStateClass(conflict, 'tooth')}`}
          style={valStyle}
          title={conflict ? `${conflict.label}${conflict.resolved ? '（已处理，点击可改选）' : '（点击选择采用值）'}` : undefined}
          role={conflict ? 'button' : undefined}
          tabIndex={conflict ? 0 : undefined}
        >
          {val == null ? '' : val}
          {conflict && !conflict.resolved ? <span className="mc-corner-fold" aria-hidden="true" /> : null}
        </div>
      );
      return (
        <div key={fdi} className={`mc-tooth-cell${tooth.tooth_type === 'missing' ? ' is-missing' : ''}`}>
          <div className="mc-sites-row is-single">
            {conflict ? (
              <ConflictCellPopover
                conflict={conflict}
                open={openKey === conflict.key}
                onOpenChange={(next) => setOpenKey(next ? conflict.key : openKey === conflict.key ? null : openKey)}
                onPick={handlePick}
              >
                {el}
              </ConflictCellPopover>
            ) : el}
          </div>
        </div>
      );
    }
    if (row === 'pi' && side === 'lingual') {
      return (
        <div key={fdi} className={`mc-tooth-cell${tooth.tooth_type === 'missing' ? ' is-missing' : ''}`}>
          <div className="mc-sites-row is-single">{renderSiteCell(fdi, tooth, side, row, 3)}</div>
        </div>
      );
    }
    const order = siteDisplayOrder(fdi);
    return (
      <div key={fdi} className={`mc-tooth-cell${tooth.tooth_type === 'missing' ? ' is-missing' : ''}`}>
        <div className="mc-sites-row">
          {order.map((siteIdx) => renderSiteCell(fdi, tooth, side, row, siteIdx))}
        </div>
      </div>
    );
  };

  const renderFdiMobCell = (fdi: number) => {
    const tooth = derived.data[String(fdi)];
    const typeConflict = derived.conflictByKey[`${fdi}.tooth_type`];
    const mobConflict = derived.conflictByKey[`${fdi}.mob`];
    const isMissing = tooth?.tooth_type === 'missing';
    const mobText = isMissing ? '缺失' : `MOB ${tooth?.mobility != null ? MOB_ROMAN[tooth.mobility] ?? tooth.mobility : '·'}`;

    const fdiBox = (
      <div
        ref={typeConflict ? setCellRef(typeConflict.key) : undefined}
        className={`mc-fdi-num${isMissing ? ' is-missing' : ''}${typeConflict ? ' is-conflict-target' : ''}${renderCellStateClass(typeConflict, 'fdi')}`}
        title={typeConflict ? `${typeConflict.label}${typeConflict.resolved ? '（已处理，点击可改选）' : '（点击选择采用值）'}` : undefined}
        role={typeConflict ? 'button' : undefined}
        tabIndex={typeConflict ? 0 : undefined}
      >
        {fdi}
      </div>
    );

    const mobBox = visibleSet.has('mob') ? (
      <div
        ref={mobConflict ? setCellRef(mobConflict.key) : undefined}
        className={`mc-mob-val${isMissing ? ' is-missing' : ''}${mobConflict ? ' is-conflict-target' : ''}${renderCellStateClass(mobConflict, 'tooth')}`}
        title={mobConflict ? `${mobConflict.label}${mobConflict.resolved ? '（已处理，点击可改选）' : '（点击选择采用值）'}` : undefined}
        role={mobConflict ? 'button' : undefined}
        tabIndex={mobConflict ? 0 : undefined}
      >
        {mobText}
        {mobConflict && !mobConflict.resolved ? <span className="mc-diamond-badge" aria-hidden="true" /> : null}
      </div>
    ) : null;

    return (
      <div key={fdi} className="mc-tooth-cell mc-fdi-mob-cell">
        {typeConflict ? (
          <ConflictCellPopover
            conflict={typeConflict}
            open={openKey === typeConflict.key}
            onOpenChange={(next) => setOpenKey(next ? typeConflict.key : openKey === typeConflict.key ? null : openKey)}
            onPick={handlePick}
          >
            {fdiBox}
          </ConflictCellPopover>
        ) : (
          fdiBox
        )}
        {mobBox && mobConflict ? (
          <ConflictCellPopover
            conflict={mobConflict}
            open={openKey === mobConflict.key}
            onOpenChange={(next) => setOpenKey(next ? mobConflict.key : openKey === mobConflict.key ? null : openKey)}
            onPick={handlePick}
          >
            {mobBox}
          </ConflictCellPopover>
        ) : (
          mobBox
        )}
      </div>
    );
  };

  const renderArchSide = (isUpper: boolean, side: 'buccal' | 'lingual', rightTeeth: number[], leftTeeth: number[]) => {
    const title = `${isUpper ? '上颌' : '下颌'} · ${side === 'buccal' ? '颊侧' : isUpper ? '腭侧' : '舌侧'}`;
    const rows = sideRowOrder(isUpper, side, invertLingual).filter((r) => visibleSet.has(r));
    return (
      <div className="mc-side-block">
        <div className="mc-side-title">{title}</div>
        {rows.map((row) => (
          <div key={`${side}-${row}`} className="mc-table-row">
            <div className="mc-row-label">{ROW_LABELS[row]}</div>
            <div className="mc-arch-teeth">
              <div className="mc-quadrant">{rightTeeth.map((fdi) => renderToothRowCell(fdi, side, row))}</div>
              <div className="mc-midline" />
              <div className="mc-quadrant">{leftTeeth.map((fdi) => renderToothRowCell(fdi, side, row))}</div>
            </div>
          </div>
        ))}
      </div>
    );
  };

  const renderArch = (isUpper: boolean) => {
    const rightTeeth = isUpper ? UPPER_RIGHT : LOWER_RIGHT;
    const leftTeeth = isUpper ? UPPER_LEFT : LOWER_LEFT;
    const topSide: 'buccal' | 'lingual' = isUpper ? 'buccal' : 'lingual';
    const bottomSide: 'buccal' | 'lingual' = isUpper ? 'lingual' : 'buccal';

    return (
      <div className={`mc-arch${isUpper ? '' : ' is-lower'}`}>
        {renderArchSide(isUpper, topSide, rightTeeth, leftTeeth)}
        <div className="mc-table-row mc-fdi-row">
          <div className="mc-row-label mc-fdi-row-label">牙位·MOB</div>
          <div className="mc-arch-teeth">
            <div className="mc-quadrant">{rightTeeth.map(renderFdiMobCell)}</div>
            <div className="mc-midline" />
            <div className="mc-quadrant">{leftTeeth.map(renderFdiMobCell)}</div>
          </div>
        </div>
        {renderArchSide(isUpper, bottomSide, rightTeeth, leftTeeth)}
      </div>
    );
  };

  return (
    <Modal
      open={open}
      title={isEditing ? '合并检查 · 调整冲突' : '合并检查 · 冲突处理'}
      onCancel={onCancel}
      width="min(1180px, 96vw)"
      className="merge-conflict-modal"
      footer={
        <div className="mc-footer">
          <span className="mc-footer-hint">未处理冲突保留批量策略默认值，可直接确认合并</span>
          <div className="mc-footer-actions">
            <Button onClick={onCancel}>取消</Button>
            <Button
              type="primary"
              onClick={() =>
                onConfirm({
                  displayDate: displayDate || derived.defaultDisplayDate,
                  strategy,
                  resolutions,
                })
              }
            >
              {isEditing ? '保存调整' : '确认合并'}
            </Button>
          </div>
        </div>
      }
      destroyOnHidden
    >
      <div className="mc-top-controls">
        <label className="mc-control-group">
          <span>合并日期</span>
          <Input
            type="date"
            size="small"
            value={displayDate}
            onChange={(e) => setDisplayDate(e.target.value)}
            style={{ width: 146 }}
          />
          <small>默认最早一次，可改（仅显示）</small>
        </label>
        <div className="mc-control-group">
          <span>批量策略</span>
          <div className="mc-strategy-pills">
            {STRATEGY_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={`mc-pill${strategy === opt.key ? ' on' : ''}`}
                onClick={() => handleStrategyChange(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="mc-progress-bar">
        <span className="mc-progress-tip">
          合并结果只读预览，不可录入，点击<strong>靛青标注格</strong>选择采用值
        </span>
        <div className="mc-progress-right">
          {totalConflicts === 0 ? (
            <span className="mc-progress-count">当前无冲突</span>
          ) : (
            <>
              <span className="mc-progress-count">
                已处理 {resolvedCount}/{totalConflicts}
                {pendingCount > 0 ? ` · 待处理 ${pendingCount} 处` : ' · 全部已处理'}
              </span>
              {pendingCount > 0 ? (
                <button type="button" className="mc-next-btn" onClick={handleNextConflict}>
                  下一处 ↓
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>

      {praConflicts.length > 0 ? (
        <div className="mc-pra-conflicts">
          <span className="mc-pra-label">PRA 冲突：</span>
          {praConflicts.map((conflict) => {
            const adopted = conflict.options.find((o) => o.sourceId === conflict.adoptedSourceId);
            return (
              <ConflictCellPopover
                key={conflict.key}
                conflict={conflict}
                open={openKey === conflict.key}
                onOpenChange={(next) => setOpenKey(next ? conflict.key : openKey === conflict.key ? null : openKey)}
                onPick={handlePick}
              >
                <button
                  type="button"
                  ref={setCellRef(conflict.key)}
                  className={`mc-pra-chip is-conflict-target${conflict.resolved ? ' mc-conflict-resolved' : ' mc-conflict-site'}`}
                >
                  <span>{conflict.label.replace('PRA · ', '')}</span>
                  <strong>{adopted?.displayValue ?? '—'}</strong>
                  {!conflict.resolved ? <span className="mc-corner-fold" aria-hidden="true" /> : null}
                </button>
              </ConflictCellPopover>
            );
          })}
        </div>
      ) : null}

      <div className="mc-table-scroll">
        <div className="mc-table-inner">
          <div className="mc-rl-header">
            <div className="mc-row-label" />
            <div className="mc-arch-teeth">
              <div className="mc-rl-side">Right</div>
              <div className="mc-midline-spacer" />
              <div className="mc-rl-side">Left</div>
            </div>
          </div>
          {renderArch(true)}
          <div className="mc-jaw-divider" />
          {renderArch(false)}
        </div>
      </div>

      <div className="mc-legend">
        <span className="mc-legend-item">
          <i className="mc-legend-site">6<span className="mc-corner-fold" /></i>
          位点冲突（虚线框+折角）
        </span>
        <span className="mc-legend-item">
          <i className="mc-legend-tooth">II<span className="mc-diamond-badge" /></i>
          牙级冲突 MOB/FURC（菱形角标）
        </span>
        <span className="mc-legend-item">
          <i className="mc-legend-fdi">46</i>
          牙型冲突（标在 FDI 号）
        </span>
        <span className="mc-legend-item">
          <i className="mc-legend-resolved">5</i>
          已处理：标注消失，hover 仍可回改
        </span>
        <span className="mc-legend-muted">PD 四色为严重程度，与冲突靛青不混淆</span>
      </div>
    </Modal>
  );
};

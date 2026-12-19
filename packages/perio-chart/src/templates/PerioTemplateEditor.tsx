import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  App,
  Button,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Typography,
  Upload,
} from 'antd';
import { ArrowLeftOutlined, ReloadOutlined, SaveOutlined, ScanOutlined, UploadOutlined } from '@ant-design/icons';

import {
  CHART_TYPE_OPTIONS,
  type PerioChartLayout,
  type PerioChartTemplate,
  type PerioLayoutRow,
  type PerioTemplateApi,
  type PerioTryRecognizeResult,
} from './templateTypes';
import { PerioTryRecognizeModal } from './PerioTryRecognizeModal';
import {
  DRAG_THRESHOLD,
  asBox,
  columnBounds,
  normalizeLayout,
  pinColumn,
  pinRow,
  resizeRowFromTop,
  rowCellSkipped,
  rowColor,
  rowDetect,
  setRoiBox,
  setRowDetect,
  setRowHeight,
  unlockRoi,
  unpinAll,
} from './perioTemplateLayout';
import type { PerioNormBox } from './templateTypes';
import { errorMessage } from './errorMessage';
import './PerioTemplateEditor.css';

const { Title, Text } = Typography;

const DETECT_OPTIONS = [
  { value: 'ocr', label: 'OCR 文字' },
  { value: 'graphic', label: '图形 / 颜色' },
];

type RoiHandle = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';
type DragType = 'cell' | 'row-top' | 'row-bottom' | 'roi-move' | 'roi-draw' | `roi-${RoiHandle}`;

type DragState = {
  type: DragType;
  arch?: 'upper' | 'lower';
  fdi?: number;
  rowId?: string;
  startPt: { x: number; y: number };
  startX?: number;
  startY?: number;
  startH?: number;
  startBox: PerioNormBox;
  startLayout: PerioChartLayout;
  moved: boolean;
};

const ROI_HANDLES: Array<{ id: RoiHandle; x: number; y: number; cursor: string }> = [
  { id: 'nw', x: 0, y: 0, cursor: 'nwse-resize' },
  { id: 'n', x: 0.5, y: 0, cursor: 'ns-resize' },
  { id: 'ne', x: 1, y: 0, cursor: 'nesw-resize' },
  { id: 'e', x: 1, y: 0.5, cursor: 'ew-resize' },
  { id: 'se', x: 1, y: 1, cursor: 'nwse-resize' },
  { id: 's', x: 0.5, y: 1, cursor: 'ns-resize' },
  { id: 'sw', x: 0, y: 1, cursor: 'nesw-resize' },
  { id: 'w', x: 0, y: 0.5, cursor: 'ew-resize' },
];

export const PerioTemplateEditor: React.FC<{
  template: PerioChartTemplate;
  api: PerioTemplateApi;
  onBack?: () => void;
  onTemplateChange?: (template: PerioChartTemplate) => void;
}> = ({ template, api, onBack, onTemplateChange }) => {
  const { message } = App.useApp();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [name, setName] = useState(template.name);
  const [chartType, setChartType] = useState(template.chart_type);
  const [isDefault, setIsDefault] = useState(template.is_default);
  const [layout, setLayout] = useState<PerioChartLayout>(() => normalizeLayout(template.layout));
  const [activeRow, setActiveRow] = useState<string | null>(null);
  const [onlyActive, setOnlyActive] = useState(false);
  const [roiOnly, setRoiOnly] = useState(false);
  const [remapRoi, setRemapRoi] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [aligning, setAligning] = useState(false);
  const [trying, setTrying] = useState(false);
  const [tryResult, setTryResult] = useState<PerioTryRecognizeResult | null>(null);
  const [trySourceUrl, setTrySourceUrl] = useState('');
  const [sampleUrl, setSampleUrl] = useState<string>('');
  const dragRef = useRef<DragState | null>(null);
  const tryFileRef = useRef<HTMLInputElement | null>(null);
  const trySourceUrlRef = useRef('');
  const id = template.id;

  useEffect(() => {
    let created: string | null = null;
    let cancelled = false;
    if (!template.has_sample) {
      setSampleUrl('');
      return;
    }
    void api.fetchSampleBlob(id).then((blob) => {
      if (cancelled) return;
      created = URL.createObjectURL(blob);
      setSampleUrl(created);
    }).catch(() => {
      if (!cancelled) setSampleUrl('');
    });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [api, id, template.has_sample]);

  useEffect(() => () => {
    if (trySourceUrlRef.current) URL.revokeObjectURL(trySourceUrlRef.current);
  }, []);

  const toNorm = useCallback((event: React.PointerEvent) => {
    const el = stageRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return null;
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    };
  }, []);

  const beginDrag = useCallback((
    event: React.PointerEvent,
    payload: {
      type: DragType;
      arch?: 'upper' | 'lower';
      fdi?: number;
      row?: PerioLayoutRow;
      startX?: number;
    },
  ) => {
    if (!layout) return;
    const pt = toNorm(event);
    if (!pt) return;
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as SVGElement).setPointerCapture(event.pointerId);
    if (payload.row) setActiveRow(payload.row.id);
    dragRef.current = {
      type: payload.type,
      arch: payload.arch,
      fdi: payload.fdi,
      rowId: payload.row?.id,
      startPt: pt,
      startX: payload.startX,
      startY: payload.row?.y,
      startH: payload.row?.h,
      startBox: layout.roi.box,
      startLayout: layout,
      moved: false,
    };
  }, [layout, toNorm]);

  const applyRoiBox = (startLayout: PerioChartLayout, box: PerioNormBox) =>
    setRoiBox(startLayout, box, { remapRows: remapRoi, source: 'user' });

  const onPointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const pt = toNorm(event);
    if (!pt) return;
    const dx = pt.x - drag.startPt.x;
    const dy = pt.y - drag.startPt.y;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    let next = drag.startLayout;
    if (drag.type === 'cell' && drag.rowId && drag.startY != null && drag.arch) {
      next = pinRow(next, drag.rowId, drag.startY + dy);
      if (drag.fdi != null && drag.startX != null) {
        next = pinColumn(next, drag.arch, drag.fdi, drag.startX + dx);
      }
    } else if (drag.type === 'row-bottom' && drag.rowId && drag.startH != null) {
      next = setRowHeight(next, drag.rowId, drag.startH + dy);
    } else if (drag.type === 'row-top' && drag.rowId && drag.startY != null) {
      next = resizeRowFromTop(next, drag.rowId, drag.startY + dy);
    } else if (drag.type === 'roi-draw') {
      const box = asBox([drag.startPt.x, drag.startPt.y, pt.x, pt.y]);
      if (box) next = applyRoiBox(drag.startLayout, box);
    } else if (drag.type === 'roi-move') {
      const [x0, y0, x1, y1] = drag.startBox;
      const width = x1 - x0;
      const height = y1 - y0;
      const nx0 = Math.min(1 - width, Math.max(0, x0 + dx));
      const ny0 = Math.min(1 - height, Math.max(0, y0 + dy));
      next = applyRoiBox(drag.startLayout, [nx0, ny0, nx0 + width, ny0 + height]);
    } else if (drag.type.startsWith('roi-')) {
      const handle = drag.type.slice(4) as RoiHandle;
      let [x0, y0, x1, y1] = drag.startBox;
      if (handle.includes('n')) y0 += dy;
      if (handle.includes('s')) y1 += dy;
      if (handle.includes('w')) x0 += dx;
      if (handle.includes('e')) x1 += dx;
      const box = asBox([x0, y0, x1, y1]);
      if (box) next = applyRoiBox(drag.startLayout, box);
    }
    setLayout(next);
  };

  const stopDrag = () => {
    dragRef.current = null;
  };

  const visibleRows = useMemo(() => {
    if (!layout) return [];
    if (onlyActive && activeRow) return layout.rows.filter((row) => row.id === activeRow);
    return layout.rows;
  }, [layout, onlyActive, activeRow]);

  const selectedRow = layout?.rows.find((row) => row.id === activeRow) || null;
  const backgroundRows = visibleRows.filter((row) => row.id !== activeRow);
  const foregroundRow = visibleRows.find((row) => row.id === activeRow) || null;

  const paintRow = (row: PerioLayoutRow) => {
    const arch = row.arch;
    const cols = layout.columns[arch];
    const bounds = columnBounds(cols);
    const selected = row.id === activeRow;
    const cells = cols.map((col, index) => {
      const x0 = bounds[index];
      const x1 = bounds[index + 1];
      const pinned = col.pinned || row.pinned;
      const skipped = rowCellSkipped(row, col.fdi);
      const classNames = ['cell'];
      if (pinned) classNames.push('pinned');
      if (selected) classNames.push('selected');
      if (skipped) classNames.push('skipped');
      return (
        <rect
          key={`${row.id}-${col.fdi}`}
          x={x0}
          y={row.y}
          width={Math.max(0.002, x1 - x0)}
          height={row.h}
          fill={rowColor(row)}
          stroke={selected ? '#fa8c16' : pinned ? '#1677ff' : 'rgba(15,23,42,0.45)'}
          strokeWidth={selected ? 2 : 1}
          vectorEffect="nonScalingStroke"
          className={classNames.join(' ')}
          onPointerDown={(event) => {
            beginDrag(event, { type: 'cell', arch, fdi: col.fdi, row, startX: col.x });
          }}
        >
          <title>{`${col.fdi} ${row.label}${skipped ? '（跳过）' : ''}`}</title>
        </rect>
      );
    });
    if (!selected) return cells;
    const x0 = bounds[0];
    const x1 = bounds[bounds.length - 1];
    const yBottom = row.y + row.h;
    return [
      ...cells,
      <line
        key={`${row.id}-top-hit`}
        x1={x0}
        y1={row.y}
        x2={x1}
        y2={row.y}
        className="resize-handle-hit"
        vectorEffect="nonScalingStroke"
        stroke="transparent"
        strokeWidth={8}
        onPointerDown={(event) => beginDrag(event, { type: 'row-top', arch, row })}
      />,
      <line
        key={`${row.id}-bottom-hit`}
        x1={x0}
        y1={yBottom}
        x2={x1}
        y2={yBottom}
        className="resize-handle-hit"
        vectorEffect="nonScalingStroke"
        stroke="transparent"
        strokeWidth={8}
        onPointerDown={(event) => beginDrag(event, { type: 'row-bottom', arch, row })}
      />,
    ];
  };

  return (
    <div className="perio-template-editor">
      <div className="perio-template-toolbar">
        <Space wrap>
          {onBack ? (
            <Button icon={<ArrowLeftOutlined />} onClick={onBack}>
              返回
            </Button>
          ) : null}
          <Input value={name} onChange={(event) => setName(event.target.value)} style={{ width: 240 }} />
          <Select value={chartType} onChange={setChartType} options={CHART_TYPE_OPTIONS} style={{ width: 220 }} />
          <span>
            默认模板 <Switch checked={isDefault} onChange={setIsDefault} />
          </span>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            loading={saving}
            onClick={() => {
              setSaving(true);
              void api.update(id, { name, chart_type: chartType, is_default: isDefault, layout })
                .then((row) => {
                  message.success('已保存');
                  setLayout(normalizeLayout(row.layout));
                  onTemplateChange?.(row);
                })
                .catch((error) => message.error(errorMessage(error, '保存失败')))
                .finally(() => setSaving(false));
            }}
          >
            保存
          </Button>
        </Space>
      </div>

      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        title="先框检查表本身（不要页眉、右侧图例、页脚）。识别时按此框的表格线/牙列示意图对齐，并可估计小角度旋转，不按表内数字对齐。框内再拖格子：单击选中行不会改坐标，拖动格子才移动该行/该列。"
      />

      <Space wrap style={{ marginBottom: 12 }}>
        <Upload
          accept="image/*"
          showUploadList={false}
          beforeUpload={(file) => {
            setUploading(true);
            void api.uploadSample(id, file)
              .then((row) => {
                message.success('已自动对齐，请拖动微调');
                setLayout(normalizeLayout(row.layout));
                onTemplateChange?.(row);
              })
              .catch((error) => message.error(errorMessage(error, '上传失败')))
              .finally(() => setUploading(false));
            return false;
          }}
        >
          <Button icon={<UploadOutlined />} loading={uploading}>
            上传样图并自动对齐
          </Button>
        </Upload>
        <Button
          icon={<ReloadOutlined />}
          disabled={!template.has_sample && !sampleUrl}
          loading={aligning}
          onClick={() => {
            setAligning(true);
            void api.align(id)
              .then((row) => {
                const next = normalizeLayout(row.layout);
                setLayout(next);
                onTemplateChange?.(row);
                message.success(layout.roi.locked ? '已保留手动画的表区并重算格子' : '已重新自动对齐');
              })
              .catch((error) => message.error(errorMessage(error, '对齐失败')))
              .finally(() => setAligning(false));
          }}
        >
          重新自动对齐
        </Button>
        <Button
          disabled={!template.has_sample && !sampleUrl}
          loading={aligning}
          onClick={() => {
            const unlocked = unlockRoi(layout);
            setLayout(unlocked);
            setAligning(true);
            void api.update(id, { layout: unlocked })
              .then(() => api.align(id))
              .then((row) => {
                const next = normalizeLayout(row.layout);
                next.roi = { ...next.roi, locked: false, source: 'auto' };
                setLayout(next);
                onTemplateChange?.(row);
                message.success('已解锁并重测表区');
              })
              .catch((error) => message.error(errorMessage(error, '对齐失败')))
              .finally(() => setAligning(false));
          }}
        >
          解锁并重测表区
        </Button>
        <Button disabled={!layout} onClick={() => layout && setLayout(unpinAll(layout))}>
          重置未钉住
        </Button>
        <input
          ref={tryFileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/tiff,image/bmp,application/pdf,.jpg,.jpeg,.png,.webp,.tif,.tiff,.pdf"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            const isPdf = file.type.includes('pdf') || file.name.toLowerCase().endsWith('.pdf');
            setTrySourceUrl((prev) => {
              if (prev) URL.revokeObjectURL(prev);
              const next = isPdf ? '' : URL.createObjectURL(file);
              trySourceUrlRef.current = next;
              return next;
            });
            setTrying(true);
            void api.tryRecognize(id, file)
              .then((data) => {
                setTryResult(data);
                message.success('试识别完成');
              })
              .catch((error) => message.error(errorMessage(error, '试识别失败')))
              .finally(() => setTrying(false));
          }}
        />
        <Button
          icon={<ScanOutlined />}
          disabled={!template.has_sample && !sampleUrl}
          loading={trying}
          title="导入一张检查表，按当前模板走探测、表区对齐和 OCR"
          onClick={() => tryFileRef.current?.click()}
        >
          试识别
        </Button>
        <span>
          只显示当前行 <Switch checked={onlyActive} onChange={setOnlyActive} />
        </span>
        <span>
          只显示表区 <Switch checked={roiOnly} onChange={setRoiOnly} />
        </span>
        <span>
          调整 ROI 时同步格子 <Switch checked={remapRoi} onChange={setRemapRoi} />
        </span>
      </Space>

      <div className="perio-template-stage-wrap">
        <div
          ref={stageRef}
          className="perio-template-stage"
          onPointerMove={onPointerMove}
          onPointerUp={stopDrag}
          onPointerLeave={stopDrag}
        >
          {sampleUrl ? (
            <img src={sampleUrl} alt="样图" draggable={false} />
          ) : (
            <div className="perio-template-empty">请先上传一张检查表样图</div>
          )}
          {layout && sampleUrl ? (
            <svg
              className="perio-template-overlay"
              viewBox="0 0 1 1"
              preserveAspectRatio="none"
              onPointerDown={(event) => {
                if (event.target !== event.currentTarget) return;
                beginDrag(event, { type: 'roi-draw' });
              }}
            >
              {!roiOnly ? backgroundRows.flatMap(paintRow) : null}
              {!roiOnly && foregroundRow ? paintRow(foregroundRow) : null}
              <rect
                x={layout.roi.box[0]}
                y={layout.roi.box[1]}
                width={layout.roi.box[2] - layout.roi.box[0]}
                height={layout.roi.box[3] - layout.roi.box[1]}
                className={roiOnly ? 'match-box match-box-fill' : 'match-box'}
                vectorEffect="nonScalingStroke"
                strokeWidth={1}
                onPointerDown={(event) => {
                  if (!roiOnly) return;
                  beginDrag(event, { type: 'roi-move' });
                }}
              />
              {ROI_HANDLES.map((handle) => {
                const [x0, y0, x1, y1] = layout.roi.box;
                const px = x0 + (x1 - x0) * handle.x;
                const py = y0 + (y1 - y0) * handle.y;
                return (
                  <rect
                    key={handle.id}
                    x={px - 0.008}
                    y={py - 0.008}
                    width={0.016}
                    height={0.016}
                    className="roi-handle"
                    style={{ cursor: handle.cursor }}
                    vectorEffect="nonScalingStroke"
                    onPointerDown={(event) => beginDrag(event, { type: `roi-${handle.id}` })}
                  />
                );
              })}
            </svg>
          ) : null}
        </div>
        <div className="perio-template-rows">
          <Title level={5}>行</Title>
          {(layout?.rows || []).map((row: PerioLayoutRow) => (
            <button
              key={row.id}
              type="button"
              className={row.id === activeRow ? 'active' : ''}
              onClick={() => setActiveRow(row.id)}
            >
              {row.label}
              {row.pinned ? ' · 已钉' : ''}
              {row.kind === 'x_axis' ? ' · 仅对齐' : ''}
              {row.kind === 'symbol_furc' ? ' · 仅磨牙' : ''}
              {rowDetect(row) === 'graphic' ? ' · 图形' : ''}
            </button>
          ))}
          {selectedRow ? (
            <div className="perio-template-row-props">
              <Text type="secondary">行高（占图高 %）</Text>
              <InputNumber
                min={0.6}
                max={12}
                step={0.1}
                value={Number((selectedRow.h * 100).toFixed(2))}
                onChange={(value) => {
                  if (typeof value !== 'number') return;
                  setLayout(setRowHeight(layout, selectedRow.id, value / 100));
                }}
                style={{ width: '100%', marginBottom: 8 }}
              />
              <Text type="secondary">识别方式</Text>
              <Select
                value={rowDetect(selectedRow)}
                options={DETECT_OPTIONS}
                onChange={(value) => setLayout(setRowDetect(layout, selectedRow.id, value))}
                style={{ width: '100%', marginTop: 4 }}
              />
              {selectedRow.kind === 'x_axis' ? (
                <Text type="secondary">牙位行只用于对齐列，识别时不读。</Text>
              ) : null}
              {selectedRow.kind === 'symbol_furc' ? (
                <Text type="secondary">根分叉只识别磨牙格（6/7/8）。数字可为 1–4 或 I–IV。</Text>
              ) : null}
              {selectedRow.kind === 'symbol_mobi' ? (
                <Text type="secondary">松动度按格识别 I/II/III（也可为 1/2/3）。</Text>
              ) : null}
              {selectedRow.kind === 'color_plaque' ? (
                <Text type="secondary">菌斑为紫色/品红点，与红色 BOP 不在同一垂直位置。舌侧只保留正中位点。</Text>
              ) : null}
            </div>
          ) : (
            <Text type="secondary">点选一行后可改高度和识别方式</Text>
          )}
        </div>
      </div>
      <PerioTryRecognizeModal
        open={Boolean(tryResult)}
        result={tryResult}
        sourceUrl={trySourceUrl}
        onClose={() => setTryResult(null)}
      />
    </div>
  );
};

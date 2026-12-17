import React from 'react';

import { columnBounds, rowCellSkipped, rowColor } from './perioTemplateLayout';
import type { PerioChartLayout, PerioLayoutRow } from './templateTypes';
import './PerioTemplateEditor.css';

export const PerioLayoutOverlay: React.FC<{
  layout: PerioChartLayout;
  activeRow?: string | null;
  onRowClick?: (rowId: string) => void;
}> = ({ layout, activeRow, onRowClick }) => {
  const paintRow = (row: PerioLayoutRow) => {
    const cols = layout.columns[row.arch];
    const bounds = columnBounds(cols);
    const selected = row.id === activeRow;
    return cols.map((col, index) => {
      const x0 = bounds[index];
      const x1 = bounds[index + 1];
      const skipped = rowCellSkipped(row, col.fdi);
      return (
        <rect
          key={`${row.id}-${col.fdi}`}
          x={x0}
          y={row.y}
          width={Math.max(0.002, x1 - x0)}
          height={row.h}
          fill={rowColor(row)}
          stroke={selected ? '#fa8c16' : 'rgba(15,23,42,0.45)'}
          strokeWidth={selected ? 2 : 1}
          vectorEffect="nonScalingStroke"
          opacity={skipped ? 0.22 : 1}
        >
          <title>{`${col.fdi} ${row.label}`}</title>
        </rect>
      );
    });
  };

  const [x0, y0, x1, y1] = layout.roi.box;
  return (
    <>
      <svg
        className="perio-template-overlay"
        viewBox="0 0 1 1"
        preserveAspectRatio="none"
        fill="none"
        style={{ background: 'transparent' }}
      >
        {layout.rows.flatMap(paintRow)}
        <rect
          x={x0}
          y={y0}
          width={Math.max(0.002, x1 - x0)}
          height={Math.max(0.002, y1 - y0)}
          className="match-box"
          vectorEffect="nonScalingStroke"
          strokeWidth={1}
        />
      </svg>
      {onRowClick
        ? layout.rows.map((row) => {
            const bounds = columnBounds(layout.columns[row.arch]);
            const left = bounds[0] ?? x0;
            const right = bounds[bounds.length - 1] ?? x1;
            return (
              <button
                key={row.id}
                type="button"
                className={`perio-try-row-hit${row.id === activeRow ? ' active' : ''}`}
                style={{
                  left: `${left * 100}%`,
                  top: `${row.y * 100}%`,
                  width: `${Math.max(0.5, (right - left) * 100)}%`,
                  height: `${Math.max(0.4, row.h * 100)}%`,
                }}
                title={row.label}
                onClick={() => onRowClick(row.id === activeRow ? '' : row.id)}
              >
                <span>{row.label}</span>
              </button>
            );
          })
        : null}
    </>
  );
};

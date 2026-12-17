import React, { memo } from 'react';
import { TOOTH_SVG_SPECS, getToothSvgViewBox } from './toothSvgPaths';
import type { ToothType } from './types';

export interface ToothSvgProps {
  fdi: number;
  side: 'buccal' | 'lingual';
  toothType?: ToothType;
  className?: string;
  /** Optional SVG overlay elements (e.g. gingival margin / probing depth curves). */
  children?: React.ReactNode;
}

/**
 * Renders the buccal or lingual/palatal SVG morphology for a given FDI tooth.
 * Uses a tight per-tooth viewBox so adjacent teeth sit closely together.
 */
export const ToothSvg: React.FC<ToothSvgProps> = memo(({
  fdi,
  side,
  toothType = 'natural',
  className = '',
  children,
}) => {
  const tooth = TOOTH_SVG_SPECS[fdi];
  if (!tooth) return null;
  const spec = tooth[side];
  const isMissing = toothType === 'missing';

  return (
    <svg
      viewBox={getToothSvgViewBox(fdi)}
      preserveAspectRatio="none"
      className={`tooth-svg tooth-svg-${side} ${toothType} ${className}`.trim()}
      data-fdi={fdi}
      data-side={side}
      data-cej-y={spec.cejY}
      aria-label={`FDI ${fdi} ${side}`}
    >
      {spec.behindPaths.map((d, idx) => (
        <path
          key={`b-${idx}`}
          d={d}
          className="tooth-svg-behind"
        />
      ))}
      <path
        d={spec.outline}
        className="tooth-svg-outline"
        strokeDasharray={isMissing ? '2.5 2' : undefined}
      />
      {spec.frontPaths.map((d, idx) => (
        <path
          key={`f-${idx}`}
          d={d}
          className={idx === 0 ? 'tooth-svg-cej' : 'tooth-svg-detail'}
        />
      ))}
      {children}
    </svg>
  );
});

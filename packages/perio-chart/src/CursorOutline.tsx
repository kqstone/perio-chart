import React, { useId } from 'react';

/**
 * Shared outline overlay (frame + outer shadow) used by both the entry
 * cursor (active tooth column ∪ active metric row) and the selected-tooth
 * indicator on read-only boards (tooth column only). One SVG per arch:
 * the shadow is the outline shape blurred and clipped to outside the
 * shape, so it never falls inside the frame and never covers PD/GM/KTW
 * lines or BOP/SUP/PI dots. Paint it with paintCursorOutline
 * (cursorHighlight.ts).
 */
export const CursorOutlineOverlay: React.FC<{
  /** data attribute marking the overlay for lookup, e.g. 'data-cursor-outline'. */
  dataAttr: string;
}> = ({ dataAttr }) => {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <svg
      className="perio-cursor-union"
      {...{ [dataAttr]: 'true' }}
      aria-hidden="true"
    >
      <defs>
        <filter id={`perio-cursor-blur-soft-${uid}`} filterUnits="userSpaceOnUse" x="-120" y="-120" width="4000" height="3000">
          <feGaussianBlur stdDeviation="4.8" />
        </filter>
        <filter id={`perio-cursor-blur-tight-${uid}`} filterUnits="userSpaceOnUse" x="-120" y="-120" width="4000" height="3000">
          <feGaussianBlur stdDeviation="2" />
        </filter>
        <clipPath id={`perio-cursor-clip-${uid}`}>
          <path data-cursor-clip="true" clipRule="evenodd" d="" />
        </clipPath>
      </defs>
      <g clipPath={`url(#perio-cursor-clip-${uid})`}>
        <path
          data-cursor-shadow="soft"
          className="perio-cursor-shadow-soft"
          transform="translate(0,3.25)"
          filter={`url(#perio-cursor-blur-soft-${uid})`}
          d=""
        />
        <path
          data-cursor-shadow="tight"
          className="perio-cursor-shadow-tight"
          transform="translate(0,1.75)"
          filter={`url(#perio-cursor-blur-tight-${uid})`}
          d=""
        />
      </g>
      <path data-cursor-frame="true" className="perio-cursor-frame" d="" />
    </svg>
  );
};


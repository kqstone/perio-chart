import React, { useCallback, useEffect, useRef, useState } from 'react';

interface ViewState {
  scale: number;
  panX: number;
  panY: number;
}

interface PointerPos {
  x: number;
  y: number;
}

const MAX_SCALE_FACTOR = 3;
const PAN_THRESHOLD_PX = 8;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/**
 * Fit-to-viewport board with pinch zoom. The minimum scale is the fit scale
 * (whole board visible); zooming in enables single-finger panning. Taps pass
 * through to the board's own inputs/buttons as long as the finger does not
 * drag past the pan threshold.
 */
export const ZoomableBoard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [content, setContent] = useState({ width: 0, height: 0 });
  const [view, setView] = useState<ViewState | null>(null);

  const pointersRef = useRef(new Map<number, PointerPos>());
  const gestureRef = useRef<{
    startView: ViewState;
    startMid: PointerPos;
    startDist: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  useEffect(() => {
    const viewportEl = viewportRef.current;
    const contentEl = contentRef.current;
    if (!viewportEl || !contentEl) return;
    const observer = new ResizeObserver(() => {
      setViewport({ width: viewportEl.clientWidth, height: viewportEl.clientHeight });
      setContent({ width: contentEl.offsetWidth, height: contentEl.offsetHeight });
    });
    observer.observe(viewportEl);
    observer.observe(contentEl);
    return () => observer.disconnect();
  }, []);

  const fitScale =
    viewport.width > 0 && viewport.height > 0 && content.width > 0 && content.height > 0
      ? Math.min(viewport.width / content.width, viewport.height / content.height)
      : 0;

  const clampView = useCallback(
    (next: ViewState): ViewState => {
      if (!fitScale) return next;
      const scale = clamp(next.scale, fitScale, fitScale * MAX_SCALE_FACTOR);
      const overflowX = Math.max(0, (content.width * scale - viewport.width) / 2);
      const overflowY = Math.max(0, (content.height * scale - viewport.height) / 2);
      return {
        scale,
        panX: clamp(next.panX, -overflowX, overflowX),
        panY: clamp(next.panY, -overflowY, overflowY),
      };
    },
    [fitScale, content.width, content.height, viewport.width, viewport.height],
  );

  // Keep the view valid when the fit scale changes (rotation / resize):
  // stay pinned to fit if we were at fit, otherwise just re-clamp.
  const prevFitRef = useRef(0);
  useEffect(() => {
    if (!fitScale) return;
    const prevFit = prevFitRef.current;
    prevFitRef.current = fitScale;
    setView((prev) => {
      if (!prev || (prevFit > 0 && prev.scale <= prevFit * 1.001)) {
        return { scale: fitScale, panX: 0, panY: 0 };
      }
      return clampView(prev);
    });
  }, [fitScale, clampView]);

  const effective: ViewState = view ?? { scale: fitScale || 1, panX: 0, panY: 0 };
  const baseX = (viewport.width - content.width * effective.scale) / 2;
  const baseY = (viewport.height - content.height * effective.scale) / 2;

  const localPos = (event: React.PointerEvent): PointerPos => {
    const rect = viewportRef.current?.getBoundingClientRect();
    return {
      x: event.clientX - (rect?.left ?? 0),
      y: event.clientY - (rect?.top ?? 0),
    };
  };

  const handlePointerDown = (event: React.PointerEvent) => {
    pointersRef.current.set(event.pointerId, localPos(event));
    const points = [...pointersRef.current.values()];
    const mid = {
      x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
      y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
    };
    const dist =
      points.length >= 2
        ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y)
        : 0;
    gestureRef.current = {
      startView: effective,
      startMid: mid,
      startDist: dist,
      moved: points.length >= 2,
    };
    if (points.length >= 2) suppressClickRef.current = true;
  };

  const handlePointerMove = (event: React.PointerEvent) => {
    if (!pointersRef.current.has(event.pointerId) || !gestureRef.current || !fitScale) return;
    pointersRef.current.set(event.pointerId, localPos(event));
    const points = [...pointersRef.current.values()];
    const gesture = gestureRef.current;
    const mid = {
      x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
      y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
    };

    if (points.length >= 2 && gesture.startDist > 0) {
      const dist = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      const start = gesture.startView;
      const scale = clamp(
        start.scale * (dist / gesture.startDist),
        fitScale,
        fitScale * MAX_SCALE_FACTOR,
      );
      // Keep the content point under the initial midpoint under the current midpoint.
      const startBaseX = (viewport.width - content.width * start.scale) / 2;
      const startBaseY = (viewport.height - content.height * start.scale) / 2;
      const contentX = (gesture.startMid.x - startBaseX - start.panX) / start.scale;
      const contentY = (gesture.startMid.y - startBaseY - start.panY) / start.scale;
      const nextBaseX = (viewport.width - content.width * scale) / 2;
      const nextBaseY = (viewport.height - content.height * scale) / 2;
      gesture.moved = true;
      suppressClickRef.current = true;
      setView(
        clampView({
          scale,
          panX: mid.x - nextBaseX - contentX * scale,
          panY: mid.y - nextBaseY - contentY * scale,
        }),
      );
      return;
    }

    if (points.length === 1 && effective.scale > fitScale * 1.001) {
      const dx = mid.x - gesture.startMid.x;
      const dy = mid.y - gesture.startMid.y;
      if (!gesture.moved && Math.hypot(dx, dy) < PAN_THRESHOLD_PX) return;
      gesture.moved = true;
      suppressClickRef.current = true;
      setView(
        clampView({
          scale: gesture.startView.scale,
          panX: gesture.startView.panX + dx,
          panY: gesture.startView.panY + dy,
        }),
      );
    }
  };

  const endPointer = (event: React.PointerEvent) => {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size === 0) {
      gestureRef.current = null;
    } else {
      // One finger lifted mid-pinch: restart the gesture from what remains
      // so the board does not jump.
      const points = [...pointersRef.current.values()];
      gestureRef.current = {
        startView: effective,
        startMid: points[0],
        startDist: 0,
        moved: true,
      };
    }
  };

  const handleClickCapture = (event: React.MouseEvent) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
    }
  };

  // Desktop preview: wheel to zoom around the cursor.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!fitScale) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const mid = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      setView((prev) => {
        const start = prev ?? { scale: fitScale, panX: 0, panY: 0 };
        const scale = clamp(
          start.scale * Math.exp(-event.deltaY * 0.0015),
          fitScale,
          fitScale * MAX_SCALE_FACTOR,
        );
        const startBaseX = (viewport.width - content.width * start.scale) / 2;
        const startBaseY = (viewport.height - content.height * start.scale) / 2;
        const contentX = (mid.x - startBaseX - start.panX) / start.scale;
        const contentY = (mid.y - startBaseY - start.panY) / start.scale;
        const nextBaseX = (viewport.width - content.width * scale) / 2;
        const nextBaseY = (viewport.height - content.height * scale) / 2;
        return clampView({
          scale,
          panX: mid.x - nextBaseX - contentX * scale,
          panY: mid.y - nextBaseY - contentY * scale,
        });
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [fitScale, clampView, viewport.width, viewport.height, content.width, content.height]);

  return (
    <div
      ref={viewportRef}
      className="mobile-board-viewport"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onClickCapture={handleClickCapture}
    >
      <div
        ref={contentRef}
        className="mobile-board-content"
        style={{
          transform: `translate3d(${baseX + effective.panX}px, ${baseY + effective.panY}px, 0) scale(${effective.scale})`,
          visibility: fitScale ? 'visible' : 'hidden',
        }}
      >
        {children}
      </div>
    </div>
  );
};

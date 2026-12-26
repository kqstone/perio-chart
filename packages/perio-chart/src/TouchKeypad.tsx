import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  TouchKeypadContext,
  decideKeypadPlacement,
  touchDigitValue,
  type EntryKind,
  type EntryTarget,
  type EntryValue,
  type KeypadPlacement,
  type TouchKeypadContextValue,
} from './touchKeypadLogic';
import { usePerioI18n, type PerioMessages } from './i18n';

const ROMAN = ['0', 'I', 'II', 'III', 'IV'];
const KTW_VALUES = Array.from({ length: 16 }, (_, i) => i);

const KeypadButton: React.FC<{
  label: React.ReactNode;
  onPress: () => void;
  className?: string;
  disabled?: boolean;
  ariaLabel?: string;
}> = ({ label, onPress, className, disabled, ariaLabel }) => (
  <button
    type="button"
    tabIndex={-1}
    className={`perio-keypad-key ${className ?? ''}`.trim()}
    disabled={disabled}
    aria-label={ariaLabel}
    onPointerDown={(e) => e.preventDefault()}
    onClick={onPress}
  >
    {label}
  </button>
);

function entryScopeFor(el: HTMLElement | null): ParentNode {
  return el?.closest('.perio-section') ?? document;
}

function isEntryDisabled(el: HTMLElement): boolean {
  return (el as HTMLInputElement).disabled || el.getAttribute('aria-disabled') === 'true';
}

function neighbourCell(
  currentTabIndex: number | undefined,
  dir: 1 | -1,
  currentEl: HTMLElement | null,
): HTMLElement | null {
  if (currentTabIndex == null) return null;
  const scope = entryScopeFor(currentEl);
  const nodes = scope.querySelectorAll<HTMLElement>('[data-perio-entry="true"][tabindex]');
  let best: HTMLElement | null = null;
  let bestTab = dir === 1 ? Infinity : -Infinity;
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    if (isEntryDisabled(el)) continue;
    const tab = el.tabIndex;
    if (tab <= 0) continue;
    if (
      dir === 1
        ? tab > currentTabIndex && tab < bestTab
        : tab < currentTabIndex && tab > bestTab
    ) {
      best = el;
      bestTab = tab;
    }
  }
  return best;
}

function nextSideSupCell(
  currentTabIndex: number | undefined,
  currentEl: HTMLElement | null,
): HTMLElement | null {
  if (currentTabIndex == null) return null;
  const scope = entryScopeFor(currentEl);
  const current =
    currentEl ??
    scope.querySelector<HTMLElement>(`[data-perio-entry="true"][tabindex="${currentTabIndex}"]`);
  const currentFdi = current?.closest('[data-fdi]')?.getAttribute('data-fdi');
  const currentSide = current?.getAttribute('data-side');
  const nodes = scope.querySelectorAll<HTMLElement>('[data-perio-entry="true"][tabindex]');
  let bestSup: HTMLElement | null = null;
  let bestSupTab = Infinity;
  let fallback: HTMLElement | null = null;
  let fallbackTab = Infinity;
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    if (isEntryDisabled(el)) continue;
    const tab = el.tabIndex;
    if (tab <= currentTabIndex) continue;
    if (tab < fallbackTab) {
      fallback = el;
      fallbackTab = tab;
    }
    if (el.classList.contains('sup-dot')) {
      const fdi = el.closest('[data-fdi]')?.getAttribute('data-fdi');
      const side = el.getAttribute('data-side');
      if (((fdi && fdi !== currentFdi) || (side && side !== currentSide)) && tab < bestSupTab) {
        bestSup = el;
        bestSupTab = tab;
      }
    }
  }
  return bestSup ?? fallback;
}

function displayValue(target: EntryTarget, m: PerioMessages): string {
  const { kind, value } = target;
  if (kind === 'bop' || kind === 'pi' || kind === 'sup') {
    return value === true ? m.positive : value === false ? m.negative : m.unexamined;
  }
  if (value == null) return m.empty;
  if (kind === 'ktw') return `${value} mm`;
  if (kind === 'mob' || kind === 'furc') return ROMAN[Number(value)] ?? String(value);
  return String(value);
}

const kindHint = (m: PerioMessages): Record<EntryKind, string> => ({
  pd: m.hintPd,
  gm: m.hintGm,
  bop: m.hintBop,
  sup: m.hintSup,
  pi: m.hintPi,
  mob: m.hintGrade,
  furc: m.hintGrade,
  ktw: m.hintKtw,
});

export const TouchKeypadProvider: React.FC<{
  /** False in read-only boards: tapping cells never opens the panel. */
  enabled?: boolean;
  children: React.ReactNode;
}> = ({ enabled = true, children }) => {
  const { messages: m } = usePerioI18n();
  const [target, setTarget] = useState<EntryTarget | null>(null);
  const [activeEl, setActiveEl] = useState<HTMLElement | null>(null);
  const [placement, setPlacement] = useState<KeypadPlacement>('bottom');
  const [plus10, setPlus10] = useState(false);
  const [negative, setNegative] = useState(false);

  const enabledRef = useRef(enabled);
  const targetRef = useRef<EntryTarget | null>(null);
  const activeElRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const advancingRef = useRef(false);
  const advanceTimerRef = useRef<number | null>(null);
  const suppressNextSyncMeasureRef = useRef(false);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => () => {
    if (advanceTimerRef.current != null) {
      window.clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
  }, []);

  const panelHeight = useCallback(
    () => panelRef.current?.offsetHeight ?? 190,
    [],
  );

  const placeFor = useCallback((el: HTMLElement) => {
    setPlacement(decideKeypadPlacement(el.getBoundingClientRect(), window.innerHeight, panelHeight()));
  }, [panelHeight]);

  const activate = useCallback((next: EntryTarget, el: HTMLElement) => {
    if (!enabledRef.current) return;
    activeElRef.current = el;
    targetRef.current = next;
    setActiveEl(el);
    setPlus10(false);
    setNegative(false);
    setTarget(next);
    placeFor(el);
  }, [placeFor]);

  const syncIfOpen = useCallback((next: EntryTarget, el: HTMLElement) => {
    if (!enabledRef.current || !targetRef.current) return;
    activeElRef.current = el;
    targetRef.current = next;
    setActiveEl(el);
    setPlus10(false);
    setNegative(false);
    setTarget(next);
    if (!suppressNextSyncMeasureRef.current) {
      placeFor(el);
    }
  }, [placeFor]);

  const close = useCallback(() => {
    targetRef.current = null;
    activeElRef.current = null;
    setTarget(null);
    setActiveEl(null);
  }, []);

  // Keep the panel off the active row while scrolling / resizing.
  useEffect(() => {
    if (!target || !activeEl) return undefined;
    let raf = 0;
    const onMove = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (activeEl.isConnected) placeFor(activeEl);
      });
    };
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [target, activeEl, placeFor]);

  // Tap outside the panel and outside entry cells closes it; Esc too.
  useEffect(() => {
    if (!target) return undefined;
    const onPointerDown = (e: PointerEvent) => {
      const node = e.target as HTMLElement | null;
      if (!node) return;
      if (node.closest('.perio-touch-keypad')) return;
      if (node.closest('[data-perio-entry="true"]')) return;
      close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [target, close]);

  const focusCell = useCallback((next: HTMLElement | null, dir: 1 | -1) => {
    if (!next) {
      if (dir === 1) close();
      return;
    }
    suppressNextSyncMeasureRef.current = true;
    try {
      next.focus({ preventScroll: true });
    } finally {
      suppressNextSyncMeasureRef.current = false;
    }
    const rect = next.getBoundingClientRect();
    const panelH = panelHeight();
    const place = decideKeypadPlacement(rect, window.innerHeight, panelH);
    setPlacement(place);
    const safeTop = place === 'top' ? panelH + 20 : 8;
    const safeBottom = place === 'bottom' ? window.innerHeight - panelH - 20 : window.innerHeight - 8;
    if (rect.top < safeTop) window.scrollBy(0, rect.top - safeTop);
    else if (rect.bottom > safeBottom) window.scrollBy(0, rect.bottom - safeBottom);
  }, [close, panelHeight]);

  const move = useCallback((dir: 1 | -1) => {
    const current = targetRef.current;
    if (!current) return;
    focusCell(neighbourCell(current.tabIndex, dir, activeElRef.current), dir);
  }, [focusCell]);

  const scheduleAdvance = useCallback((fn: () => void) => {
    if (advanceTimerRef.current != null) {
      window.clearTimeout(advanceTimerRef.current);
    }
    advanceTimerRef.current = window.setTimeout(() => {
      advanceTimerRef.current = null;
      advancingRef.current = false;
      fn();
    }, 0);
  }, []);

  const commitAndAdvance = useCallback((value: EntryValue) => {
    const current = targetRef.current;
    if (!current || advancingRef.current) return;
    advancingRef.current = true;
    current.commit(value);
    const updated = { ...current, value };
    targetRef.current = updated;
    setTarget(updated);
    scheduleAdvance(() => move(1));
  }, [move, scheduleAdvance]);

  const commitStay = useCallback((value: EntryValue) => {
    const current = targetRef.current;
    if (!current) return;
    current.commit(value);
    const updated = { ...current, value };
    targetRef.current = updated;
    setTarget(updated);
  }, []);

  const contextValue = useMemo<TouchKeypadContextValue>(
    () => ({ enabled, activate, syncIfOpen, close }),
    [enabled, activate, syncIfOpen, close],
  );

  const handleMarkBopAndSup = useCallback(() => {
    const current = targetRef.current;
    if (!current || advancingRef.current) return;
    advancingRef.current = true;
    current.onMarkBopAndSup?.();
    const updated = { ...current, value: true };
    targetRef.current = updated;
    setTarget(updated);
    scheduleAdvance(() => move(1));
  }, [move, scheduleAdvance]);

  const handleNoSupAndNext = useCallback(() => {
    const current = targetRef.current;
    if (!current || advancingRef.current) return;
    advancingRef.current = true;
    current.onNoSupAndNext?.();
    scheduleAdvance(() => {
      const latest = targetRef.current;
      focusCell(nextSideSupCell(latest?.tabIndex, activeElRef.current), 1);
    });
  }, [focusCell, scheduleAdvance]);

  const handleClearSide = useCallback(() => {
    const current = targetRef.current;
    if (!current || advancingRef.current) return;
    advancingRef.current = true;
    current.onClearSide?.();
    const updated = { ...current, value: null };
    targetRef.current = updated;
    setTarget(updated);
    scheduleAdvance(() => move(1));
  }, [move, scheduleAdvance]);

  let keys: React.ReactNode = null;
  if (target) {
    const { kind, value } = target;
    if (kind === 'pd' || kind === 'gm') {
      keys = (
        <>
          <div className="perio-keypad-digits">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((d) => (
              <KeypadButton
                key={d}
                label={String(d)}
                onPress={() => {
                  commitAndAdvance(touchDigitValue(kind, d, plus10, negative));
                  setPlus10(false);
                  setNegative(false);
                }}
              />
            ))}
            <KeypadButton
              label="+10"
              className={`perio-keypad-plus10 ${plus10 ? 'is-on' : ''}`}
              onPress={() => setPlus10((v) => !v)}
            />
            <KeypadButton
              label={m.negativeButton}
              className={`perio-keypad-negative ${negative ? 'is-on' : ''}`}
              disabled={kind === 'pd'}
              ariaLabel={kind === 'pd' ? m.negativeUnavailablePd : m.negativeToggle}
              onPress={() => setNegative((v) => !v)}
            />
          </div>
          <div className="perio-keypad-actions">
            <KeypadButton label={m.clear} onPress={() => commitAndAdvance(null)} />
            <KeypadButton label={m.backspace} onPress={() => commitStay(null)} />
            <KeypadButton label={m.nextCell} className="perio-keypad-next" onPress={() => move(1)} />
          </div>
        </>
      );
    } else if (kind === 'ktw') {
      keys = (
        <>
          <div className="perio-keypad-ktw-grid">
            {KTW_VALUES.map((v) => (
              <KeypadButton
                key={v}
                label={v === 0 ? '0 mm' : String(v)}
                className={[
                  value === v ? 'is-on' : '',
                  v === 0 ? 'perio-keypad-ktw-zero' : v < 2 ? 'perio-keypad-ktw-low' : '',
                ].filter(Boolean).join(' ')}
                ariaLabel={v === 0 ? m.ktwZeroWarning : `${v} mm`}
                onPress={() => commitAndAdvance(v)}
              />
            ))}
          </div>
          <div className="perio-keypad-actions">
            <KeypadButton
              label={m.clear}
              className={value == null ? 'perio-keypad-clear-on' : ''}
              ariaLabel={m.ktwUnrecorded}
              onPress={() => commitAndAdvance(null)}
            />
            <KeypadButton label={m.backspace} onPress={() => commitStay(null)} />
            <KeypadButton label={m.nextCell} className="perio-keypad-next" onPress={() => move(1)} />
          </div>
        </>
      );
    } else if (kind === 'sup') {
      keys = (
        <div className="perio-keypad-choices">
          <KeypadButton
            label={m.positive}
            className={`perio-keypad-sup-positive ${value === true ? 'is-on' : ''}`}
            onPress={() => commitAndAdvance(true)}
          />
          <KeypadButton
            label={m.negative}
            className={`perio-keypad-negative-choice ${value === false ? 'is-on' : ''}`}
            onPress={() => commitAndAdvance(false)}
          />
          {target.onMarkBopAndSup ? (
            <KeypadButton
              label={m.markBopSup}
              className="perio-keypad-bop-sup"
              onPress={handleMarkBopAndSup}
            />
          ) : null}
          {target.onNoSupAndNext ? (
            <KeypadButton
              label={m.supNoAndNext}
              onPress={handleNoSupAndNext}
            />
          ) : null}
          {target.onClearSide ? (
            <KeypadButton
              label={m.clearSide}
              className={value == null ? 'perio-keypad-clear-on' : ''}
              onPress={handleClearSide}
            />
          ) : null}
          <KeypadButton label={m.nextCell} className="perio-keypad-next" onPress={() => move(1)} />
        </div>
      );
    } else if (kind === 'bop') {
      keys = (
        <div className="perio-keypad-choices">
          <KeypadButton
            label={m.positive}
            className={`perio-keypad-positive ${value === true ? 'is-on' : ''}`}
            onPress={() => commitAndAdvance(true)}
          />
          <KeypadButton
            label={m.negative}
            className={`perio-keypad-negative-choice ${value === false ? 'is-on' : ''}`}
            onPress={() => commitAndAdvance(false)}
          />
          {target.onClearSide ? (
            <KeypadButton
              label={m.clearSide}
              className={value == null ? 'perio-keypad-clear-on' : ''}
              onPress={handleClearSide}
            />
          ) : null}
          <KeypadButton label={m.nextCell} className="perio-keypad-next" onPress={() => move(1)} />
        </div>
      );
    } else if (kind === 'pi') {
      keys = (
        <div className="perio-keypad-choices">
          <KeypadButton
            label={m.positive}
            className={`perio-keypad-positive ${value === true ? 'is-on' : ''}`}
            onPress={() => commitAndAdvance(true)}
          />
          <KeypadButton
            label={m.negative}
            className={`perio-keypad-negative-choice ${value === false ? 'is-on' : ''}`}
            onPress={() => commitAndAdvance(false)}
          />
          <KeypadButton
            label={m.clear}
            className={value == null ? 'perio-keypad-clear-on' : ''}
            onPress={() => commitAndAdvance(null)}
          />
          <KeypadButton label={m.nextCell} className="perio-keypad-next" onPress={() => move(1)} />
        </div>
      );
    } else {
      const maxGrade = kind === 'furc' ? 4 : 3;
      keys = (
        <div className="perio-keypad-choices">
          {ROMAN.slice(0, maxGrade + 1).map((roman, grade) => (
            <KeypadButton
              key={roman}
              label={roman}
              className={value === grade ? 'is-on' : ''}
              onPress={() => commitAndAdvance(grade)}
            />
          ))}
          <KeypadButton
            label={m.clear}
            className={value == null ? 'perio-keypad-clear-on' : ''}
            onPress={() => commitAndAdvance(null)}
          />
          <KeypadButton label={m.nextCell} className="perio-keypad-next" onPress={() => move(1)} />
        </div>
      );
    }
  }

  return (
    <TouchKeypadContext.Provider value={contextValue}>
      {children}
      {target && (
        <div
          ref={panelRef}
          className={`perio-touch-keypad perio-touch-keypad-${placement}`}
          role="group"
          aria-label={`${m.keypadAria} ${target.label}`}
        >
          <div className="perio-keypad-head">
            <span className="perio-keypad-title">
              {m.entering} <strong>{target.label}</strong>
            </span>
            <span className="perio-keypad-current">{displayValue(target, m)}</span>
            <span className="perio-keypad-hint">{kindHint(m)[target.kind]}</span>
            <span className="perio-keypad-head-actions">
              <KeypadButton label={m.prevCell} className="perio-keypad-nav" onPress={() => move(-1)} />
              <KeypadButton label="×" className="perio-keypad-close" ariaLabel={m.closeKeypad} onPress={close} />
            </span>
          </div>
          {keys}
        </div>
      )}
    </TouchKeypadContext.Provider>
  );
};

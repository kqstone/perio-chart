import React, {
  useCallback,
  useEffect,
  useMemo,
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

function entryCells(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-perio-entry="true"][tabindex]'),
  ).filter((el) => el.tabIndex > 0 && !(el as HTMLInputElement).disabled);
}

function neighbourCell(currentTabIndex: number | undefined, dir: 1 | -1): HTMLElement | null {
  if (currentTabIndex == null) return null;
  const cells = entryCells()
    .filter((el) => (dir === 1 ? el.tabIndex > currentTabIndex : el.tabIndex < currentTabIndex))
    .sort((a, b) => a.tabIndex - b.tabIndex);
  return dir === 1 ? (cells[0] ?? null) : (cells[cells.length - 1] ?? null);
}

function displayValue(target: EntryTarget, m: PerioMessages): string {
  const { kind, value } = target;
  if (kind === 'bop' || kind === 'pi') return value ? m.positive : m.negative;
  if (value == null) return m.empty;
  if (kind === 'mob' || kind === 'furc') return ROMAN[Number(value)] ?? String(value);
  return String(value);
}

const kindHint = (m: PerioMessages): Record<EntryKind, string> => ({
  pd: m.hintPd, gm: m.hintGm, bop: m.hintToggle, pi: m.hintToggle,
  mob: m.hintGrade, furc: m.hintGrade,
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
  const [advancing, setAdvancing] = useState(false);

  const panelHeight = () =>
    document.querySelector<HTMLElement>('.perio-touch-keypad')?.offsetHeight ?? 190;

  const placeFor = useCallback((el: HTMLElement) => {
    setPlacement(decideKeypadPlacement(el.getBoundingClientRect(), window.innerHeight, panelHeight()));
  }, []);

  const activate = useCallback((next: EntryTarget, el: HTMLElement) => {
    if (!enabled) return;
    setActiveEl(el);
    setPlus10(false);
    setNegative(false);
    setTarget(next);
    placeFor(el);
  }, [enabled, placeFor]);

  const syncIfOpen = useCallback((next: EntryTarget, el: HTMLElement) => {
    if (!enabled || !target) return;
    setActiveEl(el);
    setPlus10(false);
    setNegative(false);
    setTarget(next);
    placeFor(el);
  }, [enabled, target, placeFor]);

  const close = useCallback(() => {
    setTarget(null);
    setActiveEl(null);
  }, []);

  // Read-only flip while open: the board keys this provider by readOnly,
  // so losing the edit lock remounts it and the panel closes.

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

  const move = useCallback((dir: 1 | -1) => {
    if (!target) return;
    const next = neighbourCell(target.tabIndex, dir);
    if (!next) {
      if (dir === 1) close(); // entered past the last cell: done
      return;
    }
    // preventScroll: placement logic keeps the row visible; the browser's
    // focus scroll would happily park the cell under the fixed panel.
    next.focus({ preventScroll: true });
    const rect = next.getBoundingClientRect();
    const panelH = panelHeight();
    const place = decideKeypadPlacement(rect, window.innerHeight, panelH);
    setPlacement(place);
    // If the cell is outside the strip not covered by the panel, scroll
    // just enough to bring it into that strip.
    const safeTop = place === 'top' ? panelH + 20 : 8;
    const safeBottom = place === 'bottom' ? window.innerHeight - panelH - 20 : window.innerHeight - 8;
    if (rect.top < safeTop) window.scrollBy(0, rect.top - safeTop);
    else if (rect.bottom > safeBottom) window.scrollBy(0, rect.bottom - safeBottom);
    // The focus handler (syncIfOpen) retargets the panel to the new cell.
  }, [target, close]);

  const commitAndAdvance = useCallback((value: EntryValue) => {
    if (!target || advancing) return;
    setAdvancing(true);
    target.commit(value);
    setTarget({ ...target, value });
    // Advance after React re-renders with the new data, so the next
    // cell's commit closure captures fresh tooth values (advancing in
    // the same tick would let a same-tooth next site overwrite this one).
    window.setTimeout(() => {
      setAdvancing(false);
      move(1);
    }, 0);
  }, [target, advancing, move]);

  const commitStay = useCallback((value: EntryValue) => {
    if (!target) return;
    target.commit(value);
    setTarget({ ...target, value });
  }, [target]);

  const contextValue = useMemo<TouchKeypadContextValue>(
    () => ({ enabled, activate, syncIfOpen, close }),
    [enabled, activate, syncIfOpen, close],
  );

  const keyButton = (
    label: React.ReactNode,
    onPress: () => void,
    opts: { className?: string; disabled?: boolean; ariaLabel?: string } = {},
  ) => (
    <button
      type="button"
      tabIndex={-1}
      className={`perio-keypad-key ${opts.className ?? ''}`.trim()}
      disabled={opts.disabled}
      aria-label={opts.ariaLabel}
      // Keep focus on the entry cell so its outline stays and the physical
      // keyboard keeps working while the panel is open.
      onPointerDown={(e) => e.preventDefault()}
      onClick={onPress}
    >
      {label}
    </button>
  );

  let keys: React.ReactNode = null;
  if (target) {
    const { kind, value } = target;
    if (kind === 'pd' || kind === 'gm') {
      keys = (
        <>
          <div className="perio-keypad-digits">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((d) => (
              <React.Fragment key={d}>
                {keyButton(String(d), () => {
                  commitAndAdvance(touchDigitValue(kind, d, plus10, negative));
                  setPlus10(false);
                  setNegative(false);
                })}
              </React.Fragment>
            ))}
            {keyButton('+10', () => setPlus10((v) => !v), {
              className: `perio-keypad-plus10 ${plus10 ? 'is-on' : ''}`,
            })}
            {keyButton(m.negativeButton, () => setNegative((v) => !v), {
              className: `perio-keypad-negative ${negative ? 'is-on' : ''}`,
              disabled: kind === 'pd',
              ariaLabel: kind === 'pd' ? m.negativeUnavailablePd : m.negativeToggle,
            })}
          </div>
          <div className="perio-keypad-actions">
            {keyButton(m.clear, () => commitAndAdvance(null))}
            {keyButton(m.backspace, () => commitStay(null))}
            {keyButton(m.nextCell, () => move(1), { className: 'perio-keypad-next' })}
          </div>
        </>
      );
    } else if (kind === 'bop' || kind === 'pi') {
      keys = (
        <div className="perio-keypad-choices">
          {keyButton(m.positive, () => commitAndAdvance(true), {
            className: `perio-keypad-positive ${value === true ? 'is-on' : ''}`,
          })}
          {keyButton(m.negative, () => commitAndAdvance(false), {
            className: `perio-keypad-negative-choice ${value === false ? 'is-on' : ''}`,
          })}
          {keyButton(m.clear, () => commitAndAdvance(false))}
          {keyButton(m.nextCell, () => move(1), { className: 'perio-keypad-next' })}
        </div>
      );
    } else {
      const maxGrade = kind === 'furc' ? 4 : 3;
      keys = (
        <div className="perio-keypad-choices">
          {ROMAN.slice(0, maxGrade + 1).map((roman, grade) => (
            <React.Fragment key={roman}>
              {keyButton(roman, () => commitAndAdvance(grade), {
                className: value === grade ? 'is-on' : '',
              })}
            </React.Fragment>
          ))}
          {keyButton(m.clear, () => commitAndAdvance(null), {
            className: value == null ? 'perio-keypad-clear-on' : '',
          })}
          {keyButton(m.nextCell, () => move(1), { className: 'perio-keypad-next' })}
        </div>
      );
    }
  }

  return (
    <TouchKeypadContext.Provider value={contextValue}>
      {children}
      {target && (
        <div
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
              {keyButton(m.prevCell, () => move(-1), { className: 'perio-keypad-nav' })}
              {keyButton('×', close, { className: 'perio-keypad-close', ariaLabel: m.closeKeypad })}
            </span>
          </div>
          {keys}
        </div>
      )}
    </TouchKeypadContext.Provider>
  );
};

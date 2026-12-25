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
const KTW_VALUES = Array.from({ length: 16 }, (_, i) => i);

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

function nextToothSupCell(currentTabIndex: number | undefined): HTMLElement | null {
  if (currentTabIndex == null) return null;
  const current = document.querySelector<HTMLElement>(`[data-perio-entry="true"][tabindex="${currentTabIndex}"]`);
  const currentFdi = current?.closest('[data-fdi]')?.getAttribute('data-fdi');
  const cells = entryCells()
    .filter((el) => el.tabIndex > currentTabIndex)
    .sort((a, b) => a.tabIndex - b.tabIndex);
  const differentTooth = cells.find((el) => {
    const fdi = el.closest('[data-fdi]')?.getAttribute('data-fdi');
    return fdi && fdi !== currentFdi && el.classList.contains('sup-dot');
  });
  return differentTooth ?? cells[0] ?? null;
}

function displayValue(target: EntryTarget, m: PerioMessages): string {
  const { kind, value } = target;
  if (kind === 'bop' || kind === 'pi') return value ? m.positive : m.negative;
  if (kind === 'sup') return value === true ? m.positive : value === false ? m.negative : m.supUnrecorded;
  if (value == null) return m.empty;
  if (kind === 'ktw') return `${value} mm`;
  if (kind === 'mob' || kind === 'furc') return ROMAN[Number(value)] ?? String(value);
  return String(value);
}

const kindHint = (m: PerioMessages): Record<EntryKind, string> => ({
  pd: m.hintPd,
  gm: m.hintGm,
  bop: m.hintToggle,
  sup: m.hintSup,
  pi: m.hintToggle,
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
    next.focus({ preventScroll: true });
    const rect = next.getBoundingClientRect();
    const panelH = panelHeight();
    const place = decideKeypadPlacement(rect, window.innerHeight, panelH);
    setPlacement(place);
    const safeTop = place === 'top' ? panelH + 20 : 8;
    const safeBottom = place === 'bottom' ? window.innerHeight - panelH - 20 : window.innerHeight - 8;
    if (rect.top < safeTop) window.scrollBy(0, rect.top - safeTop);
    else if (rect.bottom > safeBottom) window.scrollBy(0, rect.bottom - safeBottom);
  }, [close]);

  const move = useCallback((dir: 1 | -1) => {
    if (!target) return;
    focusCell(neighbourCell(target.tabIndex, dir), dir);
  }, [target, focusCell]);

  const commitAndAdvance = useCallback((value: EntryValue) => {
    if (!target || advancing) return;
    setAdvancing(true);
    target.commit(value);
    setTarget({ ...target, value });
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
    } else if (kind === 'ktw') {
      keys = (
        <>
          <div className="perio-keypad-ktw-grid">
            {KTW_VALUES.map((v) => (
              <React.Fragment key={v}>
                {keyButton(v === 0 ? '0 mm' : String(v), () => commitAndAdvance(v), {
                  className: [
                    value === v ? 'is-on' : '',
                    v === 0 ? 'perio-keypad-ktw-zero' : v < 2 ? 'perio-keypad-ktw-low' : '',
                  ].filter(Boolean).join(' '),
                  ariaLabel: v === 0 ? m.ktwZeroWarning : `${v} mm`,
                })}
              </React.Fragment>
            ))}
          </div>
          <div className="perio-keypad-actions">
            {keyButton(m.clear, () => commitAndAdvance(null), {
              className: value == null ? 'perio-keypad-clear-on' : '',
              ariaLabel: m.ktwUnrecorded,
            })}
            {keyButton(m.backspace, () => commitStay(null))}
            {keyButton(m.nextCell, () => move(1), { className: 'perio-keypad-next' })}
          </div>
        </>
      );
    } else if (kind === 'sup') {
      keys = (
        <div className="perio-keypad-choices">
          {keyButton(m.positive, () => commitAndAdvance(true), {
            className: `perio-keypad-sup-positive ${value === true ? 'is-on' : ''}`,
          })}
          {keyButton(m.negative, () => commitAndAdvance(false), {
            className: `perio-keypad-negative-choice ${value === false ? 'is-on' : ''}`,
          })}
          {target.onMarkBopAndSup
            ? keyButton(m.markBopSup, () => {
                if (advancing) return;
                setAdvancing(true);
                target.onMarkBopAndSup?.();
                setTarget({ ...target, value: true });
                window.setTimeout(() => {
                  setAdvancing(false);
                  move(1);
                }, 0);
              }, { className: 'perio-keypad-bop-sup' })
            : null}
          {target.onNoSupAndNext
            ? keyButton(m.supNoAndNext, () => {
                if (advancing) return;
                setAdvancing(true);
                target.onNoSupAndNext?.();
                window.setTimeout(() => {
                  setAdvancing(false);
                  focusCell(nextToothSupCell(target.tabIndex), 1);
                }, 0);
              })
            : null}
          {keyButton(m.nextCell, () => move(1), { className: 'perio-keypad-next' })}
        </div>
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

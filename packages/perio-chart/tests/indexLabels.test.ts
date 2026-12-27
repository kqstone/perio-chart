import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PerioChartBoard } from '../src/PerioChartBoard';
import { getArchRowSpecs } from '../src/boardRows';
import { computeCalValue } from '../src/calValue';
import { resolvePerioMessages, type PerioLocale, type PerioMessages } from '../src/i18n';
import { createDefaultChartData, createDefaultToothData } from '../src/types';

function renderBoard(
  showCalRow = false,
  options?: { locale?: PerioLocale; messages?: Partial<PerioMessages>; teeth?: number[]; chartOnly?: boolean },
): string {
  const chartData = createDefaultChartData();
  chartData['16'] = {
    ...createDefaultToothData(),
    probing_depth_buccal: [5, 4, null],
    recession_buccal: [2, -1, 3],
  };
  return renderToString(
    createElement(PerioChartBoard, {
      chartData,
      showCalRow,
      locale: options?.locale,
      messages: options?.messages,
      teeth: options?.teeth,
      chartOnly: options?.chartOnly,
      onToothChange: () => undefined,
    }),
  );
}

describe('index row labels', () => {
  it('shows PD/GM/BOP/PI/MOB/FURC with Chinese + English hover full names in zh', () => {
    const html = renderBoard();
    for (const label of ['PD', 'GM', 'BOP', 'PI', 'MOB', 'FURC']) {
      expect(html).toContain(`>${label}<`);
    }
    for (const hint of [
      '探诊深度（Probing Depth）',
      '龈缘位置（Gingival Margin）',
      '探诊出血（Bleeding on Probing）',
      '菌斑指数（Plaque Index）',
      '松动度（Mobility）',
      '根分叉病变（Furcation Involvement）',
    ]) {
      expect(html).toContain(`data-tooltip="${hint}"`);
    }
    for (const label of ['颊侧', '腭侧', '舌侧']) {
      expect(html).toContain(`>${label}<`);
    }
    for (const old of ['REC', 'Plq', 'Mob', 'Furc', 'SUP']) {
      expect(html).not.toContain(`>${old}<`);
    }
    // Left label column has no FDI word; tooth numbers themselves stay.
    expect(html).not.toContain('>FDI<');
    expect(html).toContain('>16<');
    // No native title tooltips reintroduced.
    expect(html).not.toContain(' title=');
  });

  it('shows English row labels and English-only hover full names in en', () => {
    const html = renderBoard(false, { locale: 'en' });
    for (const label of ['Buccal', 'Palatal', 'Lingual']) {
      expect(html).toContain(`>${label}<`);
    }
    for (const hint of [
      'Probing Depth',
      'Gingival Margin',
      'Bleeding on Probing',
      'Plaque Index',
      'Mobility',
      'Furcation Involvement',
    ]) {
      expect(html).toContain(`data-tooltip="${hint}"`);
    }
    expect(html).not.toContain('探诊深度（Probing Depth）');
  });

  it('supports overriding index labels and titles via messages', () => {
    const html = renderBoard(false, {
      locale: 'en',
      messages: { gmLabel: 'REC', pdTitle: 'Pocket Depth' },
    });
    expect(html).toContain('>REC<');
    expect(html).toContain('data-tooltip="Pocket Depth"');
  });

  it('does not render Right/Left header row in full, single-tooth, or chartOnly views', () => {
    for (const html of [
      renderBoard(),
      renderBoard(false, { locale: 'en' }),
      renderBoard(false, { teeth: [16] }),
      renderBoard(false, { chartOnly: true }),
    ]) {
      expect(html).not.toContain('>Right<');
      expect(html).not.toContain('>Left<');
    }
  });

  it('uses Palatal for upper inner and Lingual for lower inner in boardRows', () => {
    const zhUpper = getArchRowSpecs(true, false, false, false, undefined, false, resolvePerioMessages('zh'));
    const zhLower = getArchRowSpecs(false, false, false, false, undefined, false, resolvePerioMessages('zh'));
    expect(zhUpper.filter((r) => r.row === 'svg').map((r) => r.label)).toEqual(['颊侧', '腭侧']);
    expect(zhLower.filter((r) => r.row === 'svg').map((r) => r.label)).toEqual(['舌侧', '颊侧']);

    const enUpper = getArchRowSpecs(true, false, false, false, undefined, false, resolvePerioMessages('en'));
    const enLower = getArchRowSpecs(false, false, false, false, undefined, false, resolvePerioMessages('en'));
    expect(enUpper.filter((r) => r.row === 'svg').map((r) => r.label)).toEqual(['Buccal', 'Palatal']);
    expect(enLower.filter((r) => r.row === 'svg').map((r) => r.label)).toEqual(['Lingual', 'Buccal']);
  });

  it('does not render CAL in the entry board by default', () => {
    expect(renderBoard()).not.toContain('>CAL<');
  });

  it('renders derived CAL row only when showCalRow is on (print)', () => {
    const html = renderBoard(true);
    expect(html).toContain('>CAL<');
    expect(html).toContain('data-tooltip="临床附着水平（Clinical Attachment Level）"');
    const enHtml = renderBoard(true, { locale: 'en' });
    expect(enHtml).toContain('data-tooltip="Clinical Attachment Level"');
    // 16 buccal: PD 5 + GM 2 = 7; PD 4 + GM -1 = 3; PD blank -> CAL blank.
    expect(html).toContain('>7<');
    expect(html).toContain('>3<');
  });
});

describe('computeCalValue', () => {
  it('adds signed GM to PD', () => {
    expect(computeCalValue(5, 2)).toBe(7);
    expect(computeCalValue(4, -1)).toBe(3);
    expect(computeCalValue(6, -3)).toBe(3);
  });

  it('treats measured 0 as a real value and blank as null', () => {
    expect(computeCalValue(0, 2)).toBe(2);
    expect(computeCalValue(5, 0)).toBe(5);
    expect(computeCalValue(0, 0)).toBe(0);
    expect(computeCalValue(0, -3)).toBe(-3);
    expect(computeCalValue(null, 2)).toBeNull();
    expect(computeCalValue(5, undefined)).toBeNull();
    expect(computeCalValue(null, null)).toBeNull();
  });
});

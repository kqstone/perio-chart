import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PerioChartBoard } from '../src/PerioChartBoard';
import { computeCalValue } from '../src/calValue';
import { createDefaultChartData, createDefaultToothData } from '../src/types';

function renderBoard(showCalRow = false): string {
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
      onToothChange: () => undefined,
    }),
  );
}

describe('index row labels', () => {
  it('shows PD/GM/BOP/PI/MOB/FURC with English hover full names only', () => {
    const html = renderBoard();
    for (const label of ['PD', 'GM', 'BOP', 'PI', 'MOB', 'FURC']) {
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
    for (const old of ['REC', 'Plq', 'Mob', 'Furc', 'SUP']) {
      expect(html).not.toContain(`>${old}<`);
    }
    // Left label column has no FDI word; tooth numbers themselves stay.
    expect(html).not.toContain('>FDI<');
    expect(html).toContain('>16<');
    // No native title tooltips reintroduced.
    expect(html).not.toContain(' title=');
  });

  it('does not render CAL in the entry board by default', () => {
    expect(renderBoard()).not.toContain('>CAL<');
  });

  it('renders derived CAL row only when showCalRow is on (print)', () => {
    const html = renderBoard(true);
    expect(html).toContain('>CAL<');
    expect(html).toContain('data-tooltip="Clinical Attachment Level"');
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

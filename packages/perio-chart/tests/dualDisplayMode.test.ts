import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  PerioChartBoard,
  buildChartData,
  computeBopStats,
  computeKtwStats,
  computePiStats,
  computeSupStats,
  type ChartData,
} from '../src/index';

const NOOP = () => undefined;

function buildRichSampleChart(): ChartData {
  const chart = buildChartData();

  // Healthy anterior + premolar
  for (const fdi of [11, 12, 13, 21, 22, 23, 41, 42, 31, 32]) {
    const t = chart[String(fdi)];
    t.recession_buccal = [-2, -1, -2];
    t.probing_depth_buccal = [2, 2, 3];
    t.recession_lingual = [-2, -1, -2];
    t.probing_depth_lingual = [2, 1, 2];
    t.keratinized_tissue_width = 4;
  }

  // Deep pockets, recession, BOP/SUP/PI, FURC, MOB
  const t16 = chart['16'];
  t16.recession_buccal = [2, 3, 1];
  t16.probing_depth_buccal = [6, 5, 4];
  t16.bleeding_buccal = [true, false, true];
  t16.suppuration_buccal = [true, false, false];
  t16.recession_lingual = [1, 2, 2];
  t16.probing_depth_lingual = [5, 4, 6];
  t16.bleeding_lingual = [false, true, true];
  t16.furcation_buccal = [2];
  t16.furcation_lingual = [1, 2];
  t16.plaque = [true, false, true, true];
  t16.keratinized_tissue_width = 2;
  t16.mobility = 1;

  // Bridge pontic (Decision 6B) flanked by natural abutments
  chart['14'].recession_buccal = [1, 1, 1];
  chart['14'].probing_depth_buccal = [3, 3, 4];
  chart['15'].tooth_type = 'bridge';

  // Implant (Decision 7B)
  chart['26'].tooth_type = 'implant';
  chart['26'].recession_buccal = [0, 0, 0];
  chart['26'].probing_depth_buccal = [4, 3, 4];
  chart['26'].bleeding_buccal = [true, false, false];
  chart['26'].keratinized_tissue_width = 3;

  // Missing tooth
  chart['18'].tooth_type = 'missing';
  chart['28'].tooth_type = 'missing';

  // Pure PD (GM all null, Decision 8A)
  chart['46'].probing_depth_buccal = [4, 5, 6];
  chart['46'].recession_buccal = [null, null, null];
  chart['46'].bleeding_buccal = [false, true, true];
  chart['46'].furcation_buccal = [1];

  return chart;
}

/**
 * Normalize React useId() tokens so static markup comparisons remain deterministic
 * across repeated renders.
 */
function normalizeIds(html: string): string {
  const idMap = new Map<string, string>();
  let nextIdx = 0;
  const mapId = (raw: string) => {
    let mapped = idMap.get(raw);
    if (!mapped) {
      mapped = `uid_${nextIdx++}`;
      idMap.set(raw, mapped);
    }
    return mapped;
  };
  return html
    .replace(/id="([^"]+)"/g, (_m, id) => `id="${mapId(id)}"`)
    .replace(/url\(#([^)]+)\)/g, (_m, id) => `url(#${mapId(id)})`);
}

function extractEntryCellTexts(html: string): string[] {
  const matches = html.match(/<(?:div|span)[^>]*class="[^"]*(?:perio-num-cell|cal-cell|ktw-input|mobility-input)[^"]*"[^>]*>[^<]*<\/(?:div|span)>/g) ?? [];
  return matches.map((tag) => tag.replace(/<[^>]+>/g, '').trim());
}

describe('PerioChartBoard dual display modes (classic / anatomic)', () => {
  it('classic default and explicit chartDisplayMode="classic" produce zero-diff HTML snapshots', () => {
    const chart = buildRichSampleChart();

    const defaultHtml = normalizeIds(
      renderToStaticMarkup(
        React.createElement(PerioChartBoard, {
          chartData: chart,
          showCalRow: true,
          visibleItems: ['pd', 'gm', 'ktw', 'bop', 'sup', 'pi', 'furc', 'mob'],
          onToothChange: NOOP,
        }),
      ),
    );
    const explicitClassicHtml = normalizeIds(
      renderToStaticMarkup(
        React.createElement(PerioChartBoard, {
          chartData: chart,
          chartDisplayMode: 'classic',
          showCalRow: true,
          visibleItems: ['pd', 'gm', 'ktw', 'bop', 'sup', 'pi', 'furc', 'mob'],
          onToothChange: NOOP,
        }),
      ),
    );

    expect(defaultHtml).toBe(explicitClassicHtml);
    // Classic renders classic tooth-svg-slot & depth-line-overlay and no anatomic markers
    expect(defaultHtml).toContain('tooth-svg-slot');
    expect(defaultHtml).toContain('depth-line-overlay');
    expect(defaultHtml).not.toContain('anatomic-arch-svg');
    expect(defaultHtml).not.toContain('perio-display-anatomic');
    expect(defaultHtml).not.toContain('anatomic-sep-diag');

    // Also verify chartOnly, invertLingual, single-tooth, and hideToothChart zero-diff
    for (const extraProps of [
      { chartOnly: true, readOnly: true },
      { invertLingual: true },
      { hideToothChart: true },
      { chartOnly: true, readOnly: true, hideRowLabels: true, teeth: [16] },
    ]) {
      const a = normalizeIds(
        renderToStaticMarkup(
          React.createElement(PerioChartBoard, {
            chartData: chart,
            ...extraProps,
            onToothChange: NOOP,
          }),
        ),
      );
      const b = normalizeIds(
        renderToStaticMarkup(
          React.createElement(PerioChartBoard, {
            chartData: chart,
            chartDisplayMode: 'classic',
            ...extraProps,
            onToothChange: NOOP,
          }),
        ),
      );
      expect(a).toBe(b);
    }
  });

  it('anatomic mode renders proportional tooth rows, curved CEJ/GM/PD, bridge dashed line, and 1丙 diagonal separators', () => {
    const chart = buildRichSampleChart();
    const html = renderToStaticMarkup(
      React.createElement(PerioChartBoard, {
        chartData: chart,
        chartDisplayMode: 'anatomic',
        showCalRow: true,
        visibleItems: ['pd', 'gm', 'ktw', 'bop', 'sup', 'pi', 'furc', 'mob'],
        onToothChange: NOOP,
      }),
    );

    expect(html).toContain('perio-display-anatomic');
    // 4 anatomic SVG arch rows (upper buccal, upper palatal, lower lingual, lower buccal)
    expect((html.match(/class="anatomic-arch-svg"/g) ?? []).length).toBe(4);
    // Decision 1丙: diagonal dashed separators & midline bridging tooth row to input grid
    expect(html).toContain('anatomic-sep-diag');
    expect(html).toContain('anatomic-sep-midline');
    // Curved CEJ, solid GM, dashed bridge mucosal line (6B), smooth PD, KTW, depthFills, markers
    expect(html).toContain('tooth-svg-cej');
    expect(html).toContain('depth-line-rec');
    expect(html).toContain('depth-line-rec-bridge');
    expect(html).toContain('depth-line-pd');
    expect(html).toContain('depth-line-ktw');
    expect(html).toContain('linearGradient');
    expect(html).toContain('tooth-dot-bop');
    expect(html).toContain('tooth-dot-sup');
    expect(html).toContain('tooth-dot-plaque');
    expect(html).toContain('furcation-marker');
    expect(html).toContain('anatomic-tooth-missing-x');
    // Classic per-tooth slot wrapper is not rendered in anatomic mode
    expect(html).not.toContain('tooth-svg-slot');
  });

  it('switching between classic and anatomic never mutates chartData, stats, or displayed entry values (T13)', () => {
    const chart = buildRichSampleChart();
    const beforeJson = JSON.stringify(chart);
    const snapshotStats = (d: ChartData) => ({
      ktw: computeKtwStats(d),
      bop: computeBopStats(d),
      sup: computeSupStats(d),
      pi: computePiStats(d),
    });
    const beforeStats = snapshotStats(chart);

    const classicHtml = renderToStaticMarkup(
      React.createElement(PerioChartBoard, {
        chartData: chart,
        chartDisplayMode: 'classic',
        showCalRow: true,
        visibleItems: ['pd', 'gm', 'ktw', 'bop', 'sup', 'pi', 'furc', 'mob'],
        onToothChange: NOOP,
      }),
    );
    const anatomicHtml = renderToStaticMarkup(
      React.createElement(PerioChartBoard, {
        chartData: chart,
        chartDisplayMode: 'anatomic',
        showCalRow: true,
        visibleItems: ['pd', 'gm', 'ktw', 'bop', 'sup', 'pi', 'furc', 'mob'],
        onToothChange: NOOP,
      }),
    );
    const classicAfterHtml = renderToStaticMarkup(
      React.createElement(PerioChartBoard, {
        chartData: chart,
        chartDisplayMode: 'classic',
        showCalRow: true,
        visibleItems: ['pd', 'gm', 'ktw', 'bop', 'sup', 'pi', 'furc', 'mob'],
        onToothChange: NOOP,
      }),
    );

    // Chart data and computed stats are completely invariant
    expect(JSON.stringify(chart)).toBe(beforeJson);
    expect(snapshotStats(chart)).toEqual(beforeStats);
    // Returning to classic matches original classic snapshot byte-for-byte
    expect(normalizeIds(classicAfterHtml)).toBe(normalizeIds(classicHtml));
    // All numeric / CAL / KTW / MOB cell values match identically across modes
    expect(extractEntryCellTexts(anatomicHtml)).toEqual(extractEntryCellTexts(classicHtml));
  });

  it('supports orthogonal props in anatomic mode (hideToothChart, chartOnly, single-tooth compare, invertLingual)', () => {
    const chart = buildRichSampleChart();

    const hiddenHtml = renderToStaticMarkup(
      React.createElement(PerioChartBoard, {
        chartData: chart,
        chartDisplayMode: 'anatomic',
        hideToothChart: true,
        onToothChange: NOOP,
      }),
    );
    expect(hiddenHtml).not.toContain('anatomic-arch-svg');

    const singleToothHtml = renderToStaticMarkup(
      React.createElement(PerioChartBoard, {
        chartData: chart,
        chartDisplayMode: 'anatomic',
        chartOnly: true,
        readOnly: true,
        hideRowLabels: true,
        teeth: [16],
        onToothChange: NOOP,
      }),
    );
    expect((singleToothHtml.match(/class="anatomic-arch-svg"/g) ?? []).length).toBe(2);
    // Single tooth has no internal inter-tooth diagonal separators
    expect(singleToothHtml).not.toContain('anatomic-sep-diag');

    const invertedHtml = renderToStaticMarkup(
      React.createElement(PerioChartBoard, {
        chartData: chart,
        chartDisplayMode: 'anatomic',
        invertLingual: true,
        onToothChange: NOOP,
      }),
    );
    expect((invertedHtml.match(/class="anatomic-arch-svg"/g) ?? []).length).toBe(4);
  });
});

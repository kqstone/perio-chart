import { describe, expect, it } from 'vitest';
import {
  createDefaultChartData,
  findCursorElement,
  isSameCursorTarget,
  resolveCursorTargetFromElement,
  type CursorTarget,
} from '@kqstone/perio-chart';
import {
  VoiceSessionEngine,
  boardCursorToVoiceCursorPatch,
  resolveDisplayedVoiceCursor,
  voiceCursorToBoardCursor,
  type VoiceCursor,
} from '../src';

describe('VoiceSessionEngine.setCursor (unified manual -> voice sync)', () => {
  it('moves tooth/metric/side/siteIndex, preserves recorded sites, and continues dictation from new site', () => {
    const engine = new VoiceSessionEngine(createDefaultChartData(), 'u1');
    engine.activate();

    // Dictate partial PD on 26 buccal: mesial=5, mid=4 (distal still empty)
    engine.feedFinal('现在到左上六颊侧探诊深度五四');
    expect(engine.chart['26'].probing_depth_buccal).toEqual([5, 4, null]);
    expect(engine.cursor.fdi).toBe(26);
    expect(engine.cursor.siteIndex).toBe(2);

    // Move away to 17 buccal, then click back into 26 buccal mid site (index=1)
    engine.setCursor({ fdi: 17, metric: 'PD', side: 'buccal', siteIndex: 0 });
    expect(engine.chart['26'].probing_depth_buccal).toEqual([5, 4, null]);

    const next = engine.setCursor({ fdi: 26, metric: 'PD', side: 'buccal', siteIndex: 1 });
    expect(next).toEqual({
      fdi: 26,
      metric: 'PD',
      side: 'buccal',
      siteIndex: 1,
      direction: 'mesialToDistal',
    });
    // Recorded sites stay intact
    expect(engine.chart['26'].probing_depth_buccal).toEqual([5, 4, null]);

    // Subsequent voice dictation writes from mid (4) -> distal (6) and advances to 27 mesial (0)
    const ev = engine.feedFinal('三六');
    expect(engine.chart['26'].probing_depth_buccal).toEqual([5, 3, 6]);
    expect(ev.cursor.fdi).toBe(27);
    expect(ev.cursor.siteIndex).toBe(0);
  });

  it('updates snake direction automatically on quadrant/side change and preserves direction inside same quadrant+side', () => {
    const engine = new VoiceSessionEngine(createDefaultChartData(), 'u2');
    engine.activate();

    // Upper-right buccal defaults to distalToMesial
    expect(engine.cursor.direction).toBe('distalToMesial');
    // Force custom direction inside same quadrant+side
    engine.setCursor({ fdi: 16, metric: 'PD', side: 'buccal', siteIndex: 0, direction: 'mesialToDistal' });
    const sameStage = engine.setCursor({ fdi: 15, metric: 'GM', side: 'buccal', siteIndex: 1 });
    expect(sameStage.direction).toBe('mesialToDistal');
    expect(sameStage.metric).toBe('GM');

    // Cross to upper-left buccal -> VOICE_ROUTE direction is mesialToDistal
    const upperLeft = engine.setCursor({ fdi: 24, side: 'buccal', siteIndex: 0 });
    expect(upperLeft.direction).toBe('mesialToDistal');

    // Cross to upper-left palatal -> VOICE_ROUTE direction is distalToMesial
    const upperLeftPalatal = engine.setCursor({ fdi: 26, side: 'lingual' });
    expect(upperLeftPalatal.direction).toBe('distalToMesial');
    expect(upperLeftPalatal.siteIndex).toBe(2);

    // Cross to lower-left lingual -> VOICE_ROUTE direction is mesialToDistal
    const lowerLeftLingual = engine.setCursor({ fdi: 36, side: 'lingual' });
    expect(lowerLeftLingual.direction).toBe('mesialToDistal');
    expect(lowerLeftLingual.siteIndex).toBe(0);
  });

  it('handles single-site metrics (KTW, MOB, lingual PI) and upper-molar palatal FURC', () => {
    const engine = new VoiceSessionEngine(createDefaultChartData(), 'u3');
    engine.activate();

    const ktw = engine.setCursor({ fdi: 23, metric: 'KTW', side: 'lingual', siteIndex: 2 });
    expect(ktw.side).toBe('buccal');
    expect(ktw.siteIndex).toBe(1);

    const mob = engine.setCursor({ fdi: 11, metric: 'MOB', side: 'buccal', siteIndex: 2 });
    expect(mob.siteIndex).toBe(0);

    const lingualPi = engine.setCursor({ fdi: 36, metric: 'PI', side: 'lingual', siteIndex: 2 });
    expect(lingualPi.side).toBe('lingual');
    expect(lingualPi.siteIndex).toBe(0);

    const palatalFurc = engine.setCursor({ fdi: 16, metric: 'FURC', side: 'lingual', siteIndex: 1 });
    expect(palatalFurc.siteIndex).toBe(1);

    const lowerFurc = engine.setCursor({ fdi: 46, metric: 'FURC', side: 'buccal', siteIndex: 2 });
    expect(lowerFurc.siteIndex).toBe(0);
  });

  it('clears active exception-list context and pending correction/quadrant without writing DSL or undo stack', () => {
    const engine = new VoiceSessionEngine(createDefaultChartData(), 'u4');
    engine.activate();

    // Start reverse PI exception list (polarity = false) + pending correction
    engine.feedFinal('我只报没有菌斑的地方');
    const prevUndo = engine.canUndo;
    const prevAuditLen = engine.getAuditLog().length;

    // Manual click switches to 17 buccal PD distal (direction is distalToMesial -> fills 2,1,0)
    engine.setCursor({ fdi: 17, metric: 'PD', side: 'buccal', siteIndex: 2 });
    expect(engine.canUndo).toBe(prevUndo);
    expect(engine.getAuditLog().length).toBe(prevAuditLen);

    // Next utterance writes PD 4,5,6 onto 17 buccal instead of being hijacked by PI list
    engine.feedFinal('四五六');
    expect(engine.chart['17'].probing_depth_buccal).toEqual([6, 5, 4]);
    expect(engine.chart['17'].plaque).toEqual([null, null, null, null]);

    // Pending correction announced before click is also cleared by manual click
    engine.feedFinal('17录错了');
    engine.setCursor({ fdi: 25, metric: 'PD', side: 'buccal', siteIndex: 0 });
    engine.feedFinal('323');
    // Should write onto 25 (new cursor), NOT overwrite 17 (stale pending correction)
    expect(engine.chart['25'].probing_depth_buccal).toEqual([3, 2, 3]);
    expect(engine.chart['17'].probing_depth_buccal).toEqual([6, 5, 4]);
  });

  it('skips missing/non-applicable teeth when setCursor targets them', () => {
    const chart = createDefaultChartData();
    chart['18'].tooth_type = 'missing';
    chart['14'].tooth_type = 'implant';
    const engine = new VoiceSessionEngine(chart, 'u5');
    engine.activate();

    const afterMissing = engine.setCursor({ fdi: 18, metric: 'PD', side: 'buccal', siteIndex: 2 });
    expect(afterMissing.fdi).toBe(17);

    const afterImplantFurc = engine.setCursor({ fdi: 14, metric: 'FURC', side: 'buccal' });
    expect(afterImplantFurc.fdi).not.toBe(14);
    expect([16, 17, 26, 27, 28, 36, 37, 38, 46, 47, 48]).toContain(afterImplantFurc.fdi);
  });
});

describe('VoiceSessionEngine pause/undo/lastCommittedWrites/previewPartialsWithCursor', () => {
  it('supports manual pause, undo while PAUSED, and keeps lastCommittedWrites accurate', () => {
    const engine = new VoiceSessionEngine(createDefaultChartData(), 'u6');
    expect(engine.pause('manual')).toBeNull();
    engine.activate();

    engine.feedFinal('现在到左上五颊侧探诊深度三二三');
    expect(engine.lastCommittedWrites.length).toBe(3);
    expect(engine.lastCommittedWrites[0]).toMatchObject({ fdi: 25, metric: 'PD', side: 'buccal' });

    const pausedEv = engine.pause('manual');
    expect(pausedEv).not.toBeNull();
    expect(pausedEv?.state).toBe('PAUSED');
    expect(pausedEv?.pauseReason).toBe('manual');
    expect(pausedEv?.connectionAction).toBe('disconnect');

    const undoneEv = engine.undo();
    expect(undoneEv).not.toBeNull();
    expect(undoneEv?.state).toBe('PAUSED');
    expect(engine.chart['25'].probing_depth_buccal).toEqual([null, null, null]);
    expect(engine.lastCommittedWrites).toEqual([]);
    expect(engine.undo()).toBeNull();
  });

  it('previewPartialsWithCursor returns provisional chart + cursor + lastWrite without mutating committed state', () => {
    const engine = new VoiceSessionEngine(createDefaultChartData(), 'u7');
    engine.activate();
    engine.setCursor({ fdi: 26, metric: 'PD', side: 'buccal', siteIndex: 0 });

    const preview = engine.previewPartialsWithCursor(['五四六']);
    expect(preview.chart['26'].probing_depth_buccal).toEqual([5, 4, 6]);
    expect(preview.lastWrite).toMatchObject({ fdi: 26, side: 'buccal', siteIndex: 2, metric: 'PD', value: 6 });
    // Committed chart untouched
    expect(engine.chart['26'].probing_depth_buccal).toEqual([null, null, null]);
    expect(engine.cursor.fdi).toBe(26);
    expect(engine.cursor.siteIndex).toBe(0);

    // Displayed cursor stays anchored on 26 while partial writes finish on 26
    const displayed = resolveDisplayedVoiceCursor(engine.cursor, preview);
    expect(displayed.fdi).toBe(26);
    expect(displayed.siteIndex).toBe(2);
    expect(displayed.metric).toBe('PD');

    // Context-only partial (no write) advances displayed cursor to target tooth
    const ctxPreview = engine.previewPartialsWithCursor(['现在到右下六舌侧']);
    const ctxDisplayed = resolveDisplayedVoiceCursor(engine.cursor, ctxPreview);
    expect(ctxDisplayed.fdi).toBe(46);
    expect(ctxDisplayed.side).toBe('lingual');
  });
});

describe('voiceCursor mapping & cursorHighlight single-cursor helpers', () => {
  it('round-trips all 8 metrics between VoiceCursor and PerioCursorPosition / CursorTarget', () => {
    const samples: VoiceCursor[] = [
      { fdi: 16, metric: 'PD', side: 'buccal', siteIndex: 2, direction: 'distalToMesial' },
      { fdi: 26, metric: 'GM', side: 'lingual', siteIndex: 1, direction: 'distalToMesial' },
      { fdi: 36, metric: 'BOP', side: 'buccal', siteIndex: 0, direction: 'distalToMesial' },
      { fdi: 46, metric: 'SUP', side: 'lingual', siteIndex: 2, direction: 'distalToMesial' },
      { fdi: 25, metric: 'PI', side: 'buccal', siteIndex: 1, direction: 'mesialToDistal' },
      { fdi: 25, metric: 'PI', side: 'lingual', siteIndex: 0, direction: 'distalToMesial' },
      { fdi: 14, metric: 'KTW', side: 'buccal', siteIndex: 1, direction: 'mesialToDistal' },
      { fdi: 16, metric: 'FURC', side: 'lingual', siteIndex: 1, direction: 'distalToMesial' },
      { fdi: 41, metric: 'MOB', side: 'buccal', siteIndex: 0, direction: 'mesialToDistal' },
    ];
    for (const c of samples) {
      const boardPos = voiceCursorToBoardCursor(c);
      const target: CursorTarget = {
        fdi: boardPos.fdi,
        row: boardPos.row,
        rowKey: `${boardPos.row}-key`,
        side: boardPos.side,
        siteIndex: boardPos.siteIndex,
      };
      const patch = boardCursorToVoiceCursorPatch(target);
      expect(patch).not.toBeNull();
      expect(patch?.fdi).toBe(c.fdi);
      expect(patch?.metric).toBe(c.metric);
      expect(patch?.siteIndex).toBe(c.siteIndex);
      if (c.metric !== 'MOB' && c.metric !== 'KTW') {
        expect(patch?.side).toBe(c.side);
      }
      expect(isSameCursorTarget(target, boardPos)).toBe(true);
    }
    expect(boardCursorToVoiceCursorPatch({ fdi: 16, row: 'svg', rowKey: 'top-svg', side: 'buccal' })).toBeNull();
    expect(boardCursorToVoiceCursorPatch({ fdi: 16, row: 'fdi', rowKey: 'fdi' })).toBeNull();
  });

  it('parses data-site-index in resolveCursorTargetFromElement and locates exact/fallback entry elements', () => {
    const exactEl = {
      nodeType: 1,
      getAttribute: (k: string) => (k === 'data-site-index' ? '2' : null),
    } as unknown as HTMLElement;
    const fallbackEl = {
      nodeType: 1,
      getAttribute: (k: string) => (k === 'data-site-index' ? '0' : null),
    } as unknown as HTMLElement;
    const toothCell = {
      querySelector: (sel: string) => (sel.includes('data-site-index="2"') ? exactEl : null),
      querySelectorAll: () => [fallbackEl],
    } as unknown as HTMLElement;
    const rowEl = {
      querySelector: (sel: string) => (sel.includes('data-fdi="26"') ? toothCell : null),
    } as unknown as HTMLElement;
    const archEl = {
      querySelector: (sel: string) => (sel.includes('data-row-kind="pd"') ? rowEl : null),
    } as unknown as HTMLElement;
    const boardEl = {
      querySelector: (sel: string) => (sel.includes('data-arch="upper"') ? archEl : null),
    } as unknown as Element;

    expect(findCursorElement(boardEl, { fdi: 26, row: 'pd', side: 'buccal', siteIndex: 2 })).toBe(exactEl);
    expect(findCursorElement(boardEl, { fdi: 26, row: 'pd', side: 'buccal', siteIndex: 0 })).toBe(fallbackEl);

    // resolveCursorTargetFromElement attaches siteIndex only when data-site-index is numeric
    const mockRow = {
      getAttribute: (k: string) =>
        ({ 'data-row-key': 'top-pd', 'data-row-kind': 'pd', 'data-row-side': 'buccal' }[k] ?? null),
    };
    const mockCell = { getAttribute: (k: string) => (k === 'data-fdi' ? '26' : null) };
    const entryEl = {
      nodeType: 1,
      matches: (s: string) => s === '[data-perio-entry="true"]',
      getAttribute: (k: string) => (k === 'data-site-index' ? '2' : null),
      closest: (s: string) => {
        if (s === '.perio-tooth-cell[data-fdi]') return mockCell;
        if (s === '.perio-arch-row[data-row-key]') return mockRow;
        return null;
      },
    } as unknown as Element;
    const entryBoard = { contains: (n: Node | null) => n === (entryEl as unknown as Node) } as unknown as Element;
    expect(resolveCursorTargetFromElement(entryEl, entryBoard)).toEqual({
      fdi: 26,
      rowKey: 'top-pd',
      row: 'pd',
      side: 'buccal',
      siteIndex: 2,
    });
  });
});

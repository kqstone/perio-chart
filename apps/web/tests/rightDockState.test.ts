import { describe, expect, it } from 'vitest';
import {
  INITIAL_RIGHT_DOCK_STATE,
  closeDslDockState,
  closePraDock,
  closeStatsDock,
  closeVoiceDock,
  hasInsightsDockOpen,
  isRightDockValid,
  openDslDockState,
  openPraDock,
  openStatsDock,
  openVoiceDock,
  prepareDocksForMergedView,
  toggleDslDockState,
  togglePraDock,
  toggleStatsDock,
  toggleVoiceDock,
  type RightDockState,
} from '../src/hooks/rightDockState';

describe('rightDockState (voice/DSL dock mode)', () => {
  const opts = { voiceAvailable: true, dslDockMode: true };

  it('starts in S0 with all docks closed and valid', () => {
    expect(INITIAL_RIGHT_DOCK_STATE).toEqual({
      voiceOpen: false,
      dslOpen: false,
      statsOpen: false,
      praOpen: false,
    });
    expect(isRightDockValid(INITIAL_RIGHT_DOCK_STATE, opts)).toBe(true);
    expect(hasInsightsDockOpen(INITIAL_RIGHT_DOCK_STATE)).toBe(false);
  });

  it('allows S3 (stats), S4 (PRA), and S5 (stats + PRA stacked)', () => {
    const s3 = toggleStatsDock(INITIAL_RIGHT_DOCK_STATE, opts);
    expect(s3).toEqual({ voiceOpen: false, dslOpen: false, statsOpen: true, praOpen: false });
    expect(isRightDockValid(s3, opts)).toBe(true);

    const s5 = togglePraDock(s3, opts);
    expect(s5).toEqual({ voiceOpen: false, dslOpen: false, statsOpen: true, praOpen: true });
    expect(isRightDockValid(s5, opts)).toBe(true);
    expect(hasInsightsDockOpen(s5)).toBe(true);

    const s4 = closeStatsDock(s5);
    expect(s4).toEqual({ voiceOpen: false, dslOpen: false, statsOpen: false, praOpen: true });
    expect(isRightDockValid(s4, opts)).toBe(true);

    const s0 = closePraDock(s4);
    expect(s0).toEqual(INITIAL_RIGHT_DOCK_STATE);
  });

  it('enforces mutex: opening stats or PRA closes voice and DSL', () => {
    const s1 = openVoiceDock(INITIAL_RIGHT_DOCK_STATE, opts);
    expect(s1.voiceOpen).toBe(true);

    const fromVoiceToStats = toggleStatsDock(s1, opts);
    expect(fromVoiceToStats).toEqual({
      voiceOpen: false,
      dslOpen: false,
      statsOpen: true,
      praOpen: false,
    });
    expect(isRightDockValid(fromVoiceToStats, opts)).toBe(true);

    const s2 = openDslDockState(INITIAL_RIGHT_DOCK_STATE, opts);
    expect(s2.dslOpen).toBe(true);

    const fromDslToPra = openPraDock(s2, opts);
    expect(fromDslToPra).toEqual({
      voiceOpen: false,
      dslOpen: false,
      statsOpen: false,
      praOpen: true,
    });
    expect(isRightDockValid(fromDslToPra, opts)).toBe(true);
  });

  it('enforces mutex: opening voice or DSL closes both stats and PRA', () => {
    const s5: RightDockState = {
      voiceOpen: false,
      dslOpen: false,
      statsOpen: true,
      praOpen: true,
    };

    const s1 = toggleVoiceDock(s5, opts);
    expect(s1).toEqual({ voiceOpen: true, dslOpen: false, statsOpen: false, praOpen: false });
    expect(isRightDockValid(s1, opts)).toBe(true);

    const s2 = toggleDslDockState(s5, opts);
    expect(s2).toEqual({ voiceOpen: false, dslOpen: true, statsOpen: false, praOpen: false });
    expect(isRightDockValid(s2, opts)).toBe(true);

    // Voice <-> DSL mutex
    const backToVoice = openVoiceDock(s2, opts);
    expect(backToVoice).toEqual({ voiceOpen: true, dslOpen: false, statsOpen: false, praOpen: false });
    const backToDsl = openDslDockState(backToVoice, opts);
    expect(backToDsl).toEqual({ voiceOpen: false, dslOpen: true, statsOpen: false, praOpen: false });
    expect(closeDslDockState(backToDsl)).toEqual(INITIAL_RIGHT_DOCK_STATE);
    expect(closeVoiceDock(backToVoice)).toEqual(INITIAL_RIGHT_DOCK_STATE);
  });

  it('respects voiceAvailable=false and keeps stats/PRA orthogonal to modal DSL when dslDockMode=false', () => {
    const mainOpts = { voiceAvailable: false, dslDockMode: false };
    expect(openVoiceDock(INITIAL_RIGHT_DOCK_STATE, mainOpts)).toEqual(INITIAL_RIGHT_DOCK_STATE);

    const withStats = toggleStatsDock(INITIAL_RIGHT_DOCK_STATE, mainOpts);
    const withModalDsl = openDslDockState(withStats, mainOpts);
    expect(withModalDsl).toEqual({
      voiceOpen: false,
      dslOpen: true,
      statsOpen: true,
      praOpen: false,
    });
    expect(isRightDockValid(withModalDsl, mainOpts)).toBe(true);

    const withBoth = togglePraDock(withModalDsl, mainOpts);
    expect(withBoth).toEqual({
      voiceOpen: false,
      dslOpen: true,
      statsOpen: true,
      praOpen: true,
    });
    expect(isRightDockValid(withBoth, mainOpts)).toBe(true);
  });

  it('closes input docks when entering merged view while preserving stats/PRA', () => {
    expect(
      prepareDocksForMergedView({ voiceOpen: true, dslOpen: false, statsOpen: false, praOpen: false }),
    ).toEqual(INITIAL_RIGHT_DOCK_STATE);

    expect(
      prepareDocksForMergedView({ voiceOpen: false, dslOpen: true, statsOpen: false, praOpen: false }),
    ).toEqual(INITIAL_RIGHT_DOCK_STATE);

    const s5: RightDockState = {
      voiceOpen: false,
      dslOpen: false,
      statsOpen: true,
      praOpen: true,
    };
    expect(prepareDocksForMergedView(s5)).toBe(s5);
  });
});

import { describe, expect, it } from 'vitest';
import {
  VOICE_FEATURE_ENABLED,
  parseVoiceEnabledFlag,
  resolveEffectiveVoiceAvailable,
} from '../src/voice/voiceFeatureFlag';
import {
  INITIAL_RIGHT_DOCK_STATE,
  openDslDockState,
  openVoiceDock,
  togglePraDock,
  toggleStatsDock,
} from '../src/hooks/rightDockState';

describe('voiceFeatureFlag master switch', () => {
  it('defaults OFF when VITE_VOICE_ENABLED is unset', () => {
    expect(VOICE_FEATURE_ENABLED).toBe(false);
    expect(parseVoiceEnabledFlag(undefined)).toBe(false);
    expect(parseVoiceEnabledFlag(null)).toBe(false);
    expect(parseVoiceEnabledFlag('')).toBe(false);
    expect(parseVoiceEnabledFlag('0')).toBe(false);
    expect(parseVoiceEnabledFlag('false')).toBe(false);
    expect(parseVoiceEnabledFlag('yes')).toBe(false);
  });

  it('enables only for explicit 1 or true', () => {
    expect(parseVoiceEnabledFlag('1')).toBe(true);
    expect(parseVoiceEnabledFlag('true')).toBe(true);
    expect(parseVoiceEnabledFlag(' TRUE ')).toBe(true);
    expect(parseVoiceEnabledFlag(true)).toBe(true);
    expect(parseVoiceEnabledFlag(false)).toBe(false);
  });

  it('gates Web voice behind build flag AND server/user availability', () => {
    expect(
      resolveEffectiveVoiceAvailable({
        buildEnabled: false,
        isDesktop: false,
        candidateAvailable: true,
      }),
    ).toBe(false);
    expect(
      resolveEffectiveVoiceAvailable({
        buildEnabled: true,
        isDesktop: false,
        candidateAvailable: false,
      }),
    ).toBe(false);
    expect(
      resolveEffectiveVoiceAvailable({
        buildEnabled: true,
        isDesktop: false,
        candidateAvailable: true,
      }),
    ).toBe(true);
  });

  it('gates Desktop voice behind BOTH build flag AND main-process runtime flag', () => {
    expect(
      resolveEffectiveVoiceAvailable({
        buildEnabled: false,
        desktopRuntimeEnabled: true,
        isDesktop: true,
        candidateAvailable: true,
      }),
    ).toBe(false);
    expect(
      resolveEffectiveVoiceAvailable({
        buildEnabled: true,
        desktopRuntimeEnabled: false,
        isDesktop: true,
        candidateAvailable: true,
      }),
    ).toBe(false);
    expect(
      resolveEffectiveVoiceAvailable({
        buildEnabled: true,
        desktopRuntimeEnabled: undefined,
        isDesktop: true,
        candidateAvailable: true,
      }),
    ).toBe(false);
    expect(
      resolveEffectiveVoiceAvailable({
        buildEnabled: true,
        desktopRuntimeEnabled: true,
        isDesktop: true,
        candidateAvailable: true,
      }),
    ).toBe(true);
  });

  it('keeps DSL, Stats, and PRA docks functional while blocking voice dock when disabled', () => {
    const opts = { voiceAvailable: false, dslDockMode: true };
    expect(openVoiceDock(INITIAL_RIGHT_DOCK_STATE, opts)).toEqual(INITIAL_RIGHT_DOCK_STATE);
    const dsl = openDslDockState(INITIAL_RIGHT_DOCK_STATE, opts);
    expect(dsl).toEqual({ voiceOpen: false, dslOpen: true, statsOpen: false, praOpen: false });
    const stats = toggleStatsDock(dsl, opts);
    expect(stats).toEqual({ voiceOpen: false, dslOpen: false, statsOpen: true, praOpen: false });
    const both = togglePraDock(stats, opts);
    expect(both).toEqual({ voiceOpen: false, dslOpen: false, statsOpen: true, praOpen: true });
  });
});

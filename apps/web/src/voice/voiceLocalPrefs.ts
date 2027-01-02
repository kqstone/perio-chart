import {
  DEFAULT_VOICE_TTS_CONFIG,
  type VoiceTtsConfig,
} from '@kqstone/perio-voice';

export const VOICE_TTS_CONFIG_KEY_PREFIX = 'perio_voice_tts_v1_';
export const VOICE_AUDIT_SAVE_TRANSCRIPT_PREFIX = 'perio_voice_audit_transcript_v1_';
export const VOICE_PRIVACY_ACK_PREFIX = 'perio_voice_privacy_ack_v1_';
export const VOICE_AUDIT_DB_PREFIX = 'perio_voice_audit_v1_';
export const VOICE_RAW_MIC_PREFIX = 'perio_voice_raw_mic_v1_';

function safeUserKey(userId?: string | null): string {
  const raw = String(userId || 'anon').trim();
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_') || 'anon';
}

export function voiceAuditDbNameForUser(userId?: string | null): string {
  return `${VOICE_AUDIT_DB_PREFIX}${safeUserKey(userId)}`;
}

export function loadVoiceTtsConfig(userId?: string | null): VoiceTtsConfig {
  try {
    const raw = localStorage.getItem(`${VOICE_TTS_CONFIG_KEY_PREFIX}${safeUserKey(userId)}`);
    if (!raw) return { ...DEFAULT_VOICE_TTS_CONFIG };
    const parsed = JSON.parse(raw) as Partial<VoiceTtsConfig>;
    return {
      ...DEFAULT_VOICE_TTS_CONFIG,
      ...parsed,
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_VOICE_TTS_CONFIG.enabled,
      rate:
        typeof parsed.rate === 'number' && Number.isFinite(parsed.rate)
          ? Math.max(0.5, Math.min(2.0, parsed.rate))
          : DEFAULT_VOICE_TTS_CONFIG.rate,
      volume:
        typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
          ? Math.max(0, Math.min(1, parsed.volume))
          : DEFAULT_VOICE_TTS_CONFIG.volume,
      tailGuardMs:
        typeof parsed.tailGuardMs === 'number' && Number.isFinite(parsed.tailGuardMs)
          ? Math.max(0, Math.min(1500, Math.round(parsed.tailGuardMs)))
          : DEFAULT_VOICE_TTS_CONFIG.tailGuardMs,
    };
  } catch {
    return { ...DEFAULT_VOICE_TTS_CONFIG };
  }
}

export function saveVoiceTtsConfig(cfg: VoiceTtsConfig, userId?: string | null): void {
  try {
    localStorage.setItem(
      `${VOICE_TTS_CONFIG_KEY_PREFIX}${safeUserKey(userId)}`,
      JSON.stringify(cfg),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function loadAuditSaveTranscript(userId?: string | null): boolean {
  try {
    const raw = localStorage.getItem(
      `${VOICE_AUDIT_SAVE_TRANSCRIPT_PREFIX}${safeUserKey(userId)}`,
    );
    if (raw === null) return true;
    return raw === '1' || raw === 'true';
  } catch {
    return true;
  }
}

export function saveAuditSaveTranscript(save: boolean, userId?: string | null): void {
  try {
    localStorage.setItem(
      `${VOICE_AUDIT_SAVE_TRANSCRIPT_PREFIX}${safeUserKey(userId)}`,
      save ? '1' : '0',
    );
  } catch {
    // Ignore
  }
}

export function hasVoicePrivacyAck(userId?: string | null): boolean {
  try {
    return localStorage.getItem(`${VOICE_PRIVACY_ACK_PREFIX}${safeUserKey(userId)}`) === '1';
  } catch {
    return false;
  }
}

export function markVoicePrivacyAck(userId?: string | null): void {
  try {
    localStorage.setItem(`${VOICE_PRIVACY_ACK_PREFIX}${safeUserKey(userId)}`, '1');
  } catch {
    // Ignore
  }
}

/**
 * When true, disable browser AEC/NS/AGC constraints on getUserMedia so Windows
 * audio drivers whose WASAPI processing suppresses mic input can pass raw PCM.
 */
export function loadVoiceRawMicMode(userId?: string | null): boolean {
  try {
    const raw = localStorage.getItem(`${VOICE_RAW_MIC_PREFIX}${safeUserKey(userId)}`);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function saveVoiceRawMicMode(rawMic: boolean, userId?: string | null): void {
  try {
    localStorage.setItem(`${VOICE_RAW_MIC_PREFIX}${safeUserKey(userId)}`, rawMic ? '1' : '0');
  } catch {
    // Ignore
  }
}

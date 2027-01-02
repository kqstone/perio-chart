/**
 * Master switch controlling visibility and runtime activation of all voice
 * features in the Web and Desktop renderers.
 *
 * Default: OFF (`false`). When OFF:
 * - No voice toolbar icon, no Alt+V shortcut, no wake-word listener
 * - No voice dock panel, audit drawer, or privacy modal
 * - No Voice tab in Settings page
 * - No /api/v1/voice/status network probe or desktop voice IPC calls
 * - DSL / Entry Habits / Entry Items / Stats / PRA remain unaffected
 *
 * How to enable:
 * - Web build: set `VITE_VOICE_ENABLED=true` (or `1`) when building/starting
 *   `apps/web`. The API relay backend must also set `VOICE_ASR_RELAY_ENABLED=true`
 *   with `DASHSCOPE_API_KEY`, and grant per-user whitelist access in `/admin/`.
 * - Desktop app: BOTH build the bundled web UI with `VITE_VOICE_ENABLED=true`
 *   (or `1`) AND start Electron with `PERIO_VOICE_ENABLED=true` (or `1`).
 */
export function parseVoiceEnabledFlag(raw: string | boolean | undefined | null): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw !== 'string') return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

export const VOICE_FEATURE_ENABLED: boolean = parseVoiceEnabledFlag(
  import.meta.env.VITE_VOICE_ENABLED,
);

export function resolveEffectiveVoiceAvailable(options: {
  buildEnabled?: boolean;
  desktopRuntimeEnabled?: boolean;
  isDesktop: boolean;
  candidateAvailable: boolean;
}): boolean {
  const buildEnabled = options.buildEnabled ?? VOICE_FEATURE_ENABLED;
  if (!buildEnabled) return false;
  if (options.isDesktop && options.desktopRuntimeEnabled !== true) return false;
  return Boolean(options.candidateAvailable);
}

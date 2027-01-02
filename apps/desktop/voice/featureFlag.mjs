/**
 * Runtime master switch for desktop main-process voice features.
 *
 * Default: OFF (`false`). When OFF:
 * - Main process does NOT initialize voiceSecrets, offlineModelManager,
 *   offlineSenseVoiceEngine, or voiceAsrManager.
 * - No `perio:voice*` IPC invoke handlers or `perio:voiceAsrPcm` listener are
 *   registered, and offline models are never downloaded.
 * - `autoplay-policy=no-user-gesture-required` Chromium switch is omitted.
 * - `perio:configGet` reports `voiceEnabled: false`.
 *
 * How to enable desktop voice at runtime:
 * - Set `PERIO_VOICE_ENABLED=true` (or `1`) in the environment before starting
 *   Electron, AND build the bundled web renderer with `VITE_VOICE_ENABLED=true`
 *   (or `1`).
 */
export function isDesktopVoiceEnabled(env = process.env) {
  const raw = env?.PERIO_VOICE_ENABLED;
  if (typeof raw !== 'string') return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

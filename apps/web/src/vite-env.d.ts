/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Build-time master switch for Web/Desktop voice UI & runtime.
   * Default OFF. Set to "true" or "1" to enable (desktop also requires
   * runtime env PERIO_VOICE_ENABLED=true|1; web relay also requires backend
   * VOICE_ASR_RELAY_ENABLED=true + DASHSCOPE_API_KEY + admin whitelist).
   */
  readonly VITE_VOICE_ENABLED?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}


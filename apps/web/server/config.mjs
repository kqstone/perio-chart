// Runtime mode resolution for the web/desktop backend.
//
// Desktop (Electron) runs with no env overrides: sqlite + AUTH_MODE=none,
// single local user, zero login UI. The Docker image sets
// PERIO_DB_DRIVER=postgres + DATABASE_URL, which defaults AUTH_MODE=local
// (multi-user register/login). postgres + none is refused so a deployed
// instance can never silently serve patient data without auth.

function parseBool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

export function resolveConfig(env = process.env) {
  const driverRaw = String(env.PERIO_DB_DRIVER || '').trim().toLowerCase();
  const driver = driverRaw || (env.DATABASE_URL ? 'postgres' : 'sqlite');
  if (driver !== 'sqlite' && driver !== 'postgres') {
    throw new Error(`PERIO_DB_DRIVER 不合法: ${driver}（应为 sqlite 或 postgres）`);
  }

  const authRaw = String(env.PERIO_AUTH_MODE || '').trim().toLowerCase();
  const authMode = authRaw || (driver === 'postgres' ? 'local' : 'none');
  if (authMode !== 'none' && authMode !== 'local') {
    throw new Error(`PERIO_AUTH_MODE 不合法: ${authMode}（应为 none 或 local）`);
  }
  if (driver === 'postgres' && authMode === 'none') {
    throw new Error(
      '拒绝启动：PERIO_DB_DRIVER=postgres 时不允许 PERIO_AUTH_MODE=none（多用户部署必须启用登录鉴权）'
    );
  }
  if (driver === 'postgres' && !env.DATABASE_URL) {
    throw new Error('PERIO_DB_DRIVER=postgres 时必须设置 DATABASE_URL');
  }

  return {
    driver,
    authMode,
    databaseUrl: env.DATABASE_URL || '',
    dataDir: env.PERIO_DATA_DIR || '',
    // First-boot defaults only; afterwards the settings table wins and the
    // admin UI can flip them at runtime.
    requireApprovalDefault: parseBool(env.PERIO_REQUIRE_APPROVAL, false),
    allowRegisterDefault: parseBool(env.PERIO_ALLOW_REGISTER, true),
    adminUsername: env.ADMIN_USERNAME || '',
    adminEmail: env.ADMIN_EMAIL || '',
    adminPassword: env.ADMIN_PASSWORD || '',
    corsOrigins: String(env.PERIO_CORS_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

export const config = resolveConfig();

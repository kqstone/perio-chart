#!/usr/bin/env node
// Create / promote / reset the admin account inside the container:
//   docker exec <container> node server/cli/bootstrap-admin.mjs \
//     --username admin --email admin@example.com --password '********'
// Values may also come from ADMIN_USERNAME / ADMIN_EMAIL / ADMIN_PASSWORD.
import { initDb, closeDb } from '../db/index.mjs';
import { bootstrapAdminCli } from '../auth/service.mjs';

function arg(name, envName) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return process.env[envName] || '';
}

const username = arg('username', 'ADMIN_USERNAME');
const email = arg('email', 'ADMIN_EMAIL');
const password = arg('password', 'ADMIN_PASSWORD');

if (!username || !email || !password) {
  console.error('用法: bootstrap-admin.mjs --username <name> --email <mail> --password <pwd>');
  process.exit(2);
}

try {
  await initDb();
  const { user, created } = await bootstrapAdminCli({ username, email, password });
  console.log(`${created ? '已创建' : '已更新'}管理员账号: ${user.username} <${user.email}>`);
} catch (err) {
  console.error(`失败: ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}

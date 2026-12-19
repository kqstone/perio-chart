// Account logic borrowed from dental's model (approval_status, is_admin,
// is_active) with a minimal Node implementation. New registrations are
// approved by default; an admin can flip require_approval at runtime.
import { config } from '../config.mjs';
import {
  countActiveAdmins,
  countUsers,
  createUser,
  deleteUserSessions,
  findUserByEmail,
  findUserById,
  findUserByUsername,
  getSettings,
  patchUser,
  publicUser,
  setApproval,
  setPasswordHash,
  touchLastLogin,
} from '../db/index.mjs';
import { hashPassword, validatePassword, verifyPassword } from './password.mjs';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,50}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}
function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

export function assertLoginAllowed(user) {
  if (!(user.is_active === true || user.is_active === 1)) {
    throw new HttpError(403, '账号已被禁用，请联系管理员');
  }
  if (user.approval_status === 'pending') {
    throw new HttpError(403, '账号待管理员审批，通过后即可登录');
  }
  if (user.approval_status === 'rejected') {
    throw new HttpError(403, '注册申请已被拒绝，请联系管理员');
  }
}

export async function registerUser({ username, email, password }) {
  const settings = await getSettings();
  if (!settings.allowRegister) throw new HttpError(403, '当前未开放注册，请联系管理员');
  const name = normalizeUsername(username);
  const mail = normalizeEmail(email);
  if (!USERNAME_RE.test(name)) throw new HttpError(400, '用户名须为 3–50 位字母、数字或 _.-');
  if (!EMAIL_RE.test(mail)) throw new HttpError(400, '邮箱格式不正确');
  try {
    validatePassword(password);
  } catch (err) {
    throw new HttpError(400, err.message);
  }
  if (await findUserByUsername(name)) throw new HttpError(400, '用户名已存在');
  if (await findUserByEmail(mail)) throw new HttpError(400, '邮箱已被注册');

  const approvalStatus = settings.requireApproval ? 'pending' : 'approved';
  const user = await createUser({
    username: name,
    email: mail,
    passwordHash: await hashPassword(password),
    isAdmin: false,
    approvalStatus,
  });
  return { user: publicUser(user), pending: approvalStatus === 'pending' };
}

export async function loginUser({ username, password }) {
  const name = normalizeUsername(username);
  const user =
    (await findUserByUsername(name)) || (await findUserByEmail(normalizeEmail(username)));
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    throw new HttpError(401, '用户名或密码不正确');
  }
  assertLoginAllowed(user);
  await touchLastLogin(user.id);
  return publicUser(user);
}

export async function changePassword(userId, { currentPassword, newPassword }, currentTokenHash) {
  const user = await findUserById(userId);
  if (!user || !(await verifyPassword(currentPassword, user.password_hash))) {
    throw new HttpError(400, '当前密码不正确');
  }
  try {
    validatePassword(newPassword);
  } catch (err) {
    throw new HttpError(400, err.message);
  }
  await setPasswordHash(userId, await hashPassword(newPassword));
  await deleteUserSessions(userId, currentTokenHash);
}

export async function adminApprove(adminId, userId, status) {
  const target = await findUserById(userId);
  if (!target) throw new HttpError(404, '用户不存在');
  const updated = await setApproval(userId, status, adminId);
  if (status !== 'approved') await deleteUserSessions(userId);
  return publicUser(updated);
}

export async function adminPatchUser(adminId, userId, { isActive, isAdmin }) {
  const target = await findUserById(userId);
  if (!target) throw new HttpError(404, '用户不存在');
  if (Number(userId) === Number(adminId) && isActive === false) {
    throw new HttpError(400, '不能禁用自己的账号');
  }
  const targetIsAdmin = target.is_admin === true || target.is_admin === 1;
  const removingAdmin = targetIsAdmin && (isAdmin === false || isActive === false);
  if (removingAdmin && (await countActiveAdmins()) <= 1) {
    throw new HttpError(400, '不能移除最后一个管理员');
  }
  const updated = await patchUser(userId, { isActive, isAdmin });
  if (isActive === false) await deleteUserSessions(userId);
  return publicUser(updated);
}

export async function adminResetPassword(userId, newPassword) {
  const target = await findUserById(userId);
  if (!target) throw new HttpError(404, '用户不存在');
  try {
    validatePassword(newPassword);
  } catch (err) {
    throw new HttpError(400, err.message);
  }
  await setPasswordHash(userId, await hashPassword(newPassword));
  await deleteUserSessions(userId);
  return publicUser(await findUserById(userId));
}

// First admin from env, only while the users table is empty. Never
// auto-promote the first self-registered user (public抢注 risk).
export async function bootstrapAdminFromEnv() {
  if (config.authMode !== 'local') return null;
  const { adminUsername, adminEmail, adminPassword } = config;
  if (!adminUsername || !adminEmail || !adminPassword) return null;
  if ((await countUsers()) > 0) return null;
  validatePassword(adminPassword);
  const user = await createUser({
    username: normalizeUsername(adminUsername),
    email: normalizeEmail(adminEmail),
    passwordHash: await hashPassword(adminPassword),
    isAdmin: true,
    approvalStatus: 'approved',
  });
  console.log(`[perio-server] 已创建首个管理员账号: ${user.username}`);
  return publicUser(user);
}

// CLI helper: create / promote / reset password for an admin account.
export async function bootstrapAdminCli({ username, email, password }) {
  const name = normalizeUsername(username);
  const mail = normalizeEmail(email);
  if (!USERNAME_RE.test(name)) throw new Error('用户名须为 3–50 位字母、数字或 _.-');
  if (!EMAIL_RE.test(mail)) throw new Error('邮箱格式不正确');
  validatePassword(password);
  const existing = (await findUserByUsername(name)) || (await findUserByEmail(mail));
  if (existing) {
    await setPasswordHash(existing.id, await hashPassword(password));
    await patchUser(existing.id, { isActive: true, isAdmin: true });
    await setApproval(existing.id, 'approved', existing.id);
    await deleteUserSessions(existing.id);
    return { user: publicUser(await findUserById(existing.id)), created: false };
  }
  const user = await createUser({
    username: name,
    email: mail,
    passwordHash: await hashPassword(password),
    isAdmin: true,
    approvalStatus: 'approved',
  });
  return { user: publicUser(user), created: true };
}

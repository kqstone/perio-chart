// Server-side sessions: the cookie carries a random token, the database
// only stores its SHA-256, so a leaked database cannot replay sessions
// and disabling an account revokes access immediately.
import { createHash, randomBytes } from 'node:crypto';
import { createSession, deleteSession, findSessionUser } from '../db/index.mjs';

export const SESSION_COOKIE = 'pc_session';
const SESSION_DAYS = 30;

export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

function formatTs(date) {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

export async function issueSession(userId, userAgent) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400 * 1000);
  await createSession({
    tokenHash: hashToken(token),
    userId,
    expiresAt: formatTs(expiresAt),
    userAgent,
  });
  return { token, maxAgeSeconds: SESSION_DAYS * 86400 };
}

export function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

export async function resolveSessionUser(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const user = await findSessionUser(hashToken(token));
  if (!user) return null;
  return { user, tokenHash: hashToken(token) };
}

export async function revokeSession(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) await deleteSession(hashToken(token));
}

function isHttps(req) {
  const proto = req.headers['x-forwarded-proto'];
  if (proto) return String(proto).split(',')[0].trim() === 'https';
  return Boolean(req.socket?.encrypted);
}

export function sessionCookieHeader(req, token, maxAgeSeconds) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookieHeader(req) {
  const parts = [`${SESSION_COOKIE}=`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=0'];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

// In-memory sliding-window limiter for login/register (per IP + username).
// Single-container deployment, so no shared store needed.
const WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 20;
const buckets = new Map();

export function rateLimitExceeded(key) {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((t) => now - t < WINDOW_MS);
  buckets.set(key, hits);
  return hits.length >= MAX_ATTEMPTS;
}

export function recordAttempt(key) {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((t) => now - t < WINDOW_MS);
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 10000) {
    for (const [k, v] of buckets) {
      if (v.every((t) => now - t >= WINDOW_MS)) buckets.delete(k);
    }
  }
}

export function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

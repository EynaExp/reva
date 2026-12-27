import crypto from 'node:crypto';
import { audit } from './audit.js';

export const CSRF_COOKIE = 'reva_csrf';
export const CSRF_HEADER = 'x-csrf-token';

export function csrfEnabled() {
  return process.env.REVA_DISABLE_CSRF !== '1';
}

export function newCsrfToken() {
  return crypto.randomBytes(24).toString('hex');
}

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return '';
}

export function csrfTokenForRequest(req) {
  const existing = readCookie(req.headers.cookie, CSRF_COOKIE);
  return /^[a-f0-9]{48}$/.test(existing) ? existing : newCsrfToken();
}

export function csrfMiddleware(req, res, next) {
  if (req.authType === 'bearer' || !csrfEnabled() || !['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) {
    return next();
  }
  const expected = readCookie(req.headers.cookie, CSRF_COOKIE);
  const provided = req.headers[CSRF_HEADER] || '';
  if (!expected || expected !== provided) {
    audit(req.user?.username, 'csrf_denied', req.path, 403);
    return res.status(403).json({ error: 'CSRF token missing or invalid', code: 'CSRF_INVALID' });
  }
  next();
}

export function originMiddleware(req, res, next) {
  if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) return next();
  // Bearer credentials are not automatically attached by a browser.
  if (typeof req.headers.authorization === 'string' && /^Bearer /i.test(req.headers.authorization)) return next();
  let invalid = req.headers['sec-fetch-site'] === 'cross-site';
  if (req.headers.origin) {
    try {
      const expected = `${req.protocol}://${req.get('host')}`;
      invalid ||= new URL(req.headers.origin).origin !== expected;
    } catch { invalid = true; }
  }
  if (invalid) {
    audit(req.user?.username, 'origin_denied', req.path, 403);
    return res.status(403).json({ error: 'Cross-origin writes are not allowed', code: 'ORIGIN_INVALID' });
  }
  next();
}

const buckets = new Map();
let lastCleanupAt = 0;
const LIMITS = [
  { pattern: /\/jobs\//, max: 600, windowMs: 60_000 },
  { pattern: /\/(?:ask(?:\/async)?|inspect\/assist)\/?$/i, max: 30, windowMs: 60_000 },
  { pattern: /\/sessions$/, max: 20, windowMs: 60_000 },
  { pattern: /\/auth\/(login|client\/login|captcha)$/, max: 30, windowMs: 60_000 },
  { pattern: /.*/, max: 300, windowMs: 60_000 },
];

export function rateLimitMiddleware(req, res, next) {
  if (process.env.REVA_DISABLE_RATE_LIMIT === '1') return next();

  const now = Date.now();
  if (now - lastCleanupAt > 60_000) {
    cleanupRateLimits();
    lastCleanupAt = now;
  }
  const ruleIndex = LIMITS.findIndex((item) => item.pattern.test(req.path));
  const rule = LIMITS[ruleIndex >= 0 ? ruleIndex : LIMITS.length - 1];
  const key = `${req.ip || req.socket.remoteAddress || 'unknown'}:${ruleIndex}`;
  let bucket = buckets.get(key);
  if (!bucket || now - bucket.since > 60_000) {
    bucket = { since: now, count: 0 };
    buckets.set(key, bucket);
  }
  bucket.count += 1;

  const limit = rule;
  if (bucket.count > limit.max) {
    if (bucket.count === limit.max + 1) audit(req.user?.username, 'rate_limited', req.path, 429);
    res.setHeader('Retry-After', String(Math.ceil((limit.windowMs - (now - bucket.since)) / 1000)));
    return res.status(429).json({ error: 'Too many requests. Slow down.' });
  }
  next();
}

export function cleanupRateLimits() {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (now - bucket.since > 60_000) buckets.delete(key);
  }
}

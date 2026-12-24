import path from 'node:path';

const MAX_SEGMENTS = 10;
const MAX_SEGMENT = 120;

/** Sanitize a single filename (no directories). */
export function sanitizeFilename(name) {
  const base = path.basename(String(name || 'sample.bin').replace(/\\/g, '/'));
  const safe = base.replace(/[^a-zA-Z0-9._@+-]/g, '_');
  return safe && safe !== '.' && safe !== '..' ? safe : 'sample.bin';
}

/**
 * Sanitize an upload path while keeping safe package subdirectories.
 * Paths are always relative to /workspace/input; `..` and absolute roots are dropped.
 */
export function sanitizeRelativePath(input, fallback = 'sample.bin') {
  const raw = String(input || fallback).replace(/\\/g, '/');
  const parts = raw
    .split('/')
    .filter((part) => part && part !== '.' && part !== '..')
    .map((part) => part.replace(/[^a-zA-Z0-9._@+-]/g, '_').slice(0, MAX_SEGMENT))
    .filter((part) => part && part !== '.' && part !== '..')
    .slice(-MAX_SEGMENTS);
  const joined = parts.join('/');
  return joined || sanitizeFilename(fallback);
}

/** Make a relative path unique against already-used paths. */
export function uniqueRelativePath(candidate, taken) {
  let rel = sanitizeRelativePath(candidate);
  if (!taken.has(rel)) {
    taken.add(rel);
    return rel;
  }

  const dir = path.posix.dirname(rel);
  const ext = path.posix.extname(rel);
  const stem = path.posix.basename(rel, ext);
  const prefix = dir === '.' ? '' : `${dir}/`;

  for (let i = 2; i < 10000; i++) {
    const next = `${prefix}${stem}-${i}${ext}`;
    if (!taken.has(next)) {
      taken.add(next);
      return next;
    }
  }
  const fallback = `${prefix}${stem}-${Date.now()}${ext}`;
  taken.add(fallback);
  return fallback;
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

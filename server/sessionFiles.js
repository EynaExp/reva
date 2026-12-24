import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeRelativePath } from './fileUtils.js';

const DATA_DIR = process.env.REVA_DATA_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const RECOVERY_ROOT = path.join(DATA_DIR, 'session-files');
const SAFE_ID = /^[a-zA-Z0-9_-]{1,100}$/;

function sessionDirectory(sessionId) {
  if (!SAFE_ID.test(String(sessionId || ''))) throw new Error('Invalid session ID for file recovery.');
  return path.join(RECOVERY_ROOT, sessionId);
}

function recoveryPath(directory, relPath) {
  const safe = sanitizeRelativePath(relPath);
  const target = path.resolve(directory, safe);
  if (target !== directory && !target.startsWith(directory + path.sep)) throw new Error('Invalid recovery file path.');
  return { safe, target };
}

/** Keep a private copy of every uploaded file on the persistent app data volume. */
export async function preserveSessionFiles(sessionId, entries) {
  const directory = sessionDirectory(sessionId);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.chmod(directory, 0o700);
  const manifest = [];
  try {
    for (const entry of entries || []) {
      const { safe, target } = recoveryPath(directory, entry.relPath || entry.name || 'sample.bin');
      const temp = `${target}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      try {
        await fs.copyFile(entry.hostFilePath, temp);
        // The directory is 0700; 0644 lets `docker cp` preserve a readable mode in the sandbox.
        await fs.chmod(temp, 0o644);
        await fs.rename(temp, target);
      } catch (err) {
        await fs.rm(temp, { force: true }).catch(() => {});
        throw err;
      }
      const stat = await fs.stat(target);
      manifest.push({ relPath: safe, size: stat.size });
    }
  } catch (err) {
    await Promise.all(manifest.map(item => removeSessionFile(sessionId, item.relPath)));
    throw new Error(`Could not save a recovery copy of the uploaded files: ${err.message}`);
  }
  return manifest;
}

/** Resolve the durable file copies for a session without accepting host paths from records. */
export async function loadPreservedSessionFiles(sessionId, manifest) {
  if (!Array.isArray(manifest) || !manifest.length) return [];
  const directory = sessionDirectory(sessionId);
  const files = [];
  for (const item of manifest) {
    const { safe, target } = recoveryPath(directory, item?.relPath);
    const stat = await fs.stat(target).catch(() => null);
    if (!stat?.isFile() || (Number.isFinite(item.size) && stat.size !== item.size)) {
      throw new Error(`Recovery copy for "${safe}" is missing or damaged. Re-upload the original file to restore this session.`);
    }
    await fs.chmod(target, 0o644).catch(() => {});
    files.push({ hostFilePath: target, relPath: safe });
  }
  return files;
}

/** Read one Inspector page from a session manifest entry, never a client path. */
export async function readPreservedBytes(sessionId, entry, offset) {
  const { target } = recoveryPath(sessionDirectory(sessionId), entry.relPath);
  const file = await fs.open(target, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== entry.size) throw new Error('Original file unavailable.');
    const { buffer, bytesRead } = await file.read(Buffer.alloc(1024), 0, 1024, offset);
    return buffer.toString('hex', 0, bytesRead);
  } finally {
    await file.close();
  }
}

export async function removeSessionFile(sessionId, relPath) {
  const directory = sessionDirectory(sessionId);
  const { target } = recoveryPath(directory, relPath);
  await fs.rm(target, { force: true });
  let parent = path.dirname(target);
  while (parent !== directory && parent.startsWith(directory + path.sep)) {
    try { await fs.rmdir(parent); } catch { break; }
    parent = path.dirname(parent);
  }
}

export async function removePreservedSessionFiles(sessionId) {
  await fs.rm(sessionDirectory(sessionId), { recursive: true, force: true });
}

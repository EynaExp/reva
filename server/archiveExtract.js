import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
export const ARCHIVE_EXTENSIONS = new Set(['.zip', '.rar']);
export const MAX_ARCHIVE_FILES = Number(process.env.REVA_MAX_UPLOAD_FILES) || 1000;
export const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024;

function archiveName(value) {
  return String(value || '').trim().toLowerCase();
}

export function isSupportedArchive(value) {
  return ARCHIVE_EXTENSIONS.has(path.extname(archiveName(value)));
}

function parseListing(output) {
  const records = [];
  let record = {};
  for (const line of String(output || '').split(/\r?\n/)) {
    if (line.startsWith('Path = ')) {
      if (record.path && record.folder !== undefined) records.push(record);
      record = { path: line.slice(7) };
      continue;
    }
    const match = line.match(/^(Folder|Size|Encrypted|Attributes) = (.*)$/);
    if (match) record[match[1].toLowerCase()] = match[2].trim();
  }
  if (record.path && record.folder !== undefined) records.push(record);
  return records.filter((record) => record.folder !== '+');
}

function archiveMemberPath(value, archive) {
  const member = String(value || '');
  if (!member || member.includes('\\') || member.includes('\0') || member.startsWith('/') || /^[A-Za-z]:/.test(member)) {
    throw archiveError(archive, 'absolute or ambiguous paths are not allowed');
  }
  const parts = member.split('/').filter((part) => part && part !== '.');
  if (!parts.length || parts.includes('..')) throw archiveError(archive, 'path traversal is not allowed');
  return parts.join('/');
}

function archiveError(name, detail = '') {
  const suffix = detail ? ` (${detail.replace(/\s+/g, ' ').trim().slice(0, 180)})` : '';
  return new Error(`Could not extract "${name}". Use a valid, password-free ZIP or RAR archive${suffix}.`);
}

async function inspectArchive(entry) {
  const name = path.basename(String(entry.requestedPath || entry.name || 'archive'));
  let stdout;
  try {
    ({ stdout } = await execFileAsync('7z', ['l', '-slt', '-y', entry.hostFilePath], {
      timeout: 45_000,
      maxBuffer: 16 * 1024 * 1024,
    }));
  } catch (error) {
    throw archiveError(name, error.stderr || error.message);
  }

  const records = parseListing(stdout);
  if (!records.length) throw archiveError(name, 'the archive has no files');
  if (records.some((record) => record.encrypted === '+' || record.encrypted?.toLowerCase() === 'yes')) {
    throw archiveError(name, 'encrypted archives are not supported');
  }
  const members = new Set();
  for (const record of records) {
    record.relativePath = archiveMemberPath(record.path, name);
    if (/^[lbcps]/i.test(record.attributes || '')) {
      throw archiveError(name, 'symbolic links and special files are not allowed');
    }
    if (members.has(record.relativePath)) throw archiveError(name, 'duplicate file paths are not allowed');
    members.add(record.relativePath);
  }
  const bytes = records.reduce((sum, record) => sum + Math.max(0, Number(record.size) || 0), 0);
  if (records.length > MAX_ARCHIVE_FILES) {
    throw new Error(`Archive "${name}" contains ${records.length} files; the maximum is ${MAX_ARCHIVE_FILES}.`);
  }
  if (bytes > MAX_ARCHIVE_BYTES) {
    throw new Error(`Archive "${name}" expands to more than the 2 GB session limit.`);
  }
  return { name, records, bytes };
}

async function walkFiles(root, current = root, output = []) {
  const entries = await fs.readdir(current, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(current, entry.name);
    if (entry.isSymbolicLink()) throw archiveError(path.basename(root), 'symbolic links are not allowed');
    if (entry.isDirectory()) await walkFiles(root, full, output);
    else if (entry.isFile()) output.push(full);
    else throw archiveError(path.basename(root), 'special files are not allowed');
  }
  return output;
}

async function removeRoots(roots) {
  await Promise.all(roots.map((root) => fs.rm(root, { recursive: true, force: true }).catch(() => {})));
}

/**
 * Expand uploaded ZIP/RAR files into ordinary upload entries. Extraction is
 * bounded before it starts, rejects encrypted archives, and rejects links or
 * special files after extraction. The returned cleanup removes temporary files.
 */
export async function expandArchiveEntries(rawEntries, { existingFiles = 0, existingBytes = 0 } = {}) {
  const expanded = [];
  const roots = [];
  let totalFiles = existingFiles;
  let totalBytes = existingBytes;
  try {
    const uploads = rawEntries || [];
    const archives = uploads.filter((entry) => isSupportedArchive(entry.requestedPath));
    if (archives.length && uploads.length !== 1) {
      throw new Error('Upload multiple regular files, or upload one ZIP/RAR archive by itself.');
    }
    for (const entry of uploads) {
      if (!isSupportedArchive(entry.requestedPath)) {
        expanded.push(entry);
        totalFiles += 1;
        totalBytes += Number(entry.size) || 0;
        continue;
      }

      const info = await inspectArchive(entry);
      if (totalFiles + info.records.length > MAX_ARCHIVE_FILES) {
        throw new Error(`The extracted package would contain more than ${MAX_ARCHIVE_FILES} files.`);
      }
      if (totalBytes + info.bytes > MAX_ARCHIVE_BYTES) {
        throw new Error('The extracted package would exceed the 2 GB session limit.');
      }

      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reva-extract-'));
      roots.push(root);
      try {
        await execFileAsync('7z', ['x', '-y', `-o${root}`, entry.hostFilePath], {
          timeout: 120_000,
          maxBuffer: 4 * 1024 * 1024,
        });
      } catch (error) {
        throw archiveError(info.name, error.stderr || error.message);
      }

      const files = await walkFiles(root);
      if (!files.length) throw archiveError(info.name, 'the archive has no regular files');
      const prefix = path.basename(info.name, path.extname(info.name)).replace(/[^A-Za-z0-9._-]+/g, '_') || 'archive';
      let archiveBytes = 0;
      for (const full of files) {
        const relative = path.relative(root, full);
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
          throw archiveError(info.name, 'an entry escaped the extraction directory');
        }
        const stat = await fs.stat(full);
        archiveBytes += stat.size;
        expanded.push({
          hostFilePath: full,
          size: stat.size,
          requestedPath: path.posix.join(prefix, relative.split(path.sep).join('/')),
        });
      }
      totalFiles += files.length;
      totalBytes += archiveBytes;
      if (totalFiles > MAX_ARCHIVE_FILES || totalBytes > MAX_ARCHIVE_BYTES) {
        throw new Error('The extracted package exceeds the session limits.');
      }
    }
    return {
      entries: expanded,
      async cleanup() { await removeRoots(roots); },
    };
  } catch (error) {
    await removeRoots(roots);
    throw error;
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { expandArchiveEntries, isSupportedArchive, MAX_ARCHIVE_FILES } from '../server/archiveExtract.js';

const has7z = spawnSync('7z', ['--help'], { stdio: 'ignore' }).status === 0;
const hasPython = spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0;

async function withTempDir(run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reva-archive-test-'));
  try { return await run(dir); }
  finally { await fs.rm(dir, { recursive: true, force: true }); }
}

function makeZip(dir, name, kind = 'valid', count = 0) {
  const archive = path.join(dir, name);
  const script = [
    'import sys, zipfile, stat',
    'archive, kind, count = sys.argv[1], sys.argv[2], int(sys.argv[3])',
    'with zipfile.ZipFile(archive, "w") as z:',
    '    if kind == "valid": z.writestr("nested/hello.txt", "hello archive")',
    '    elif kind == "traversal": z.writestr("../outside.txt", "bad")',
    '    elif kind == "symlink":',
    '        i = zipfile.ZipInfo("link"); i.create_system = 3; i.external_attr = (stat.S_IFLNK | 0o777) << 16; z.writestr(i, "/tmp/reva-outside")',
    '    elif kind == "many":',
    '        for n in range(count): z.writestr(f"f{n:04}.txt", "x")',
  ].join('\n');
  const result = spawnSync('python3', ['-c', script, archive, kind, String(count)], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || 'Could not create test archive');
  return archive;
}

test('archive extension detection accepts ZIP and RAR case-insensitively', () => {
  assert.equal(isSupportedArchive('sample.zip'), true);
  assert.equal(isSupportedArchive('package.RAR'), true);
  assert.equal(isSupportedArchive('archive.zip/source.bin'), false);
  assert.equal(isSupportedArchive('source.tar.gz'), false);
});

test('a valid ZIP expands into session paths and cleanup removes temporary files', { skip: !has7z || !hasPython }, async () => {
  await withTempDir(async (dir) => {
    const archive = makeZip(dir, 'bundle.zip');
    const result = await expandArchiveEntries([{ hostFilePath: archive, requestedPath: 'bundle.zip', size: (await fs.stat(archive)).size }]);
    try {
      assert.equal(result.entries.length, 1);
      assert.equal(result.entries[0].requestedPath, 'bundle/nested/hello.txt');
      assert.equal(await fs.readFile(result.entries[0].hostFilePath, 'utf8'), 'hello archive');
      assert.equal(await fs.stat(result.entries[0].hostFilePath).then(() => true), true);
    } finally {
      const extractedPath = result.entries[0].hostFilePath;
      await result.cleanup();
      await assert.rejects(fs.stat(extractedPath), { code: 'ENOENT' });
    }
  });
});

test('a single archive cannot be mixed with other files or other archives', { skip: !has7z || !hasPython }, async () => {
  await withTempDir(async (dir) => {
    const first = makeZip(dir, 'first.zip');
    const second = makeZip(dir, 'second.zip');
    const entry = (hostFilePath, requestedPath) => ({ hostFilePath, requestedPath, size: 1 });
    await assert.rejects(expandArchiveEntries([entry(first, 'first.zip'), entry(second, 'second.zip')]), /one ZIP\/RAR archive by itself/);
    await assert.rejects(expandArchiveEntries([entry(first, 'first.zip'), entry(path.join(dir, 'other.bin'), 'other.bin')]), /one ZIP\/RAR archive by itself/);
  });
});

test('encrypted ZIP archives are rejected before extraction', { skip: !has7z || !hasPython }, async () => {
  await withTempDir(async (dir) => {
    const plain = path.join(dir, 'secret.txt');
    const archive = path.join(dir, 'secret.zip');
    await fs.writeFile(plain, 'secret');
    const result = spawnSync('7z', ['a', '-tzip', '-pnot-a-password', archive, plain], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    await assert.rejects(expandArchiveEntries([{ hostFilePath: archive, requestedPath: 'secret.zip', size: (await fs.stat(archive)).size }]), /encrypted archives are not supported/);
  });
});

test('ZIP path traversal and symbolic-link entries are rejected', { skip: !has7z || !hasPython }, async () => {
  await withTempDir(async (dir) => {
    for (const kind of ['traversal', 'symlink']) {
      const archive = makeZip(dir, `${kind}.zip`, kind);
      await assert.rejects(
        expandArchiveEntries([{ hostFilePath: archive, requestedPath: `${kind}.zip`, size: (await fs.stat(archive)).size }]),
        kind === 'traversal' ? /path traversal is not allowed/ : /symbolic links and special files are not allowed/,
      );
    }
    await assert.rejects(fs.stat(path.join(dir, 'outside.txt')), { code: 'ENOENT' });
  });
});

test('archive file-count limits are checked before extraction', { skip: !has7z || !hasPython }, async () => {
  await withTempDir(async (dir) => {
    const archive = makeZip(dir, 'many.zip', 'many', MAX_ARCHIVE_FILES + 1);
    await assert.rejects(
      expandArchiveEntries([{ hostFilePath: archive, requestedPath: 'many.zip', size: (await fs.stat(archive)).size }]),
      new RegExp(`maximum is ${MAX_ARCHIVE_FILES}`),
    );
  });
});

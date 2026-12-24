import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reva-session-files-'));
process.env.REVA_DATA_DIR = path.join(root, 'data');
const { preserveSessionFiles, loadPreservedSessionFiles, removeSessionFile, removePreservedSessionFiles } = await import('../server/sessionFiles.js');

test('uploaded files are durably preserved, path-sanitized, and removable', async () => {
  const upload = path.join(root, 'upload.bin');
  const nested = path.join(root, 'nested.bin');
  await fs.writeFile(upload, Buffer.from([0, 1, 2, 255]));
  await fs.writeFile(nested, 'nested recovery data');
  const manifest = await preserveSessionFiles('session-safe_1', [
    { hostFilePath: upload, relPath: 'bin/crackme' },
    { hostFilePath: nested, relPath: '../docs/readme.txt' },
  ]);
  assert.deepEqual(manifest.map(file => file.relPath), ['bin/crackme', 'docs/readme.txt']);
  const copies = await loadPreservedSessionFiles('session-safe_1', manifest);
  assert.deepEqual(await fs.readFile(copies[0].hostFilePath), Buffer.from([0, 1, 2, 255]));
  assert.equal(await fs.readFile(copies[1].hostFilePath, 'utf8'), 'nested recovery data');
  assert.equal((await fs.stat(copies[0].hostFilePath)).mode & 0o777, 0o644);

  await removeSessionFile('session-safe_1', 'bin/crackme');
  await assert.rejects(loadPreservedSessionFiles('session-safe_1', [manifest[0]]), /missing or damaged/);
  await removePreservedSessionFiles('session-safe_1');
  await assert.rejects(loadPreservedSessionFiles('session-safe_1', manifest), /missing or damaged/);
  await assert.rejects(preserveSessionFiles('../outside', [{ hostFilePath: upload, relPath: 'file' }]), /Invalid session ID/);
  await fs.rm(root, { recursive: true, force: true });
});

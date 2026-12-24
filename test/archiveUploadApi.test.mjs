import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-archive-api-test-'));
process.env.REVA_DATA_DIR = path.join(dir, 'data');
const { app } = await import('../server/index.js');
const { createSession, listUsers } = await import('../server/auth.js');
const admin = listUsers().find(user => user.role === 'admin');
const token = createSession(admin.id);
const cookie = `reva_session=${token}; reva_csrf=archive-test-csrf`;
const listener = app.listen(0, '127.0.0.1');
await new Promise(resolve => listener.once('listening', resolve));
const base = `http://127.0.0.1:${listener.address().port}`;
const has7z = spawnSync('7z', ['--help'], { stdio: 'ignore' }).status === 0;

test.after(async () => {
  await new Promise(resolve => listener.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('session upload API rejects encrypted archives and archive/file mixtures', { skip: !has7z }, async () => {
  const plain = path.join(dir, 'secret.txt');
  const archive = path.join(dir, 'secret.zip');
  fs.writeFileSync(plain, 'secret');
  const encrypted = spawnSync('7z', ['a', '-tzip', '-pnot-a-password', archive, plain], { encoding: 'utf8' });
  assert.equal(encrypted.status, 0, encrypted.stderr);

  const encryptedForm = new FormData();
  encryptedForm.append('files', new Blob([fs.readFileSync(archive)]), 'secret.zip');
  encryptedForm.append('paths', JSON.stringify(['secret.zip']));
  const encryptedResponse = await fetch(`${base}/api/sessions`, {
    method: 'POST',
    headers: { Cookie: cookie, 'x-csrf-token': 'archive-test-csrf' },
    body: encryptedForm,
  });
  assert.equal(encryptedResponse.status, 400);
  assert.match((await encryptedResponse.json()).error, /encrypted archives are not supported/);

  const mixedForm = new FormData();
  mixedForm.append('files', new Blob(['not an archive']), 'bundle.zip');
  mixedForm.append('files', new Blob(['ordinary file']), 'source.bin');
  mixedForm.append('paths', JSON.stringify(['bundle.zip', 'source.bin']));
  const mixedResponse = await fetch(`${base}/api/sessions`, {
    method: 'POST',
    headers: { Cookie: cookie, 'x-csrf-token': 'archive-test-csrf' },
    body: mixedForm,
  });
  assert.equal(mixedResponse.status, 400);
  assert.match((await mixedResponse.json()).error, /one ZIP\/RAR archive by itself/);
});

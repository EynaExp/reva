import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.REVA_DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'reva-container-pick-'));
const { pickPrimary } = await import('../server/container.js');

const file = (relPath, size = 10) => ({ relPath, name: relPath.split('/').pop(), size });

test('a single file is always the primary target', () => {
  const only = file('only.bin', 1);
  assert.equal(pickPrimary([only]), only);
});

test('an entry point beats data files in a dropped folder', () => {
  const files = [
    file('sample/data/config.json', 400),
    file('sample/package.json', 120),
    file('sample/src/index.js', 900),
  ];
  assert.equal(pickPrimary(files).relPath, 'sample/package.json');
});

test('main sources rank above readme and assets', () => {
  const files = [file('app/README.md', 2000), file('app/src/main.c', 700), file('app/assets/logo.png', 9000)];
  assert.equal(pickPrimary(files).relPath, 'app/src/main.c');
});

test('without an entry point the largest file wins, then path order', () => {
  const files = [file('a/blob.bin', 300), file('b/big.bin', 900), file('c/small.bin', 100)];
  assert.equal(pickPrimary(files).relPath, 'b/big.bin');
  const tied = [file('z/same.bin', 500), file('a/same.bin', 500)];
  assert.equal(pickPrimary(tied).relPath, 'a/same.bin');
});

test('an empty package has no primary', () => {
  assert.equal(pickPrimary([]), null);
  assert.equal(pickPrimary(null), null);
});

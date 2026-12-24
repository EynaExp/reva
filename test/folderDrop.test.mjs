import test from 'node:test';
import assert from 'node:assert/strict';
import { collectDrop, collectFileList, MAX_UPLOAD_FILES } from '../public/folderDrop.js';

const fileEntry = (name, size = 10) => ({
  isFile: true,
  isDirectory: false,
  name,
  file: (resolve) => resolve({ name, size, webkitRelativePath: '' }),
});

const dirEntry = (name, children) => ({
  isFile: false,
  isDirectory: true,
  name,
  createReader() {
    let sent = false;
    return {
      readEntries(callback) {
        if (sent) return callback([]);
        sent = true;
        callback(children);
      },
    };
  },
});

const drop = (items, files = []) => ({ items, files });

test('a dropped folder keeps every nested relative path', async () => {
  const folder = dirEntry('sample', [
    fileEntry('main.js'),
    dirEntry('lib', [fileEntry('util.js'), dirEntry('deep', [fileEntry('a.js')])]),
    fileEntry('README.md'),
  ]);
  const selection = await collectDrop(drop([{ kind: 'file', webkitGetAsEntry: () => folder }]));
  assert.equal(selection.folder, 'sample');
  assert.equal(selection.truncated, false);
  assert.deepEqual(selection.items.map((item) => item.path), [
    'sample/main.js',
    'sample/lib/util.js',
    'sample/lib/deep/a.js',
    'sample/README.md',
  ]);
});

test('multiple dropped items expand side by side', async () => {
  const first = dirEntry('one', [fileEntry('a.txt')]);
  const second = dirEntry('two', [fileEntry('b.txt')]);
  const selection = await collectDrop(drop([
    { kind: 'file', webkitGetAsEntry: () => first },
    { kind: 'file', webkitGetAsEntry: () => second },
  ]));
  assert.deepEqual(selection.items.map((item) => item.path), ['one/a.txt', 'two/b.txt']);
  assert.equal(selection.folder, 'one');
});

test('folders beyond the limit are reported instead of silently truncated', async () => {
  const children = Array.from({ length: 5 }, (_, index) => fileEntry(`f${index}.bin`));
  const folder = dirEntry('big', [dirEntry('nested', children)]);
  const selection = await collectDrop(drop([{ kind: 'file', webkitGetAsEntry: () => folder }]), { limit: 3 });
  assert.equal(selection.truncated, true);
  assert.equal(selection.items.length, 3);
});

test('a folder with exactly the limit of files is not truncated', async () => {
  const folder = dirEntry('exact', [fileEntry('a'), fileEntry('b')]);
  const selection = await collectDrop(drop([{ kind: 'file', webkitGetAsEntry: () => folder }]), { limit: 2 });
  assert.equal(selection.truncated, false);
  assert.equal(selection.items.length, 2);
});

test('the File System Access handle fallback walks directories too', async () => {
  const handle = (name, kind, children = []) => ({
    name,
    kind,
    values: async function* values() { for (const child of children) yield child; },
    getFile: async () => ({ name, size: 4 }),
  });
  const tree = handle('proj', 'directory', [
    handle('src', 'directory', [handle('index.ts', 'file')]),
    handle('LICENSE', 'file'),
  ]);
  const selection = await collectDrop(drop([
    { kind: 'file', getAsFileSystemHandle: async () => tree },
  ]));
  assert.equal(selection.folder, 'proj');
  assert.deepEqual(selection.items.map((item) => item.path), ['proj/src/index.ts', 'proj/LICENSE']);
});

test('a plain file drop without folder APIs falls back to the flat file list', async () => {
  const selection = await collectDrop(drop(
    [{ kind: 'file' }, { kind: 'file' }],
    [{ name: 'one.bin' }, { name: 'two.bin' }],
  ));
  assert.deepEqual(selection.items.map((item) => item.path), ['one.bin', 'two.bin']);
  assert.equal(selection.folder, '');
});

test('a webkitdirectory picker selection reports its folder and relative paths', () => {
  const files = [
    { name: 'b.js', webkitRelativePath: 'pkg/src/b.js' },
    { name: 'a.js', webkitRelativePath: 'pkg/src/a.js' },
    { name: 'top.txt', webkitRelativePath: 'pkg/top.txt' },
  ];
  const selection = collectFileList(files);
  assert.equal(selection.folder, 'pkg');
  assert.equal(selection.truncated, false);
  assert.deepEqual(selection.items.map((item) => item.path), ['pkg/src/b.js', 'pkg/src/a.js', 'pkg/top.txt']);
});

test('a flat multiple-file selection has no folder and keeps names', () => {
  const selection = collectFileList([{ name: 'a.bin' }, { name: 'b.bin' }]);
  assert.equal(selection.folder, '');
  assert.deepEqual(selection.items.map((item) => item.path), ['a.bin', 'b.bin']);
});

test('the upload cap is published for the UI', () => {
  assert.equal(MAX_UPLOAD_FILES, 1000);
  assert.equal(collectFileList(Array.from({ length: MAX_UPLOAD_FILES + 1 }, (_, i) => ({ name: `f${i}` }))).truncated, true);
});

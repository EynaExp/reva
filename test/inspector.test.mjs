import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, matchLine, selectionContext } from '../public/inspectSources.js';

const files = ['one/demo', 'two/demo'].map(relPath => ({ relPath, path: `/workspace/input/${relPath}` }));
const analysis = { targetPath: files[0].path, functions: 'Key Functions (1):\n  0x1149 - greet', strings: '0x2004: Ready' };
const evidence = [
  { id: 'e_a', tool: 'decompile_function', targetPath: files[0].path, args: { symbol: 'greet' }, text: 'void greet(void) {\n    print(0x2004);\n}' },
  { id: 'e_b', tool: 'disasm_function', targetPath: files[1].path, args: { address: 'greet' }, text: 'FUNCTION greet at 0x1149: 2 instructions\n  0x1149: nop\n  0x114a: ret' },
];

test('Inspector resolves saved evidence by originating answer, file and exact address', () => {
  const catalog = buildCatalog({ analysis, chatHistory: evidence.map(item => ({ role: 'assistant', evidence: [item] })) }, files);
  assert.equal(catalog.resolve('0x0001149', { message: 0 }).id, 'e_a');
  assert.equal(catalog.resolve('greet', { message: 1 }).id, 'e_b');
  assert.equal(catalog.resolve('0X114A', { file: files[1].relPath }).line, 2);
  assert.equal(catalog.resolve('Ready', { data: true }).line, 1);
  assert.equal(catalog.resolve('Ready', { data: true }).id, 'e_a');
  assert.equal(catalog.resolve('0x114a', { file: files[0].relPath }).id, undefined);
  assert.equal(catalog.resolve('0x114a', { message: 0 }).file, files[0].relPath);
  assert.equal(catalog.resolve('0x114a', { message: 0 }).id, undefined);
  assert.equal(matchLine('0x114abc: unrelated', '0x114a'), -1);
  assert.equal(matchLine('0xffffffffffffffff: text', '0xFFFFFFFFFFFFFFFF'), 0);
});

test('quoted references distinguish entire strings and case while typed search accepts fragments', () => {
  const text = 'void greet(void) {\n  puts("Already");\n  puts("ready");\n  puts("Ready");\n}';
  const catalog = buildCatalog({ analysis, chatHistory: [{ role: 'assistant', evidence: [{ ...evidence[0], text }] }] }, files);
  assert.equal(catalog.resolve('Ready', { data: true, message: 0 }).line, 3);
  assert.equal(catalog.resolve('ready', { data: true, message: 0 }).line, 2);
  assert.equal(catalog.resolve('0x2004', { message: 0 }).line, 3);
  assert.equal(catalog.resolve('ead', { data: true }).view, 'strings');
  assert.equal(matchLine(text, 'ead'), 1);
});

test('Inspector avoids unavailable evidence and carries a verified line range into chat', () => {
  const catalog = buildCatalog({ analysis, chatHistory: [{ role: 'assistant', evidence: [{ ...evidence[0], ok: false },
    { ...evidence[0], id: 'e_none', ok: true, text: 'No matching function to decompile.' }],
    versions: [{ evidence: [evidence[1]] }] }] }, files);
  const lookup = catalog.resolve('greet', { message: 0 });
  assert.equal(lookup.id, undefined);
  assert.equal(lookup.file, files[0].relPath);
  assert.equal(lookup.view, 'pseudocode');
  const source = { file: lookup.file, title: 'Chat code', view: 'pseudocode', symbol: 'greet', text: 'before\na\n```\nafter' };
  const { label, body } = selectionContext(source, 1, 2, 'a\n```');
  assert.match(label, /one\/demo · greet · Lines 2–3/);
  assert.match(body, /````\na\n```\n````/);
  assert.match(body, /Before \(1\): before\nAfter \(4\): after/);
});

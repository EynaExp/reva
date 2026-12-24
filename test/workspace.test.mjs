import test from 'node:test';
import assert from 'node:assert/strict';
import { blocksFor, linePairs, segments, searchWorkspace } from '../public/workspaceTools.js';

test('flow handles both branch directions, unresolved jumps and duplicate instruction comments', () => {
  const text = '0x100: cmp eax,3\n0x102: jle short 0000000000000108h\n0x104: pop rbp\n0x106: jmp rax\n0x108: pop rbp\n0x109: ret';
  const blocks = blocksFor(text);
  assert.deepEqual(blocks[0].edges.map(edge => edge.address), ['108', '104']);
  assert.equal(blocks[1].edges[0].address, undefined);
  assert.equal(blocks[2].edges.length, 0);
  assert.deepEqual([...linePairs(text, '// cmp eax, 3\n// pop rbp\nreturn; // ret')], [[0, 0], [2, 5]]);
});

test('large source segmentation preserves every character and search retains source locations', () => {
  const text = 'line;\n'.repeat(5000) + 'z'.repeat(29000);
  const chunks = segments(text);
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.every(chunk => chunk.length <= 18000));
  const hits = searchWorkspace('print', [{ file: 'x', text: 'other\nprint();', view: 'pseudocode' }], [{ note: 'Print' }], [{ content: 'print' }], []);
  assert.equal(hits.get('Code')[0].target.line, 1);
  assert.equal(hits.get('Chat')[0].message, 0);
  assert.equal(hits.size, 3);
});
import { applyNames, codeNames, featureCandidates, functionIndex, numberFormats, relationships } from '../public/workspaceData.js';

test('local aliases skip quoted text, comments and longer names', () => {
  const code = 'v1 = v12; /* v1\n * v1 */ print("v1"); // v1\nreturn v1;';
  assert.equal(applyNames(code, [{ from: 'v1', to: 'width' }]), 'width = v12; /* v1\n * v1 */ print("v1"); // v1\nreturn width;');
  assert.deepEqual([...codeNames(code)], ['v1', 'v12', 'print']);
  assert.deepEqual(numberFormats('ffffffffffffffffh'), ['18446744073709551615', '0xffffffffffffffff', `0b${'1'.repeat(64)}`]);
  assert.equal(numberFormats('not numeric'), null);
});

test('call relationships and coverage reconcile padded addresses without counting chat examples', () => {
  const assembly = { view: 'assembly', message: 2, text: 'FUNCTION report at 0x120: 17 instructions\nCALLEES: printSize, doubleSize\nCALLERS: none' };
  const sources = [assembly, { view: 'functions', id: 'initial:functions', text: '  0x000120 - report' },
    { view: 'pseudocode', answer: true, text: 'int invented() { return 0; }' }, { view: 'strings', text: '0x311: Print preview' }];
  assert.deepEqual(relationships(assembly.text), { callers: [], callees: ['printSize', 'doubleSize'] });
  const { rows, lookup } = functionIndex(sources, [{ name: 'report', address: '' }], [{ from: 'report', to: 'printReport' }], [{ id: 'initial:functions', view: 'functions', line: 0 }]);
  assert.equal(rows.length, 3);
  const fn = lookup('0x0120');
  assert.ok(fn.reviewed && fn.agent && fn.bookmarked && fn.alias === 'printReport');
  assert.equal(lookup('printReport'), fn);
  const candidates = featureCandidates('Where is the print preview?', rows, sources);
  assert.equal(candidates[0].target.source.view, 'strings');
  assert.ok(candidates.some(item => item.target.symbol === 'printSize'));
});

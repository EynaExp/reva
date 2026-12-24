import test from 'node:test';
import assert from 'node:assert/strict';
import { coerceXmlArg, recoverXmlToolCalls } from '../server/toolRecovery.js';

test('recovers the DeepSeek-V4.1-Flash failure shape', () => {
  // Verbatim shape from a failing run: the model printed the call as text.
  const text = [
    'I will dump the table first.',
    '<invoke name="sandbox_exec">',
    '<parameter name="command">cd /workspace/input && chmod +x crackme && gdb -q -batch -x /tmp/dump.gdb ./crackme 2>&1 | tail -45</parameter>',
    '<parameter name="timeout">60</parameter>',
    '</invoke>',
  ].join('\n');

  const calls = recoverXmlToolCalls(text);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].function.name, 'sandbox_exec');

  const args = JSON.parse(calls[0].function.arguments);
  assert.equal(args.timeout, 60);
  assert.match(args.command, /gdb -q -batch/);
  assert.match(args.command, /2>&1 \| tail -45/);
});

test('recovers multiple calls and antml-prefixed tags', () => {
  const text = `
    <antml:invoke name="sandbox_exec_start">
      <antml:parameter name="command">sleep 300</antml:parameter>
    </antml:invoke>
    <antml:invoke name="sandbox_exec_poll">
      <antml:parameter name="runId">r_deadbeef</antml:parameter>
    </antml:invoke>`;

  const calls = recoverXmlToolCalls(text);
  assert.deepEqual(calls.map((c) => c.function.name), ['sandbox_exec_start', 'sandbox_exec_poll']);
  assert.equal(JSON.parse(calls[1].function.arguments).runId, 'r_deadbeef');
  assert.equal(calls[0].id, 'call_recovered_0');
  assert.equal(calls[1].id, 'call_recovered_1');
});

test('falls back to a JSON body', () => {
  const calls = recoverXmlToolCalls('<invoke name="sandbox_share">{"path":"keygen.py"}</invoke>');
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].function.arguments), { path: 'keygen.py' });
});

test('leaves normal prose alone', () => {
  assert.deepEqual(recoverXmlToolCalls('The password is 32 bytes long.'), []);
  assert.deepEqual(recoverXmlToolCalls(''), []);
  assert.deepEqual(recoverXmlToolCalls(null), []);
});

test('coerces parameter types', () => {
  assert.equal(coerceXmlArg('42'), 42);
  assert.equal(coerceXmlArg('-7'), -7);
  assert.equal(coerceXmlArg('true'), true);
  assert.equal(coerceXmlArg('false'), false);
  assert.equal(coerceXmlArg('null'), null);
  assert.deepEqual(coerceXmlArg('{"a":1}'), { a: 1 });
  assert.equal(coerceXmlArg('not json {'), 'not json {');
  assert.equal(coerceXmlArg('a &amp; b'), 'a & b');
  assert.equal(coerceXmlArg('&lt;tag&gt;'), '<tag>');
});

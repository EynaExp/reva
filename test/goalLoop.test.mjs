import test from 'node:test';
import assert from 'node:assert/strict';
import { goalLimits, parseCompletionReview, recordProgress, reviewEvidence } from '../server/goalLoop.js';

test('agent limits have useful defaults and bound invalid or excessive configuration', t => {
  const names = ['REVA_AGENT_MAX_TURNS', 'REVA_AGENT_MAX_TOOL_CALLS', 'REVA_AGENT_MAX_REVIEWS'];
  const previous = names.map(name => process.env[name]);
  t.after(() => names.forEach((name, i) => { if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i]; }));
  names.forEach(name => delete process.env[name]);
  assert.deepEqual(goalLimits(), { turns: 128, toolCalls: 128, reviews: 6 });
  names.forEach(name => { process.env[name] = '9999'; });
  assert.deepEqual(goalLimits(), { turns: 384, toolCalls: 384, reviews: 12 });
  for (const value of ['0', '-1', 'NaN', '1.5', 'Infinity']) {
    names.forEach(name => { process.env[name] = value; });
    assert.deepEqual(goalLimits(), { turns: 128, toolCalls: 128, reviews: 6 });
  }
});

test('completion checks reject missing next actions, unknown statuses and malformed data', () => {
  for (const value of ['null', '{}', 'done', '{"status":"complete"}', JSON.stringify({ status: 'continue', reason: 'Missing work', next_action: '' }), JSON.stringify({ status: 'success', reason: 'ok', next_action: '' })]) {
    assert.equal(parseCompletionReview(value), null);
  }
  assert.deepEqual(parseCompletionReview('```json\n{"status":"continue","reason":"No candidate yet","next_action":"Inspect the check"}\n```'), {
    status: 'continue', reason: 'No candidate yet', nextAction: 'Inspect the check',
  });
});

test('progress detection ignores object key order and allows polling and changed evidence', () => {
  const state = {};
  const result = { tool: 'lookup', args: { a: 1, b: 2 }, ok: false, text: 'Not found' };
  assert.equal(recordProgress(state, [result]), 0);
  assert.equal(recordProgress(state, [{ ...result, args: { b: 2, a: 1 } }]), 1);
  assert.equal(recordProgress(state, [result]), 2);
  assert.equal(recordProgress(state, [{ ...result, text: 'Found main' }]), 0);
  assert.equal(recordProgress(state, [{ tool: 'sandbox_exec_poll', args: { runId: 'same' }, ok: true, text: 'running' }]), 0);
});

test('progress detection ignores timing noise in repeated identical tool results', () => {
  const state = {};
  const result = { tool: 'sandbox_exec', args: { command: 'ls' }, ok: true, text: 'exit=0 · 42 ms\n--- stdout ---\nfile.bin' };
  assert.equal(recordProgress(state, [result]), 0);
  assert.equal(recordProgress(state, [{ ...result, text: 'exit=0 · 97 ms\n--- stdout ---\nfile.bin' }]), 1);
  assert.equal(recordProgress(state, [{ ...result, text: 'exit=0 · 12 ms\n--- stdout ---\nother.bin' }]), 0);
});

test('review evidence is bounded and truncation is explicit without mutating saved evidence', () => {
  const evidence = Array.from({ length: 50 }, (_, n) => ({ id: `e_${n}`, tool: 'inspect', ok: true, text: 'x'.repeat(12000) }));
  const result = reviewEvidence(evidence);
  assert.equal(result.totalResults, 50);
  assert.ok(result.omittedResults > 0);
  assert.equal(result.results.at(-1).id, 'e_49');
  assert.ok(result.results.reduce((n, e) => n + e.text.length, 0) < 49000);
  assert.match(result.results[0].text, /Evidence truncated/);
  assert.equal(evidence[0].text.length, 12000);
});

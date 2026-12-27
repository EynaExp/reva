import test from 'node:test';
import assert from 'node:assert/strict';
import { readProviderText } from '../server/providerProgress.js';

const frame = event => `data: ${JSON.stringify(event)}\n\n`;
const response = text => new Response(text, { headers: { 'content-type': 'text/event-stream' } });

test('provider summaries reach the observer before the response has finished', async () => {
  let controller;
  const events = [];
  let first;
  const observed = new Promise(resolve => { first = resolve; });
  const stream = new ReadableStream({ start(c) { controller = c; } });
  const input = frame({ type: 'response.reasoning_summary_text.delta', item_id: 'summary', delta: 'Checking validation evidence.' });
  const reading = readProviderText(new Response(stream, { headers: { 'content-type': 'text/event-stream' } }), event => { events.push(event); first(); });
  controller.enqueue(new TextEncoder().encode(input));
  await observed;
  assert.equal(events[0].text, 'Checking validation evidence.');
  assert.ok(events[0].progressId);
  controller.close();
  assert.equal(await reading, input);
});

test('partial UTF-8 frames assemble and public summary updates reuse one identity', async () => {
  const text = frame({ type: 'response.reasoning_summary_text.delta', item_id: 's', delta: 'Checking café ' })
    + frame({ type: 'response.reasoning_summary_text.delta', item_id: 's', delta: 'references.' });
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } });
  const events = [];
  assert.equal(await readProviderText(new Response(stream, { headers: { 'content-type': 'text/event-stream' } }), e => events.push(e)), text);
  assert.equal(events.at(-1).text, 'Checking café references.');
  assert.equal(new Set(events.map(e => e.progressId)).size, 1);
});

test('reasoning deltas surface as thinking while tool arguments stay hidden', async () => {
  const text = frame({ choices: [{ delta: { reasoning_content: 'PRIVATE_REASONING_FIXTURE' } }] })
    + frame({ type: 'response.reasoning.delta', delta: 'PRIVATE_REASONING_FIXTURE' })
    + frame({ choices: [{ delta: { tool_calls: [{ function: { name: 'inspect', arguments: 'PRIVATE_ARGUMENTS_FIXTURE' } }] } }] })
    + frame({ type: 'response.output_text.delta', delta: 'UNVERIFIED_DRAFT_FIXTURE' });
  const events = [];
  await readProviderText(response(text), e => events.push(e));
  const serialized = JSON.stringify(events);
  assert.doesNotMatch(serialized, /PRIVATE_ARGUMENTS_FIXTURE|UNVERIFIED_DRAFT_FIXTURE/);
  assert.match(serialized, /PRIVATE_REASONING_FIXTURE/);
  assert.ok(events.some(event => event.thinking === true && event.progressId), 'reasoning is emitted as thinking updates');
  assert.ok(events.some(event => /thinking/i.test(event.text || '')), 'a thinking activity label is emitted');
  assert.ok(events.some(event => /tool check/i.test(event.text || '')));
});

test('every streamed chunk reports provider activity so idle timeouts can reset', async () => {
  const first = frame({ type: 'response.reasoning.delta', delta: 'hidden' });
  const second = frame({ type: 'response.output_text.delta', delta: 'visible' });
  const stream = new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode(first));
    controller.enqueue(new TextEncoder().encode(second));
    controller.close();
  } });
  let activity = 0;
  assert.equal(
    await readProviderText(new Response(stream, { headers: { 'content-type': 'text/event-stream' } }), () => {}, () => { activity += 1; }),
    first + second
  );
  assert.ok(activity >= 2, `expected at least two activity ticks, got ${activity}`);
});

test('non-streaming replies preserve JSON and emit no invented summaries', async () => {
  const text = JSON.stringify({ choices: [{ message: { content: 'Answer' } }] });
  const events = [];
  assert.equal(await readProviderText(new Response(text, { headers: { 'content-type': 'application/json' } }), e => events.push(e)), text);
  assert.deepEqual(events, []);
});

test('an interrupted stream propagates the error without approving partial content', async () => {
  const stream = new ReadableStream({ start(controller) { controller.error(new Error('Interrupted fixture')); } });
  await assert.rejects(readProviderText(new Response(stream, { headers: { 'content-type': 'text/event-stream' } }), () => {}), /Interrupted fixture/);
});

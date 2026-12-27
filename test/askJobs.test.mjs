import test from 'node:test';
import assert from 'node:assert/strict';
import { createJobManager, jobPayload } from '../server/askJobs.js';
import { eventConsumer } from '../public/jobEvents.js';

test('live and replay events share unique IDs; reconnect dedup preserves repeated calls', async () => {
  const delivered = [];
  const manager = createJobManager({ save() {}, answer: async (_s, _q, _c, emit) => {
    emit({ type: 'tool', tool: 'decompile', args: { symbol: 'main' } });
    emit({ type: 'result', tool: 'decompile', text: 'main' });
    emit({ type: 'tool', tool: 'decompile', args: { symbol: 'helper' } });
    emit({ type: 'result', tool: 'decompile', text: 'helper' });
    return { answer: 'Done' };
  } });
  const session = { id: 's' };
  const job = manager.start(session, 'question', {});
  job.listeners.add(message => { if (message.type === 'log') delivered.push(message.event); });
  await job.done;
  assert.deepEqual(delivered, job.events);
  assert.equal(new Set(delivered.map(e => e.id)).size, 4);
  assert.ok(delivered.every(e => Number.isFinite(e.at)));
  const seen = [];
  const consume = eventConsumer(event => seen.push(event));
  delivered.forEach(consume);
  job.events.forEach(consume);
  assert.equal(seen.length, 4);
});

test('deletion cancels the provider, notifies SSE, and blocks late persistence', async () => {
  let finish, signal;
  const saves = [], finals = [];
  const manager = createJobManager({ save: s => saves.push(s.id), answer: async (_s, _q, _c, _e, requestSignal) => {
    signal = requestSignal;
    await new Promise(resolve => { finish = resolve; });
    return { answer: 'Late result' };
  } });
  const session = { id: 'deleted' };
  const job = manager.start(session, 'q', {});
  await Promise.resolve();
  job.listeners.add(message => { if (message.type === 'final') finals.push(jobPayload(message.job)); });
  manager.cancelSession(session);
  assert.equal(signal.aborted, true);
  const saveCount = saves.length;
  finish();
  await job.done;
  assert.equal(saves.length, saveCount);
  assert.equal(manager.jobs.size, 0);
  assert.equal(finals[0].status, 'cancelled');
});

test('a failed ask keeps the question and a failed assistant turn in history', async () => {
  const session = { id: 'failed-ask', chatHistory: [] };
  const manager = createJobManager({ save() {}, answer: async () => { throw new Error('Provider offline'); } });
  const job = manager.start(session, 'Summarize the file', {}, { model: 'gpt-6.3-astra' });
  await job.done;
  assert.equal(session.chatHistory.length, 2);
  assert.equal(session.chatHistory[0].content, 'Summarize the file');
  assert.equal(session.chatHistory[1].mode, 'error');
  assert.match(session.chatHistory[1].content, /Provider offline/);
  assert.equal(session.chatHistory[1].model, 'gpt-6.3-astra');
  assert.ok(session.chatHistory[1].events.some(event => event.type === 'error'));
  assert.equal(job.status, 'error');
  assert.equal(session.activeJobId, null);
});

test('failed regeneration retains the existing answer and saves a retryable outcome', async () => {
  const session = { id: 'regen', chatHistory: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'Keep me' }] };
  const manager = createJobManager({ save() {}, answer: async () => { throw new Error('Provider offline'); } });
  const job = manager.start(session, 'q', {}, { replaceIndex: 1 });
  await job.done;
  assert.equal(session.chatHistory[1].content, 'Keep me');
  assert.equal(session.jobs[0].status, 'error');
  assert.equal(session.jobs[0].replaceIndex, 1);
  assert.equal(session.activeJobId, null);
});

test('restart marks unfinished jobs interrupted and restores completed jobs from saved messages', () => {
  const manager = createJobManager({ save() {}, answer() {} });
  const session = { id: 'restart', activeJobId: 'r', jobs: [
    { id: 'r', status: 'running', question: 'q' },
    { id: 'd', status: 'done', messageId: 'm' },
  ], chatHistory: [{ id: 'm', content: 'Saved answer', model: 'actual-model', evidence: [{ id: 'e_test' }] }] };
  manager.restore(session);
  assert.equal(manager.get(session, 'r').status, 'interrupted');
  assert.equal(jobPayload(manager.get(session, 'd')).model, 'actual-model');
  assert.equal(jobPayload(manager.get(session, 'd')).evidence[0].id, 'e_test');
});

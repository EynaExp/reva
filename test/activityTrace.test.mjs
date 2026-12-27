import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activityEventsForMessage,
  buildActivityTrace,
  describeActivityLog,
  engineForTool,
  formatActivityDuration,
} from '../public/activityTrace.js';

test('tool names map to their engine labels and durations are compact', () => {
  assert.equal(engineForTool('reva_decompile'), 'REA');
  assert.equal(engineForTool('zword_decompile'), 'ZWORD');
  assert.equal(engineForTool('leanrea_one_gadget'), 'Local');
  assert.equal(engineForTool('sandbox_radare2'), 'Sandbox');
  assert.equal(formatActivityDuration(0), '0ms');
  assert.equal(formatActivityDuration(42), '42ms');
  assert.equal(formatActivityDuration(1250), '1.3s');
  assert.equal(formatActivityDuration(12000), '12s');
  assert.equal(formatActivityDuration(65000), '1m 05s');
  assert.equal(formatActivityDuration(Number.NaN), '');
});

test('activity logs keep tool, result and status lines readable', () => {
  assert.deepEqual(describeActivityLog({ type: 'tool', tool: 'fixture_tool', args: { symbol: 'main' } }), {
    tone: 'tool',
    text: '→ fixture_tool {"symbol":"main"}',
  });
  assert.deepEqual(describeActivityLog({ type: 'result', tool: 'fixture_tool', ok: true, text: 'evidence' }), {
    tone: 'result',
    text: '← fixture_tool ok: evidence',
  });
  assert.deepEqual(describeActivityLog({ type: 'result', tool: 'fixture_tool', ok: false, text: 'boom' }), {
    tone: 'error',
    text: '← fixture_tool error: boom',
  });
  assert.deepEqual(describeActivityLog({ type: 'status', text: 'Reviewing…' }), {
    tone: 'note',
    text: 'Reviewing…',
  });
});

test('a live trace alternates thinking and engine processes with minimal labels', () => {
  const trace = buildActivityTrace([
    { type: 'status', text: 'Reviewing your request…', at: 1000 },
    { type: 'progress', progressId: 'p1', text: 'Checking main', at: 1100 },
    { type: 'progress', progressId: 'p1', text: 'Checking main and helper', at: 1200 },
    { type: 'tool', callId: 'c1', tool: 'fixture_tool', args: { symbol: 'main' }, at: 1300 },
    { type: 'result', callId: 'c1', tool: 'fixture_tool', ok: true, text: 'ok', at: 1500 },
    { type: 'progress', text: 'Working toward your goal — step 2', at: 1600 },
  ], { live: true });

  assert.equal(trace.state, 'running');
  assert.equal(trace.title, 'AI thinking');
  assert.equal(trace.detail, 'Working toward your goal — step 2');
  assert.equal(trace.headerState, 'running');
  assert.equal(trace.stepCount, 3);
  assert.equal(trace.toolCount, 1);
  assert.equal(trace.totalMs, 600);
  assert.equal(trace.items.length, 3);
  const [thinkingItem, toolItem, nextThinking] = trace.items;
  assert.equal(thinkingItem.title, 'AI thinking');
  assert.equal(thinkingItem.detail, '');
  assert.equal(thinkingItem.state, 'done');
  assert.equal(thinkingItem.durationMs, 300);
  assert.deepEqual(thinkingItem.steps.map(step => step.text), [
    'Reviewing your request…',
    'Checking main and helper',
  ]);
  assert.deepEqual([toolItem.title, toolItem.detail, toolItem.state, toolItem.durationMs], [
    'Using REA', '', 'done', 200,
  ]);
  assert.equal(nextThinking.title, 'AI thinking');
  assert.equal(nextThinking.state, 'running');
  assert.deepEqual(nextThinking.steps.map(step => step.text), [
    'Working toward your goal — step 2',
  ]);
});

test('a live running tool shows the minimal Using engine label', () => {
  const trace = buildActivityTrace([
    { type: 'progress', text: 'Checking the binary', at: 1000 },
    { type: 'tool', callId: 'c1', tool: 'zword_decompile', args: { address: 'main' }, at: 1200 },
  ], { live: true });

  assert.equal(trace.title, 'Using ZWORD');
  assert.equal(trace.detail, '');
  assert.equal(trace.active.state, 'running');
  assert.equal(trace.items.at(-1).title, 'Using ZWORD');
  assert.equal(trace.items.at(-1).detail, '');
  assert.equal(trace.headerState, 'running');
});

test('consecutive same-engine calls collapse into one Using engine row', () => {
  const trace = buildActivityTrace([
    { type: 'progress', text: 'Checking the binary', at: 100 },
    { type: 'tool', callId: 'c1', tool: 'zword_inspect', args: {}, at: 200 },
    { type: 'result', callId: 'c1', tool: 'zword_inspect', ok: true, text: 'ok', at: 250 },
    { type: 'tool', callId: 'c2', tool: 'zword_decompile', args: {}, at: 300 },
    { type: 'result', callId: 'c2', tool: 'zword_decompile', ok: true, text: 'ok', at: 500 },
    { type: 'status', text: 'Working toward your goal — step 2', at: 600 },
  ], { live: true });

  assert.deepEqual(trace.items.map(item => item.title), ['AI thinking', 'Using ZWORD', 'AI thinking']);
  const toolItem = trace.items[1];
  assert.equal(toolItem.callCount, 2);
  assert.equal(toolItem.durationMs, 300);
  assert.equal(trace.title, 'AI thinking');
});

test('a finished trace keeps an Analysis completed summary and total duration', () => {
  const trace = buildActivityTrace([
    { type: 'status', text: 'Analyzing the file...', at: 100 },
    { type: 'progress', text: 'Checking main and helper', at: 200 },
    { type: 'tool', callId: 'c1', tool: 'zword_decompile', args: {}, at: 300 },
    { type: 'result', callId: 'c1', tool: 'zword_decompile', ok: true, text: 'ok', at: 450 },
    { type: 'status', text: 'Answer ready', at: 500 },
  ]);

  assert.equal(trace.state, 'done');
  assert.equal(trace.title, 'Analysis completed');
  assert.equal(trace.detail, '2 steps');
  assert.equal(trace.headerState, 'done');
  assert.equal(trace.totalMs, 400);
  assert.equal(trace.answerReadyAt, 500);
  assert.deepEqual(trace.items.map(item => item.state), ['done', 'done']);
  assert.equal(trace.items[0].steps.length, 2);
});

test('a failed local tool is preserved as the saved failure state', () => {
  const trace = buildActivityTrace([
    { type: 'tool', callId: 'c1', tool: 'leanrea_one_gadget', args: {}, at: 100 },
    { type: 'result', callId: 'c1', tool: 'leanrea_one_gadget', ok: false, text: 'not an ELF', at: 150 },
    { type: 'status', text: 'Goal review complete', at: 250 },
  ]);

  assert.equal(trace.state, 'failed');
  assert.equal(trace.title, 'Analysis failed');
  assert.equal(trace.detail, '2 steps · 1 failed');
  assert.equal(trace.errorCount, 1);
  assert.equal(trace.items[0].title, 'Using Local');
  assert.equal(trace.items[0].state, 'failed');
  assert.equal(trace.items[1].title, 'AI thinking');
  assert.equal(trace.items[1].state, 'done');
});

test('a job error event is preserved as the saved failure state', () => {
  const trace = buildActivityTrace([
    { type: 'status', text: 'Working toward your goal — step 1', at: 100 },
    { type: 'error', text: 'The operation was aborted due to timeout', at: 200 },
  ]);

  assert.equal(trace.state, 'failed');
  assert.equal(trace.title, 'Analysis failed');
  assert.equal(trace.items.length, 1);
  assert.equal(trace.items[0].state, 'done');
});

test('older saved messages are rebuilt from thinking steps and tool calls', () => {
  const events = activityEventsForMessage({
    thinking: { steps: [{ kind: 'progress', text: 'Checking main' }, { kind: 'progress', text: 'Checking helper' }] },
    toolCalls: [
      { tool: 'fixture_tool', args: { symbol: 'main' }, ok: true, durationMs: 120, text: 'main result' },
      { tool: 'fixture_tool', args: { symbol: 'helper' }, ok: false, durationMs: 80, error: 'missing' },
    ],
  });
  assert.equal(events.length, 6);
  const trace = buildActivityTrace(events);
  assert.equal(trace.title, 'Analysis failed');
  assert.equal(trace.detail, '2 steps · 1 failed');
  assert.equal(trace.items.filter(item => item.kind === 'thinking').length, 1);
  assert.equal(trace.items.find(item => item.kind === 'thinking').steps.length, 2);
  const toolItem = trace.items.at(-1);
  assert.equal(toolItem.kind, 'tool');
  assert.equal(toolItem.title, 'Using REA');
  assert.equal(toolItem.callCount, 2);
  assert.deepEqual(toolItem.tools.map(call => call.state), ['done', 'failed']);
  assert.equal(toolItem.durationMs, 201);

  const provided = [{ type: 'progress', text: 'Saved event', at: 10 }];
  assert.equal(activityEventsForMessage({ events: provided }), provided);
});

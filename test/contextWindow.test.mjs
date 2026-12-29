import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

process.env.REVA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-context-'));
process.env.REVA_LLM_CONTEXT_TOKENS = '4000';
const { answerQuestion, compactMessages } = await import('../server/qa.js');

test.after(() => fs.rmSync(process.env.REVA_DATA_DIR, { recursive: true, force: true }));

const textReply = content => ({ choices: [{ message: { content }, finish_reason: 'stop' }] });
const reviewReply = textReply(JSON.stringify({ status: 'complete', reason: 'Verified.', next_action: '' }));

async function provider(t, respond) {
  const requests = [];
  const events = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    const response = respond(body, requests.length, raw.length);
    if (JSON.stringify(body).includes('REVA_COMPLETION_REVIEW')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reviewReply));
      return;
    }
    requests.push({ body, chars: raw.length });
    res.writeHead(response.status || 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(response.payload || response));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return {
    requests, events,
    config: { provider: 'custom', model: 'context-fixture', apiKey: '', baseUrl: `http://127.0.0.1:${server.address().port}/v1` },
  };
}

const session = () => ({ analysis: { filename: 'fixture', files: [] }, availableTools: [], mcp: {}, chatHistory: [] });

test('compaction condenses older tool evidence and preserves tool_call_id pairing', () => {
  const messages = [{ role: 'system', content: 'SYSTEM PROMPT' }, { role: 'user', content: 'Current task question' }];
  for (let index = 0; index < 12; index++) {
    messages.push({
      role: 'assistant', content: `Checking ${index}`,
      tool_calls: [{ id: `call_${index}`, type: 'function', function: { name: 'decompile_function', arguments: '{"symbol":"main"}' } }],
    });
    messages.push({
      role: 'tool', tool_call_id: `call_${index}`,
      content: `[evidence:e_${index}]\nTool status: success\n${'X'.repeat(4000)}`,
    });
  }
  const compacted = compactMessages(messages, { budgetChars: 12000 });
  assert.ok(compacted.length < messages.length);
  assert.equal(compacted[0].content, 'SYSTEM PROMPT');
  assert.ok(compacted.some(m => m.role === 'user' && m.content.includes('Current task question')));
  const summary = compacted.find(m => m.role === 'user' && m.content.includes('Earlier analysis context (condensed'));
  assert.ok(summary, 'older tool evidence is condensed into an evidence-reference summary');
  assert.match(summary.content, /\[evidence:e_\d+\]/);
  for (let index = 0; index < compacted.length; index++) {
    if (Array.isArray(compacted[index].tool_calls)) {
      for (const call of compacted[index].tool_calls) {
        const following = compacted.slice(index + 1, index + 1 + compacted[index].tool_calls.length);
        assert.ok(following.some(m => m.role === 'tool' && m.tool_call_id === call.id), `tool result for ${call.id} stays paired`);
      }
    }
  }
});

test('long chat history is bounded before the first provider request', async t => {
  const p = await provider(t, body => {
    const chars = JSON.stringify(body).length;
    return chars > 15_000
      ? { status: 400, payload: { error: { message: 'This model\'s maximum context length is 4000 tokens.' } } }
      : textReply('Condensed context answer.');
  });
  const s = session();
  s.chatHistory = Array.from({ length: 10 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    content: `Prior turn ${index}: ${'Y'.repeat(2500)}`,
  }));
  const result = await answerQuestion(s, 'Summarize the fixture.', p.config, event => p.events.push(event));
  assert.equal(result.answer, 'Condensed context answer.');
  assert.ok(p.requests.length >= 1 && p.requests.every(r => r.chars <= 15_000), 'initial request fits the context budget');
});

test('a provider context-length rejection condenses further and retries instead of stopping the answer', async t => {
  const p = await provider(t, body => {
    const chars = JSON.stringify(body).length;
    return chars > 8500
      ? { status: 400, payload: { error: { message: 'context_length_exceeded: maximum context length is 4000 tokens.' } } }
      : textReply('Recovered after condensation.');
  });
  const s = session();
  s.chatHistory = Array.from({ length: 8 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    content: `Earlier question ${index}: ${'Z'.repeat(2000)}`,
  }));
  const result = await answerQuestion(s, 'Finish the analysis.', p.config, event => p.events.push(event));
  assert.equal(result.answer, 'Recovered after condensation.');
  assert.ok(p.requests.length >= 2, 'request retried with condensed context');
  assert.ok(p.events.some(event => event.type === 'status' && /condensing older tool evidence/i.test(event.text)));
});

test('a still-overflowing minimal request reports an actionable context error', async t => {
  const p = await provider(t, () => ({
    status: 400,
    payload: { error: { message: 'context_length_exceeded: maximum context length is 100 tokens.' } },
  }));
  const s = session();
  await assert.rejects(answerQuestion(s, 'Answer this.', p.config), /context window is full.*REVA_LLM_CONTEXT_TOKENS/s);
  assert.ok(p.requests.length >= 3, 'both compaction levels were attempted before giving up');
});

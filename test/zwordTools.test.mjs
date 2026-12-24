import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-zword-tests-'));
const bin = path.join(root, 'bin');
fs.mkdirSync(bin);
const callsFile = path.join(root, 'calls.jsonl');
const stateFile = path.join(root, 'state.json');
const outputFile = path.join(root, 'output.json');
fs.writeFileSync(callsFile, '');
fs.writeFileSync(stateFile, '{}');
fs.writeFileSync(outputFile, JSON.stringify({ status: 'complete', analysis_status: 'partial', lines: [{ text: 'int main(void) { return 42; }', source: { address: '0x1000', bytes: 'b82a000000c3' } }] }));
fs.writeFileSync(path.join(bin, 'docker'), `#!/usr/bin/env node
const fs=require('node:fs'),args=process.argv.slice(2),state=JSON.parse(fs.readFileSync(process.env.ZWORD_TEST_STATE));
fs.appendFileSync(process.env.ZWORD_TEST_CALLS,JSON.stringify(args)+'\\n');
const save=()=>fs.writeFileSync(process.env.ZWORD_TEST_STATE,JSON.stringify(state));
if(args[0]==='container'&&args[1]==='inspect'){process.exit(state[args[2]]?0:1);}
if(args[0]==='inspect'){process.stdout.write('/workspace/input /workspace/work');}
if(args[0]==='run'){state[args[args.indexOf('--name')+1]]=true;save();}
if(args[0]==='rm'||(args[0]==='container'&&args[1]==='rm')){delete state[args.at(-1)];save();}
if(args[0]==='exec'&&args[2]==='/usr/local/bin/zword'){
  if(!state[args[1]]){process.stderr.write('No such container');process.exit(1);}
  process.stdout.write(fs.readFileSync(process.env.ZWORD_TEST_OUTPUT));
}
`);
fs.chmodSync(path.join(bin, 'docker'), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.REVA_DATA_DIR = path.join(root, 'data');
process.env.ZWORD_TEST_STATE = stateFile;
process.env.ZWORD_TEST_CALLS = callsFile;
process.env.ZWORD_TEST_OUTPUT = outputFile;
const { zwordArguments, formatZwordOutput, runZwordTool } = await import('../server/zwordTools.js');
const { ensureImages, removeZwordContainer } = await import('../server/container.js');
const { answerQuestion } = await import('../server/qa.js');
await ensureImages();
const calls = () => fs.readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
const session = id => ({ container: { sandbox: `reva-sbx-${id}`, volume: `reva-vol-${id}`, workVolume: `reva-work-${id}` }, analysis: { filename: 'sample', activeTarget: '/workspace/input/sample' }, chatHistory: [], availableTools: [{ name: 'decompile_function' }], mcp: { callTool: async () => ({ text: 'REA_FALLBACK_RESULT' }) } });

test('Zword accepts uploaded names with spaces and keeps user queries as positional arguments', () => {
  const args = zwordArguments('zword_decompile', { symbol: '--help' }, '/workspace/input/example binary');
  assert.deepEqual(args.slice(-3), ['--', '/workspace/input/example binary', '--help']);
  for (const target of ['/etc/passwd', '/workspace/input/../work/file', '/workspace/input/file\nname']) assert.throws(() => zwordArguments('zword_inspect', {}, target));
  for (const value of [-1, 1.5, '16', 33]) assert.throws(() => zwordArguments('zword_inspect', { limit: value }, '/workspace/input/sample'));
});

test('chat output preserves partial analysis and original bytes without token-coloring spans', () => {
  const data = { status: 'complete', analysis_status: 'partial', inferred: ['pseudocode'], lines: [{ text: 'return 42;', source: { bytes: 'b82a000000c3' }, tokens: Array(5000).fill([1, 2, 3]) }] };
  const result = JSON.parse(formatZwordOutput(JSON.stringify(data)));
  assert.equal(result.analysis_status, 'partial');
  assert.equal(result.lines[0].source.bytes, 'b82a000000c3');
  assert.equal(result.lines[0].text, 'return 42;');
  assert.equal(result.lines[0].tokens, undefined);
  const large = JSON.parse(formatZwordOutput(JSON.stringify({ status: 'partial', partial: ['reference_index'], strings: ['a'.repeat(30000)] })));
  assert.equal(large.status, 'partial');
  assert.deepEqual(large.partial, ['reference_index']);
  assert.equal(large.truncated, true);
});

test('repeated and concurrent session requests reuse one hardened worker', async () => {
  const s = session('reuse');
  try {
    const before = calls().length;
    const results = await Promise.all([runZwordTool(s, 'zword_decompile', { symbol: 'main' }, '/workspace/input/sample'), runZwordTool(s, 'zword_decompile', { symbol: 'helper' }, '/workspace/input/sample')]);
    assert.ok(results.every(r => r.ok));
    const commands = calls().slice(before);
    const starts = commands.filter(args => args[0] === 'run');
    assert.equal(starts.length, 1);
    assert.ok(starts[0].includes('--network=none'));
    assert.ok(starts[0].includes('--read-only'));
    assert.ok(starts[0].includes('--cap-drop=ALL'));
    assert.ok(starts[0].includes('reva-vol-reuse:/workspace/input:ro'));
    assert.equal(commands.filter(args => args[0] === 'exec' && args[2] === '/usr/local/bin/zword').length, 2);
  } finally { await removeZwordContainer(s.container); }
});

test('a deleted worker is recreated and removal clears its cached lifecycle state', async () => {
  const s = session('recovery');
  try {
    assert.equal((await runZwordTool(s, 'zword_inspect', {}, '/workspace/input/sample')).ok, true);
    fs.writeFileSync(stateFile, '{}');
    assert.equal((await runZwordTool(s, 'zword_inspect', {}, '/workspace/input/sample')).ok, true);
    await removeZwordContainer(s.container);
    assert.equal((await runZwordTool(s, 'zword_inspect', {}, '/workspace/input/sample')).ok, true);
    assert.equal(calls().filter(args => args[0] === 'run' && args.includes(s.container.zword)).length, 3);
  } finally { await removeZwordContainer(s.container); }
});

test('local answers default to REA and support explicit Zword with caveats and REA fallback', async () => {
  const s = session('local');
  const config = { provider: 'openai', baseUrl: 'http://127.0.0.1:9/v1', model: 'local-fixture', apiKey: '' };
  try {
    const defaultResult = await answerQuestion(s, 'decompile main', config);
    assert.deepEqual(defaultResult.toolCalls.map(t => t.tool), ['decompile_function']);
    const result = await answerQuestion(s, 'decompile main using Zword', config);
    assert.match(result.answer, /Zword pseudocode \(analysis: partial/);
    assert.match(result.answer, /return 42/);
    assert.equal(result.toolCalls[0].tool, 'zword_decompile');
    fs.writeFileSync(outputFile, JSON.stringify({ status: 'unsupported' }));
    const fallback = await answerQuestion(s, 'decompile helper using Zword', config);
    assert.match(fallback.answer, /REA_FALLBACK_RESULT/);
    assert.deepEqual(fallback.toolCalls.map(t => t.tool), ['zword_decompile', 'decompile_function']);
    const explicit = await answerQuestion(s, 'decompile main using REA', config);
    assert.deepEqual(explicit.toolCalls.map(t => t.tool), ['decompile_function']);
  } finally { await removeZwordContainer(s.container); }
});

test('provider tools and instructions prioritize REA and offer Zword only on request', async t => {
  let request;
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const part of req) text += part;
    const body = JSON.parse(text);
    const review = body.messages[0].content.startsWith('REVA_COMPLETION_REVIEW');
    if (!review) request = body;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: review ? JSON.stringify({ status: 'complete', reason: 'Fixture inspected.', next_action: '' }) : 'Ready' } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await answerQuestion(session('prompt'), 'Inspect the function', { provider: 'custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1` });
  assert.match(request.messages[0].content, /Prefer REA first/);
  assert.match(request.messages[0].content, /only when explicitly requested or as a fallback after REA fails/);
  assert.ok(!request.tools.some(tool => tool.function.name.startsWith('zword_')));
  assert.ok(request.tools.some(tool => tool.function.name === 'decompile_function'));
  await answerQuestion(session('explicit-prompt'), 'Inspect the function using Zword', { provider: 'custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1` });
  assert.ok(request.tools.some(tool => tool.function.name === 'zword_decompile'));
  assert.equal(request.tools[0].function.name, 'decompile_function');
});

test('Zword fallback appears after a REA failure, while an explicit REA request stays on REA', async t => {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const part of req) text += part;
    const body = JSON.parse(text);
    let message;
    if (body.messages[0].content.startsWith('REVA_COMPLETION_REVIEW')) {
      message = { content: JSON.stringify({ status: 'blocked', reason: 'Fixture REA failed.', next_action: 'Provide a supported fixture.' }) };
    } else {
      requests.push(body);
      message = body.messages.some(m => m.role === 'tool') ? { content: 'The fixture REA call failed.' }
        : { tool_calls: [{ id: 'rea_failure', type: 'function', function: { name: 'decompile_function', arguments: '{"symbol":"main"}' } }] };
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const config = { provider: 'custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
  for (const question of ['Inspect the function', 'Inspect the function using REA', 'Use REA instead of Zword', 'Inspect without Zword']) {
    const s = session('fallback-offer');
    s.mcp.callTool = async () => ({ isError: true, text: 'Unsupported fixture function' });
    await answerQuestion(s, question, config);
  }
  assert.equal(requests.length, 8);
  const hasZword = body => body.tools.some(tool => tool.function.name.startsWith('zword_'));
  assert.equal(hasZword(requests[0]), false);
  assert.equal(hasZword(requests[1]), true);
  assert.equal(hasZword(requests[2]), false);
  assert.equal(hasZword(requests[3]), false);
  assert.ok(requests.slice(4).every(body => !hasZword(body)));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-api-test-'));
process.env.REVA_DATA_DIR = dir;
const { app, sessions, jobManager, resolveAskModel } = await import('../server/index.js');
const { createSession, listUsers, addUser, setModelFallback } = await import('../server/auth.js');
const { addServer, listServers } = await import('../server/aiServers.js');
const { findRecord } = await import('../server/sessionStore.js');
const { preserveSessionFiles } = await import('../server/sessionFiles.js');
const admin = listUsers().find(u => u.role === 'admin');
const adminCookie = `reva_session=${createSession(admin.id)}; reva_csrf=test-csrf`;
const user = addUser({ username: 'api-test-user', password: 'test-only-password', role: 'user', policy: { mode: 'forced', model: 'primary', allowOwnKey: false } });
const userCookie = `reva_session=${createSession(user.id)}; reva_csrf=test-csrf`;
const modelUser = addUser({ username: 'api-model-user', password: 'test-only-password', role: 'user', policy: { mode: 'allowed', allowedModels: ['primary', 'secondary'], allowOwnKey: true } });
const modelUserCookie = `reva_session=${createSession(modelUser.id)}; reva_csrf=test-csrf`;
const forcedModelUser = addUser({ username: 'api-forced-model-user', password: 'test-only-password', role: 'user', policy: { mode: 'forced', model: 'primary', allowOwnKey: true } });
const forcedModelUserCookie = `reva_session=${createSession(forcedModelUser.id)}; reva_csrf=test-csrf`;
const listener = app.listen(0, '127.0.0.1');
await new Promise(resolve => listener.once('listening', resolve));
const base = `http://127.0.0.1:${listener.address().port}`;
async function api(url, method = 'GET', body, cookie = adminCookie) {
  const response = await fetch(base + url, { method, headers: { cookie, 'x-csrf-token': 'test-csrf', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
async function report(url, cookie = adminCookie) {
  const response = await fetch(base + url, { headers: { cookie } });
  return { status: response.status, contentType: response.headers.get('content-type'), body: await response.text() };
}
function fixture(id, ownerId = admin.id) {
  const value = { id, filename: 'fixture', ownerId, mcp: { close() {} }, availableTools: [], analysis: { filename: 'fixture', files: [] }, chatHistory: [] };
  sessions.set(id, value);
  return value;
}
let upstream;
const providerRequests = [];
test.after(async () => {
  await new Promise(resolve => listener.close(resolve));
  if (upstream) await new Promise(resolve => upstream.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Inspector reads bounded original bytes only from the owned file manifest', async () => {
  const session = fixture('inspect-upload');
  const url = `/api/sessions/${session.id}/inspect`;
  const relPath = 'examples/data.bin';
  const hostFilePath = path.join(dir, 'inspect-input');
  const data = Buffer.concat([Buffer.alloc(1024, 0x41), Buffer.from([0, 0x80, 0xff])]);
  fs.writeFileSync(hostFilePath, data);
  session.files = [{ relPath, path: `/workspace/input/${relPath}`, size: data.length }];
  session.recoveryFiles = await preserveSessionFiles(session.id, [{ relPath, hostFilePath }]);
  const request = { view: 'hex', relPath };
  assert.equal((await api(url, 'POST', request, userCookie)).status, 403);
  assert.equal((await fetch(base + url, { method: 'POST', headers: { cookie: adminCookie } })).status, 403);
  for (const change of [{ relPath: '../data.bin' }, { relPath: hostFilePath }, { offset: -1 }, { offset: 0.5 },
    { view: 'open_binary' }, { view: 'assembly', location: '' }, { view: 'pseudocode', location: ['main'] }]) {
    assert.equal((await api(url, 'POST', { ...request, ...change })).status, 400);
  }
  assert.equal((await api(url, 'POST', request)).body.hex, data.subarray(0, 1024).toString('hex'));
  assert.deepEqual((await api(url, 'POST', { ...request, offset: 1024 })).body,
    { view: 'hex', relPath, hex: '0080ff', size: 1027, offset: 1024 });
  assert.equal((await api(url, 'POST', { ...request, offset: 1027 })).status, 416);
  session.files = [];
  assert.equal((await api(url, 'POST', request)).status, 400);
});

test('workspace revisions isolate accounts and reject stale, foreign and untrusted updates', async () => {
  const session = fixture('workspace-sync', user.id);
  const url = `/api/sessions/${session.id}/workspace`;
  const state = { files: [], history: [], bookmarks: [{ file: 'fixture', line: 5, view: 'assembly', note: 'test note' }] };
  const { workspaceFor } = await import('../server/sessionStore.js');
  const put = (cookie, revision = 0) => api(url, 'PUT', { state, revision }, cookie);
  assert.equal((await put(modelUserCookie)).status, 403);
  assert.equal((await fetch(base + url, { method: 'PUT', headers: { cookie: userCookie } })).status, 403);
  assert.equal((await put(userCookie)).body.revision, 1);
  assert.equal((await put(userCookie)).status, 409);
  assert.deepEqual(workspaceFor(session.id, user.id).state, state);
  assert.equal(workspaceFor(session.id, admin.id).revision, 0);
  assert.equal((await put(adminCookie)).status, 200);
  state.bookmarks[0].file = 'other';
  assert.equal((await put(userCookie, 1)).status, 400);
});

test('Inspector assistance requires an owned file, CSRF and bounded input', async () => {
  const session = fixture('inspect-assist');
  const url = `/api/sessions/${session.id}/inspect/assist`;
  const body = { relPath: 'fixture', action: 'rename', source: 'void helper(void) {}' };
  assert.equal((await api(url, 'POST', body, userCookie)).status, 403);
  assert.equal((await fetch(base + url, { method: 'POST', headers: { cookie: adminCookie } })).status, 403);
  for (const change of [{ action: '__proto__' }, { relPath: '../fixture' }, { source: 'x'.repeat(24001) }, { action: 'feature' }]) {
    assert.equal((await api(url, 'POST', { ...body, ...change })).status, 400);
  }
  assert.deepEqual(session.chatHistory, []);
});

test('goals persist per conversation and enforce ownership, validation, CSRF and busy state', async () => {
  const s = fixture('goals-test');
  const url = '/api/sessions/goals-test/goals';
  assert.equal((await api(url, 'PATCH', { action: 'add', text: 'Find the key' }, userCookie)).status, 403);
  const noCsrf = await fetch(base + url, { method: 'PATCH', headers: { cookie: adminCookie, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'add', text: 'Unprotected' }) });
  assert.equal(noCsrf.status, 403);
  assert.equal((await api(url, 'PATCH', { action: 'add', text: ' ' })).status, 400);
  assert.equal((await api(url, 'PATCH', { action: 'add', text: 'x'.repeat(501) })).status, 400);
  const added = await api(url, 'PATCH', { action: 'add', text: '  Find the key  ' });
  assert.equal(added.status, 200);
  const goal = added.body.goals[0];
  assert.equal(goal.text, 'Find the key');
  assert.equal(goal.done, false);
  assert.deepEqual(findRecord(s.id).goals, added.body.goals);
  assert.deepEqual((await api('/api/sessions/goals-test')).body.goals, added.body.goals);
  assert.equal(fixture('other-goals-test').goals, undefined);
  s.busy = true;
  assert.equal((await api(url, 'PATCH', { action: 'remove', id: goal.id })).status, 409);
  s.busy = false;
  const checked = await api(url, 'PATCH', { action: 'check', id: goal.id, done: true });
  assert.equal(checked.status, 400);
  assert.match(checked.body.error, /Only REVA/);
  assert.equal(s.goals[0].done, false);
  Object.assign(s.goals[0], { done: true, completedBy: 'model' });
  const edited = await api(url, 'PATCH', { action: 'edit', id: goal.id, text: 'Verify the key' });
  assert.equal(edited.body.goals[0].done, false);
  assert.equal(edited.body.goals[0].completedBy, undefined);
  assert.equal((await api(url, 'PATCH', { action: 'remove', id: goal.id })).body.goals.length, 0);
  assert.deepEqual(findRecord(s.id).goals, []);
});

test('real HTTP jobs preserve metadata, SSE IDs, versions, evidence, findings and ownership', async () => {
  let requestCount = 0;
  upstream = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'personal-model' }, { id: 'another-personal-model' }] }));
      return;
    }
    let data = ''; for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    if (body.messages[0]?.content.startsWith('REVA_COMPLETION_REVIEW')) {
      const goals = JSON.parse(body.messages.at(-1).content).activeGoals || [];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ status: 'complete', reason: 'The fixture evidence supports the answer.', next_action: '',
        goal_checks: goals.map(goal => ({ id: goal.id, status: 'complete', reason: 'PERSISTED_PROOF verifies this result.' })) }) } }] }));
      return;
    }
    providerRequests.push(body);
    requestCount++;
    let message;
    if (body.messages.some(m => m.content === 'ping')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
      return;
    }
    if (body.messages.some(m => m.content === 'policy-check')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: null } }] }));
      return;
    }
    if (!body.messages.some(m => m.role === 'tool')) message = { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'fixture_tool', arguments: '{}' } }] };
    else message = { content: `Answer ${requestCount} ${body.messages.find(m => m.role === 'tool').content.match(/\[evidence:[^\]]+\]/)[0]}` };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ usage: { total_tokens: 10 }, choices: [{ message }] }));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const config = { provider: 'custom', model: 'primary', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, apiKey: '' };
  const s = fixture('http-test');
  await api('/api/sessions/http-test/goals', 'PATCH', { action: 'add', text: 'Explain the verified fixture result' });
  s.availableTools = [{ name: 'fixture_tool' }];
  s.mcp.callTool = async () => ({ text: 'PERSISTED_PROOF' });
  const started = await api('/api/sessions/http-test/ask/async', 'POST', { question: 'Explain', llmConfig: config });
  assert.equal(started.status, 202);
  const job = jobManager.get(s, started.body.jobId);
  await job.done;
  const result = await api(`/api/sessions/http-test/jobs/${job.id}`);
  assert.equal(result.body.status, 'done');
  assert.equal(result.body.model, 'primary');
  assert.equal(result.body.completion.status, 'complete');
  assert.equal(result.body.message.completion.status, 'complete');
  assert.equal(findRecord(s.id).goals[0].done, true);
  assert.equal(findRecord(s.id).goals[0].completedBy, 'model');
  assert.match((await api('/api/sessions/http-test')).body.goals[0].completionReason, /PERSISTED_PROOF/);
  assert.equal(result.body.usage.total_tokens, 20);
  assert.ok(result.body.events.every(e => e.id && e.at));
  const stream = await fetch(base + `/api/sessions/http-test/jobs/${job.id}/stream`, { headers: { cookie: adminCookie } });
  const streamText = await stream.text();
  assert.match(streamText, /event: snapshot/);
  assert.match(streamText, /event: final/);
  const id = result.body.evidence[0].id;
  assert.equal((await api(`/api/sessions/http-test/evidence/${id}`)).body.text, 'PERSISTED_PROOF');
  assert.equal((await api(`/api/sessions/http-test/evidence/${id}`, 'GET', undefined, userCookie)).status, 403);
  const finding = await api('/api/sessions/http-test/findings', 'POST', { text: 'Retain this evidence', evidenceId: id, status: 'verified' });
  assert.equal(finding.status, 201);
  assert.equal(findRecord(s.id).findings[0].status, 'verified');
  const regen = await api('/api/sessions/http-test/regenerate', 'POST', { messageIndex: 1, llmConfig: config });
  assert.equal(s.chatHistory[1].content, result.body.answer, 'old answer remains during regeneration');
  await jobManager.get(s, regen.body.jobId).done;
  assert.equal(s.chatHistory.length, 2);
  assert.equal(s.chatHistory[1].versions.length, 2);
  const selected = await api('/api/sessions/http-test/answers/1/version', 'PATCH', { version: 0 });
  assert.equal(selected.body.chatHistory[1].content, result.body.answer);
  assert.equal((await api(`/api/sessions/http-test/evidence/${id}`)).status, 200);
  assert.equal((await api(`/api/sessions/http-test/findings/${finding.body.finding.id}`, 'DELETE')).body.findings.length, 0);
  const edited = s.chatHistory.map(m => ({ ...m, model: 'forged-client-model', usage: { total_tokens: 999999 } }));
  edited[0].content = 'Edited question';
  const saved = await api('/api/sessions/http-test/messages', 'PATCH', { chatHistory: edited });
  assert.equal(saved.body.chatHistory[1].model, 'primary');
  assert.equal(saved.body.chatHistory[1].usage.total_tokens, 20);
  edited[1].content = 'User-authored correction';
  const correction = await api('/api/sessions/http-test/messages', 'PATCH', { chatHistory: edited });
  assert.equal(correction.body.chatHistory[1].mode, 'user-edit');
  assert.equal(correction.body.chatHistory[1].model, undefined);
  assert.ok(correction.body.chatHistory[1].versions.some(v => v.evidence?.some(e => e.id === id)));
});

test('editing a previous user question regenerates from that point and replaces later turns', async () => {
  const s = fixture('edit-question-test');
  s.availableTools = [{ name: 'fixture_tool' }];
  s.mcp.callTool = async () => ({ text: 'EDIT_EVIDENCE' });
  s.chatHistory = [
    { role: 'user', content: 'Original question' },
    { role: 'assistant', content: 'Original answer', model: 'primary' },
    { role: 'user', content: 'Later question' },
    { role: 'assistant', content: 'Later answer', model: 'primary' },
  ];
  const started = await api('/api/sessions/edit-question-test/edit-question/async', 'POST', {
    messageIndex: 0,
    question: 'Edited question',
    llmConfig: { provider: 'custom', model: 'primary', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1` },
  });
  assert.equal(started.status, 202);
  await jobManager.get(s, started.body.jobId).done;
  assert.equal(s.chatHistory[0].content, 'Edited question');
  assert.equal(s.chatHistory[1].model, 'primary');
  assert.equal(s.chatHistory.length, 2);
  assert.ok(s.chatHistory[1].content.includes('Answer'));
});

test('regular users can choose assigned models and save/use their own provider without admin access', async () => {
  const modelConfig = await api('/api/llm/config', 'GET', undefined, modelUserCookie);
  assert.equal(modelConfig.status, 200);
  assert.deepEqual(modelConfig.body.allowedModels, ['primary', 'secondary']);
  assert.equal(modelConfig.body.canUseOwnKey, true);
  assert.equal((await api('/api/admin/ai-servers', 'GET', undefined, modelUserCookie)).status, 403);

  const account = await api('/api/account/llm', 'GET', undefined, modelUserCookie);
  assert.equal(account.status, 200);
  assert.equal(account.body.allowed, true);
  const profile = {
    provider: 'custom',
    baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`,
    model: 'personal-model',
    apiKey: 'personal-secret',
  };
  // This local fixture is an administrator-approved personal provider origin.
  process.env.REVA_PERSONAL_LLM_ALLOWED_ORIGINS = new URL(profile.baseUrl).origin;
  const saved = await api('/api/account/llm', 'PUT', profile, modelUserCookie);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.profile.hasKey, true);
  assert.equal(saved.body.profile.apiKey, undefined, 'the API key is never returned after save');
  const reloaded = await api('/api/account/llm', 'GET', undefined, modelUserCookie);
  assert.equal(reloaded.body.profile.model, 'personal-model');
  assert.equal(reloaded.body.profile.apiKey, undefined, 'the stored API key remains private');

  const models = await api('/api/account/llm/models', 'POST', { ...profile, model: '' }, modelUserCookie);
  assert.equal(models.status, 200);
  assert.deepEqual(models.body.models, ['another-personal-model', 'personal-model']);
  const tested = await api('/api/account/llm/test', 'POST', profile, modelUserCookie);
  assert.equal(tested.status, 200);
  assert.equal(tested.body.model, 'personal-model');

  const s = fixture('personal-provider-test', modelUser.id);
  s.availableTools = [{ name: 'fixture_tool' }];
  s.mcp.callTool = async () => ({ text: 'personal provider evidence' });
  const started = await api(`/api/sessions/${s.id}/ask/async`, 'POST', { question: 'Use my provider', llmConfig: { usePersonalProvider: true } }, modelUserCookie);
  assert.equal(started.status, 202);
  await jobManager.get(s, started.body.jobId).done;
  const result = await api(`/api/sessions/${s.id}/jobs/${started.body.jobId}`, 'GET', undefined, modelUserCookie);
  assert.equal(result.body.model, 'personal-model');
  assert.ok(providerRequests.some(request => request.model === 'personal-model'), 'the selected personal model reaches the provider');
  assert.equal((await api('/api/admin/settings', 'GET', undefined, modelUserCookie)).status, 403);
});

test('a forced policy still uses a personal provider when own-key access is allowed', async () => {
  const profile = {
    provider: 'custom',
    baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`,
    model: 'personal-model',
    apiKey: 'personal-secret',
  };
  process.env.REVA_PERSONAL_LLM_ALLOWED_ORIGINS = new URL(profile.baseUrl).origin;
  const config = await api('/api/llm/config', 'GET', undefined, forcedModelUserCookie);
  assert.equal(config.body.model, 'primary');
  assert.equal(config.body.locked, true);
  assert.equal(config.body.canUseOwnKey, true);
  const { effectiveModelFor } = await import('../server/auth.js');
  assert.equal(
    effectiveModelFor(forcedModelUser, { usePersonalProvider: true }, { model: 'base-model' }).model,
    'primary',
    'usePersonalProvider without a personal endpoint cannot bypass a forced policy',
  );
  assert.equal((await api('/api/account/llm', 'PUT', profile, forcedModelUserCookie)).status, 200);

  const s = fixture('forced-personal-provider-test', forcedModelUser.id);
  s.availableTools = [{ name: 'fixture_tool' }];
  s.mcp.callTool = async () => ({ text: 'forced personal evidence' });
  const before = providerRequests.length;
  const started = await api(`/api/sessions/${s.id}/ask/async`, 'POST', { question: 'Use my provider despite forced policy', llmConfig: { usePersonalProvider: true } }, forcedModelUserCookie);
  assert.equal(started.status, 202);
  await jobManager.get(s, started.body.jobId).done;
  const result = await api(`/api/sessions/${s.id}/jobs/${started.body.jobId}`, 'GET', undefined, forcedModelUserCookie);
  assert.equal(result.body.model, 'personal-model');
  assert.ok(providerRequests.slice(before).some(request => request.model === 'personal-model'), 'the personal model reaches the provider even under a forced policy');
  assert.ok(!providerRequests.slice(before).some(request => request.model === 'primary'), 'the forced model must not be sent to the personal endpoint');
});

test('model selection routes probes and chat to the stored Responses server', async t => {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    requests.push({ url: req.url, authorization: req.headers.authorization, body });
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models') {
      return res.end(JSON.stringify({ data: [{ id: 'responses-fixture' }] }));
    }
    if (req.url !== '/v1/responses') {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: { message: 'Use /v1/responses' } }));
    }
    return res.end(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'output_text', text: body.instructions?.startsWith('REVA_COMPLETION_REVIEW')
        ? JSON.stringify({ status: 'complete', reason: 'The fixture request has been answered.', next_action: '' }) : 'Responses fixture answer' }] }],
    }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const saved = await api('/api/admin/ai-servers', 'POST', {
    name: 'Responses fixture',
    provider: 'fixture',
    apiMode: 'responses',
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    apiKey: 'fixture-key',
    defaultModel: 'responses-fixture',
  });
  assert.equal(saved.status, 201);
  assert.notEqual(saved.body.server.apiKey, 'fixture-key');
  assert.equal(saved.body.server.active, false);
  const selection = { model: 'responses-fixture' };
  const models = await api('/api/llm/models', 'POST', selection);
  assert.equal(models.status, 200);
  assert.deepEqual(models.body.models, ['responses-fixture']);
  for (const probe of [selection, { serverId: saved.body.server.id }]) {
    const tested = await api('/api/llm/test', 'POST', probe);
    assert.equal(tested.status, 200);
    assert.equal(tested.body.reply, 'Responses fixture answer');
  }

  const s = fixture('responses-chat-test');
  const started = await api('/api/sessions/responses-chat-test/ask/async', 'POST', {
    question: 'Reply using the selected model.',
    llmConfig: selection,
  });
  assert.equal(started.status, 202);
  await jobManager.get(s, started.body.jobId).done;
  const result = await api('/api/sessions/responses-chat-test/jobs/' + started.body.jobId);
  assert.equal(result.body.answer, 'Responses fixture answer');
  assert.equal(result.body.model, 'responses-fixture');
  assert.deepEqual(requests.map(request => request.url), ['/v1/models', '/v1/responses', '/v1/responses', '/v1/responses', '/v1/responses']);
  assert.ok(requests.every(request => request.authorization === 'Bearer fixture-key'));
  assert.ok(requests.slice(1).every(({ body }) =>
    body.model === 'responses-fixture' && body.instructions && Array.isArray(body.input) && !body.messages
  ));
});

test('an admin request with a removed model falls back to the active server default', async () => {
  const previousActive = listServers().find((item) => item.active) || null;
  const created = await api('/api/admin/ai-servers', 'POST', {
    name: 'Self-heal fixture',
    provider: 'custom',
    baseUrl: 'https://self-heal.invalid/v1',
    defaultModel: 'healed-default',
    models: ['healed-default'],
    active: true,
  });
  assert.equal(created.status, 201);
  const serverId = created.body.server.id;
  try {
    const removed = resolveAskModel(admin, { model: 'removed-model' });
    assert.equal(removed.config.model, 'healed-default');
    assert.equal(removed.config.baseUrl, 'https://self-heal.invalid/v1');

    const known = resolveAskModel(admin, { model: 'healed-default' });
    assert.equal(known.config.model, 'healed-default');
  } finally {
    assert.equal((await api(`/api/admin/ai-servers/${serverId}`, 'DELETE')).status, 200);
    if (previousActive) {
      assert.equal((await api(`/api/admin/ai-servers/${previousActive.id}/activate`, 'POST')).status, 200);
    }
  }
});

test('a stored Responses server sends its configured User-Agent and REVA is the default when unset', async t => {
  const agents = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    agents.push(req.headers['user-agent']);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models') {
      return res.end(JSON.stringify({ data: [{ id: 'ua-fixture' }] }));
    }
    if (req.url !== '/v1/responses') {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: { message: 'Use /v1/responses' } }));
    }
    return res.end(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'output_text', text: body.instructions?.startsWith('REVA_COMPLETION_REVIEW')
        ? JSON.stringify({ status: 'complete', reason: 'The fixture request has been answered.', next_action: '' }) : 'UA fixture ok' }] }],
    }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const saved = await api('/api/admin/ai-servers', 'POST', {
    name: 'UA fixture',
    provider: 'fixture',
    apiMode: 'responses',
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    apiKey: 'ua-key',
    defaultModel: 'ua-fixture',
    userAgent: 'opencode/latest/2.5.1/cli',
  });
  assert.equal(saved.status, 201);
  assert.equal(saved.body.server.userAgent, 'opencode/latest/2.5.1/cli');
  const tested = await api('/api/llm/test', 'POST', { serverId: saved.body.server.id });
  assert.equal(tested.status, 200);
  assert.ok(agents.length > 0);
  assert.ok(agents.every(a => a === 'opencode/latest/2.5.1/cli'));

  // The web UI sends its own baseUrl/apiKey from localStorage (no serverId).
  // That path must still inherit the stored server's User-Agent.
  agents.length = 0;
  const clientConfigTest = await api('/api/llm/test', 'POST', {
    provider: 'fixture',
    apiMode: 'responses',
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    apiKey: 'ua-key',
    model: 'ua-fixture',
  });
  assert.equal(clientConfigTest.status, 200);
  assert.ok(agents.length > 0);
  assert.ok(agents.every(a => a === 'opencode/latest/2.5.1/cli'));

  const plain = await api('/api/admin/ai-servers', 'POST', {
    name: 'Plain fixture',
    provider: 'fixture',
    apiMode: 'responses',
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    apiKey: 'plain-key',
    defaultModel: 'plain-fixture',
  });
  assert.equal(plain.status, 201);
  assert.equal(plain.body.server.userAgent, '');
  agents.length = 0;
  const plainTested = await api('/api/llm/test', 'POST', { serverId: plain.body.server.id });
  assert.equal(plainTested.status, 200);
  assert.ok(agents.length > 0);
  assert.ok(agents.every(a => a === 'REVA'));
});

test('HTTP session deletion cancels a request and never resurrects the session', async () => {
  let resolve;
  const s = fixture('delete-test');
  s.availableTools = [{ name: 'fixture_tool' }];
  s.mcp.callTool = () => new Promise(done => { resolve = done; });
  const port = upstream.address().port;
  const start = await api('/api/sessions/delete-test/ask/async', 'POST', { question: 'q', llmConfig: { provider: 'custom', model: 'primary', baseUrl: `http://127.0.0.1:${port}/v1` } });
  const job = jobManager.get(s, start.body.jobId);
  // Wait for a meaningful milestone instead of a timed sleep.
  if (!resolve) await new Promise(done => {
    const listener = message => { if (message.type === 'log' && message.event.type === 'tool') { queueMicrotask(done); job.listeners.delete(listener); } };
    job.listeners.add(listener);
  });
  assert.equal((await api('/api/sessions/delete-test')).body.activeJobId, job.id);
  assert.equal((await api('/api/sessions/delete-test/ask', 'POST', { question: 'concurrent' })).status, 409);
  assert.equal((await api('/api/sessions/delete-test/stop', 'POST')).status, 409);
  assert.equal((await api('/api/sessions/delete-test/tool', 'POST', { tool: 'fixture_tool' })).status, 409);
  const response = await api('/api/sessions/delete-test', 'DELETE');
  assert.equal(response.status, 200);
  resolve({ text: 'Too late' });
  await job.done;
  assert.equal(s.chatHistory.length, 0);
  assert.equal(findRecord(s.id), null);
  assert.equal((await api('/api/sessions/delete-test')).status, 404);
});

test('forced user model policy prevents switching to an admin fallback model', async () => {
  const s = fixture('policy-test', user.id);
  addServer({ name: 'test-fallback', provider: 'custom', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, models: ['admin-only'], defaultModel: 'admin-only' });
  setModelFallback({ enabled: true, models: ['admin-only'] });
  addServer({ name: 'test-primary', provider: 'custom', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, models: ['primary'], defaultModel: 'primary' });
  // A forced user cannot escape its model policy through the fallback chain.
  const { effectiveModelFor } = await import('../server/auth.js');
  const restricted = effectiveModelFor(user, { model: 'admin-only', apiMode: 'responses', provider: 'attacker' }, {});
  assert.equal(restricted.model, 'primary');
  assert.equal(restricted.config.apiMode, undefined);
  assert.equal(restricted.config.provider, undefined);
  const before = providerRequests.length;
  const started = await api('/api/sessions/policy-test/ask/async', 'POST', { question: 'policy-check' }, userCookie);
  await jobManager.get(s, started.body.jobId).done;
  assert.deepEqual(providerRequests.slice(before).map(r => r.model), ['primary', 'primary']);
  assert.equal((await api('/api/sessions/policy-test/findings', 'POST', { text: 'Hypothesis' }, userCookie)).status, 201);
  assert.equal((await api('/api/account/llm', 'GET', undefined, userCookie)).body.allowed, false);
  assert.equal((await api('/api/account/llm', 'PUT', { provider: 'custom', baseUrl: 'https://provider.example/v1', model: 'other' }, userCookie)).status, 403);
  assert.equal((await api('/api/admin/settings', 'GET', undefined, userCookie)).status, 403);
});

test('findings accept bounded structured metadata and preserve legacy defaults', async () => {
  const s = fixture('structured-findings-test', user.id);
  const legacy = await api(`/api/sessions/${s.id}/findings`, 'POST', { text: 'Legacy finding' }, userCookie);
  assert.equal(legacy.status, 201);
  assert.equal(legacy.body.finding.status, 'hypothesis');
  assert.equal(legacy.body.finding.evidenceId, '');
  assert.equal(legacy.body.finding.severity, undefined);

  const structured = await api(`/api/sessions/${s.id}/findings`, 'POST', {
    text: 'Potential injection', severity: 'high', confidence: 92.5,
    location: 'src/api.js:42', reproduction: 'Send a harmless test payload.', cwe: 'cwe-79',
    techniques: ['T1059.001', 'T1059', 't1059'],
  }, userCookie);
  assert.equal(structured.status, 201);
  assert.deepEqual(
    Object.fromEntries(['severity', 'confidence', 'location', 'reproduction', 'cwe', 'techniques'].map(key => [key, structured.body.finding[key]])),
    { severity: 'high', confidence: 92.5, location: 'src/api.js:42', reproduction: 'Send a harmless test payload.', cwe: 'CWE-79', techniques: ['T1059', 'T1059.001'] },
  );
  const commaSeparated = await api(`/api/sessions/${s.id}/findings`, 'POST', {
    text: 'Comma-separated techniques', techniques: 'T1220, T1059.003',
  }, userCookie);
  assert.equal(commaSeparated.status, 201);
  assert.deepEqual(commaSeparated.body.finding.techniques, ['T1059.003', 'T1220']);

  // Technique IDs already written by the analyst or the model are trusted as-is.
  const extracted = await api(`/api/sessions/${s.id}/findings`, 'POST', {
    text: 'PowerShell downloader (T1059.001) contacts 10.0.0.9.', severity: 'high',
  }, userCookie);
  assert.equal(extracted.status, 201);
  assert.deepEqual(extracted.body.finding.techniques, ['T1059.001']);

  const boundary = await api(`/api/sessions/${s.id}/findings`, 'POST', {
    text: 'Boundary values', severity: 'unknown', confidence: 0,
    location: 'l'.repeat(200), reproduction: 'r'.repeat(4000), cwe: 'CWE-123456',
  }, userCookie);
  assert.equal(boundary.status, 201);
  assert.equal(boundary.body.finding.location.length, 200);
  assert.equal(boundary.body.finding.reproduction.length, 4000);

  for (const invalid of [
    { severity: 'blocker' }, { confidence: -1 }, { confidence: 100.1 }, { confidence: '80' },
    { location: 'l'.repeat(201) }, { reproduction: 'r'.repeat(4001) },
    { cwe: 'CWE-0' }, { cwe: '79' }, { cwe: 'CWE-1234567' },
    { techniques: 'T12' }, { techniques: ['X1059'] }, { techniques: [42] },
    { techniques: Array.from({ length: 21 }, (_, i) => `T${String(i).padStart(4, '0')}`) },
  ]) {
    const response = await api(`/api/sessions/${s.id}/findings`, 'POST', { text: 'Invalid metadata', ...invalid }, userCookie);
    assert.equal(response.status, 400, JSON.stringify(invalid));
  }
  assert.equal(s.findings.length, 5, 'invalid metadata is rejected without saving a finding');
});

test('findings mapping endpoint is a no-op when every finding is already tagged', async () => {
  const s = fixture('findings-map-test', user.id);
  s.findings = [{ id: 'finding-1', text: 'Already tagged', evidenceId: '', status: 'hypothesis', createdAt: null, techniques: ['T1059'] }];
  const response = await api(`/api/sessions/${s.id}/findings/map`, 'POST', {}, userCookie);
  assert.equal(response.status, 200);
  assert.equal(response.body.mapped, 0);
  assert.equal(response.body.pending, 0);
  assert.deepEqual(response.body.findings[0].techniques, ['T1059']);
});

test('findings map automatically on save and through the bulk endpoint', async t => {
  const requests = [];
  let fail = false;
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const input = JSON.parse(body.messages.at(-1).content);
    requests.push(input);
    if (fail) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'fixture unavailable' } }));
      return;
    }
    const content = input.finding.text.includes('Legacy downloader')
      ? '```json\n{"techniques":["t1059.001","T1059","T9999","T1059.001"],"rationale":"Fixture mapping."}\n```'
      : '{"techniques":["T1027"],"rationale":"Fixture mapping."}';
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const llmConfig = { provider: 'custom', model: 'map-fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: '' };
  const s = fixture('findings-map-auto-test');
  s.chatHistory = [{ role: 'assistant', evidence: [{ id: 'evidence-map', tool: 'decompile_function', text: 'EVIDENCE_FOR_MAPPING' }] }];
  const saved = await api(`/api/sessions/${s.id}/findings`, 'POST', {
    text: 'Obfuscated payload', evidenceId: 'evidence-map', llmConfig,
  });
  assert.equal(saved.status, 201);
  assert.deepEqual(saved.body.finding.techniques, ['T1027']);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].finding.text, 'Obfuscated payload');
  assert.equal(requests[0].evidence.excerpt, 'EVIDENCE_FOR_MAPPING');
  assert.match(requests[0].catalogue, /T1059\.001/);
  const trusted = await api(`/api/sessions/${s.id}/findings`, 'POST', {
    text: 'PowerShell loader (T1059.001)', llmConfig,
  });
  assert.equal(trusted.status, 201);
  assert.deepEqual(trusted.body.finding.techniques, ['T1059.001']);
  assert.equal(requests.length, 1, 'trusted IDs in finding text avoid a provider call');
  s.findings.push({ id: 'legacy-unmapped', text: 'Legacy downloader', evidenceId: '', status: 'hypothesis', createdAt: new Date().toISOString() });
  const mapped = await api(`/api/sessions/${s.id}/findings/map`, 'POST', { llmConfig });
  assert.equal(mapped.status, 200);
  assert.equal(mapped.body.mapped, 1);
  assert.equal(mapped.body.pending, 1);
  assert.equal(mapped.body.error, null);
  assert.deepEqual(s.findings.find(finding => finding.id === 'legacy-unmapped').techniques, ['T1059.001', 'T1059']);
  fail = true;
  const savedAfterFailure = await api(`/api/sessions/${s.id}/findings`, 'POST', {
    text: 'Provider failure does not block saving', llmConfig,
  });
  assert.equal(savedAfterFailure.status, 201);
  assert.equal(savedAfterFailure.body.finding.techniques, undefined);
  const failed = await api(`/api/sessions/${s.id}/findings/map`, 'POST', { llmConfig });
  assert.equal(failed.status, 200);
  assert.equal(failed.body.mapped, 0);
  assert.match(failed.body.error, /fixture unavailable|503|Failed/i);
  assert.equal(s.findings.at(-1).techniques, undefined);
});
test('chat requests to map to MITRE tag findings and persist answer mappings before completion', async t => {
  let mapCalls = 0;
  let reviewCalls = 0;
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const system = String(body.messages?.[0]?.content || '');
    res.writeHead(200, { 'content-type': 'application/json' });
    if (system.startsWith('REVA_INSPECTOR.')) {
      mapCalls += 1;
      res.end(JSON.stringify({ choices: [{ message: { content: '{"techniques":["T1027"],"rationale":"Fixture mapping."}' } }] }));
      return;
    }
    if (system.startsWith('REVA_COMPLETION_REVIEW')) {
      reviewCalls += 1;
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
        status: 'complete', reason: 'The mapping answer fits the request.', next_action: '', goal_checks: [],
      }) } }] }));
      return;
    }
    res.end(JSON.stringify({ usage: { total_tokens: 12 }, choices: [{ message: { content: [
      '## MITRE ATT&CK Mapping',
      '| Technique | ID | Evidence | Confidence |',
      '| --- | --- | --- | --- |',
      '| **Obfuscation** | T1027 | encoded payload | High |',
      '| **Process Discovery** | T1057 | reads /proc | High |',
      '| **Ingress Tool Transfer** | T1105 | dropped — payload names only | Low |',
    ].join('\n') } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const llmConfig = { provider: 'custom', model: 'chat-map-fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: '' };
  const s = fixture('chat-mitre-map-test');
  s.findings = [{ id: 'saved-chat-finding', text: 'Obfuscated payload', evidenceId: '', status: 'hypothesis', createdAt: new Date().toISOString() }];
  const started = await api(`/api/sessions/${s.id}/ask/async`, 'POST', { question: 'map to mitre', llmConfig });
  assert.equal(started.status, 202);
  const job = jobManager.get(s, started.body.jobId);
  await job.done;
  const result = await api(`/api/sessions/${s.id}/jobs/${job.id}`);
  assert.equal(result.body.status, 'done', result.body.error);
  assert.deepEqual(result.body.mitreMapping, { mapped: 1, added: 1, pending: 0, error: null });
  assert.equal(mapCalls, 1);
  assert.equal(reviewCalls, 1);
  const saved = findRecord(s.id).findings;
  assert.equal(saved.length, 2);
  assert.deepEqual(saved[0].techniques, ['T1027'], 'the existing finding is tagged');
  assert.deepEqual(saved[1].techniques, ['T1057'], 'the answer row not already covered is saved');
  assert.equal(saved[1].text, 'Process Discovery — reads /proc');
  assert.equal(saved[1].status, 'hypothesis');
  const statuses = result.body.events.filter(event => event.type === 'status').map(event => event.text);
  assert.ok(statuses.includes('Mapped 2 findings to MITRE ATT&CK (saved 1 finding, tagged 1 existing finding)'), JSON.stringify(statuses));
  assert.equal(statuses.at(-1), 'Answer ready');
  const session = await api(`/api/sessions/${s.id}`);
  assert.deepEqual(session.body.findings.map(finding => finding.techniques), [['T1027'], ['T1057']]);
});
test('findings exports produce JSON, Markdown and SARIF without evidence contents and enforce session ownership', async () => {
  const s = fixture('findings-export-test', user.id);
  s.findings = [{
    id: 'finding-1', text: 'A possible exposed credential', evidenceId: 'evidence-1', status: 'verified',
    severity: 'critical', confidence: 99, location: 'config.js:3', reproduction: 'Use a test-only credential.', cwe: 'CWE-798',
    techniques: ['T1552.001'],
  }];
  s.chatHistory = [{ role: 'assistant', evidence: [{ id: 'evidence-1', text: 'RAW_EVIDENCE_SECRET_DO_NOT_EXPORT' }] }];

  assert.equal((await report(`/api/sessions/${s.id}/findings/export`, userCookie)).status, 200);
  assert.equal((await report(`/api/sessions/${s.id}/findings/export?format=json`, adminCookie)).status, 200);
  assert.equal((await report(`/api/sessions/${s.id}/findings/export?format=markdown`, userCookie)).status, 200);
  assert.equal((await report(`/api/sessions/${s.id}/findings/export?format=sarif`, userCookie)).status, 200);
  const json = await report(`/api/sessions/${s.id}/findings/export?format=json`, userCookie);
  const jsonReport = JSON.parse(json.body);
  assert.equal(json.contentType, 'application/json; charset=utf-8');
  assert.equal(jsonReport.findings[0].evidenceId, 'evidence-1');
  assert.equal(jsonReport.findings[0].status, 'verified');
  assert.equal(json.body.includes('RAW_EVIDENCE_SECRET_DO_NOT_EXPORT'), false);

  const markdown = await report(`/api/sessions/${s.id}/findings/export?format=markdown`, userCookie);
  assert.match(markdown.contentType, /^text\/markdown/);
  assert.match(markdown.body, /Evidence reference: evidence-1/);
  assert.match(markdown.body, /A possible exposed credential/);
  assert.match(markdown.body, /- ATT&CK: T1552\.001/);
  assert.equal(markdown.body.includes('RAW_EVIDENCE_SECRET_DO_NOT_EXPORT'), false);

  const sarifResponse = await report(`/api/sessions/${s.id}/findings/export?format=sarif`, userCookie);
  assert.match(sarifResponse.contentType, /^application\/sarif\+json/);
  const sarif = JSON.parse(sarifResponse.body);
  assert.equal(sarif.version, '2.1.0');
  assert.equal(sarif.runs[0].results[0].level, 'error');
  assert.equal(sarif.runs[0].results[0].ruleId, 'CWE-798');
  assert.equal(sarif.runs[0].results[0].properties.evidenceId, 'evidence-1');
  assert.deepEqual(sarif.runs[0].results[0].properties.techniques, ['T1552.001']);
  assert.equal(sarifResponse.body.includes('RAW_EVIDENCE_SECRET_DO_NOT_EXPORT'), false);

  assert.equal((await report(`/api/sessions/${s.id}/findings/export?format=xml`, userCookie)).status, 400);
  assert.equal((await report(`/api/sessions/${s.id}/findings/export`, adminCookie)).status, 200);
  const other = await report(`/api/sessions/${s.id}/findings/export`, `reva_session=${createSession(addUser({ username: 'findings-other-user', password: 'test-only-password', role: 'user' }).id)}; reva_csrf=test-csrf`);
  assert.equal(other.status, 403);
});

test('admin model storage keeps one catalogue and syncs AI server model lists', async () => {
  const createdServer = await api('/api/admin/ai-servers', 'POST', {
    name: 'catalog-server', provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', models: ['seed-model'],
  });
  assert.equal(createdServer.status, 201);
  const serverId = createdServer.body.server.id;

  const created = await api('/api/admin/models', 'POST', {
    model: 'catalog-model', name: 'Catalog model', serverId, enabled: true,
  });
  assert.equal(created.status, 201);
  const modelId = created.body.model.id;
  assert.ok(created.body.model.id && created.body.model.createdAt);

  const list = await api('/api/admin/models');
  assert.ok(list.body.models.some((entry) => entry.id === modelId && entry.name === 'Catalog model'));
  let servers = await api('/api/admin/ai-servers');
  assert.ok(servers.body.servers.find((server) => server.id === serverId).models.includes('catalog-model'));

  const updated = await api(`/api/admin/models/${modelId}`, 'PATCH', { name: 'Renamed catalog model', enabled: false });
  assert.equal(updated.body.model.name, 'Renamed catalog model');
  assert.equal(updated.body.model.enabled, false);
  const config = await api('/api/llm/config');
  assert.ok(!config.body.catalogModels.some((entry) => entry.id === modelId));
  assert.equal((await api('/api/admin/models', 'GET', undefined, userCookie)).status, 403);

  assert.equal((await api(`/api/admin/models/${modelId}`, 'DELETE')).status, 200);
  servers = await api('/api/admin/ai-servers');
  assert.ok(!servers.body.servers.find((server) => server.id === serverId).models.includes('catalog-model'));
});

test('admin skills are validated, assigned to agents and persisted', async () => {
  const url = '/api/admin/skills';
  assert.equal((await api(url, 'GET', undefined, userCookie)).status, 403);
  assert.equal((await api(url, 'POST', { name: 'Blocked', instructions: 'No access', agents: ['chat'] }, userCookie)).status, 403);
  const noCsrf = await fetch(base + url, {
    method: 'POST', headers: { cookie: adminCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'No CSRF', instructions: 'Missing token', agents: ['chat'] }),
  });
  assert.equal(noCsrf.status, 403);
  for (const invalid of [
    { instructions: 'Missing name', agents: ['chat'] },
    { name: 'Missing instructions', agents: ['chat'] },
    { name: 'No agent', instructions: 'Pick one', agents: [] },
    { name: 'Unknown agent', instructions: 'Pick valid', agents: ['shell'] },
    { name: 'x'.repeat(81), instructions: 'Too long', agents: ['chat'] },
    { name: 'Description', description: 'd'.repeat(301), instructions: 'Too long', agents: ['chat'] },
    { name: 'Instructions', instructions: 'i'.repeat(8001), agents: ['chat'] },
  ]) {
    assert.equal((await api(url, 'POST', invalid)).status, 400, JSON.stringify(invalid));
  }

  const created = await api(url, 'POST', {
    name: 'Firmware triage',
    description: 'Check bootloader and update images first.',
    instructions: 'Inspect update images before running them.',
    agents: ['chat', 'mitre'],
  });
  assert.equal(created.status, 201);
  const skill = created.body.skill;
  assert.ok(skill.id && skill.createdAt && skill.updatedAt);
  assert.deepEqual(skill.agents, ['chat', 'mitre']);
  assert.equal(skill.enabled, true);

  const listed = await api(url);
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.agents.map((agent) => agent.id), ['chat', 'inspector', 'mitre']);
  assert.ok(listed.body.skills.some((item) => item.id === skill.id && item.name === 'Firmware triage'));

  assert.equal((await api('/api/admin/skill-presets', 'GET', undefined, userCookie)).status, 403);
  const presets = await api('/api/admin/skill-presets');
  assert.equal(presets.status, 200);
  assert.ok(presets.body.presets.length >= 12, 'reverse-engineering field presets are available');
  assert.ok(presets.body.presets.every((preset) => preset.key && preset.name && preset.instructions
    && preset.agents.length && preset.category && typeof preset.starter === 'boolean'));
  const starterPresets = presets.body.presets.filter((preset) => preset.starter);
  const optionalPresets = presets.body.presets.filter((preset) => !preset.starter);
  assert.ok(starterPresets.length >= 4 && optionalPresets.length >= 8, 'the catalogue is split into starters and optional field skills');
  for (const preset of starterPresets) {
    assert.ok(listed.body.skills.some((item) => item.name === preset.name), `starter skill "${preset.name}" is seeded on first run`);
  }
  assert.ok(!optionalPresets.some((preset) => listed.body.skills.some((item) => item.name === preset.name)), 'optional presets are not seeded automatically');

  const options = await api('/api/skills', 'GET', undefined, userCookie);
  assert.equal(options.status, 200);
  assert.ok(options.body.skills.length >= starterPresets.length);
  assert.ok(options.body.skills.every((item) => item.id && item.name && !('instructions' in item)), 'user skill options omit the full instructions');
  const disabledOption = await api(url, 'POST', {
    name: 'Hidden option', instructions: 'Never show this to users.', agents: ['chat'], enabled: false,
  });
  assert.equal(disabledOption.status, 201);
  const afterDisabled = await api('/api/skills', 'GET', undefined, userCookie);
  assert.ok(!afterDisabled.body.skills.some((item) => item.id === disabledOption.body.skill.id), 'disabled skills are hidden from users');
  assert.equal((await api(`${url}/${disabledOption.body.skill.id}`, 'DELETE')).status, 200);

  const updated = await api(`${url}/${skill.id}`, 'PATCH', { agents: ['inspector'], enabled: false });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.body.skill.agents, ['inspector']);
  assert.equal(updated.body.skill.enabled, false);
  assert.equal(updated.body.skill.name, 'Firmware triage');
  assert.equal((await api(`${url}/${skill.id}`, 'PATCH', { name: '' })).status, 400);
  assert.equal((await api(`${url}/${skill.id}`, 'PATCH', { agents: [] })).status, 400);
  assert.equal((await api(`${url}/missing-skill`, 'PATCH', { enabled: true })).status, 404);
  assert.equal((await api(`${url}/missing-skill`, 'DELETE')).status, 404);

  const stored = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  const storedSkill = stored.skills.find((item) => item.id === skill.id);
  assert.equal(storedSkill.name, 'Firmware triage');
  assert.deepEqual(storedSkill.agents, ['inspector']);
  assert.ok(stored.skills.length >= starterPresets.length + 1);

  const removed = await api(`${url}/${skill.id}`, 'DELETE');
  assert.equal(removed.status, 200);
  assert.ok(!removed.body.skills.some((item) => item.id === skill.id));
  assert.ok(removed.body.skills.length >= starterPresets.length);
});

test('admin user policies reject incomplete forced and allowed modes', async () => {
  const basePolicy = { username: 'policy-validation-user', password: 'test-only-password', role: 'user' };
  assert.equal((await api('/api/admin/users', 'POST', { ...basePolicy, policy: { mode: 'forced' } })).status, 400);
  assert.equal((await api('/api/admin/users', 'POST', { ...basePolicy, policy: { mode: 'allowed', allowedModels: [] } })).status, 400);
  const created = await api('/api/admin/users', 'POST', { ...basePolicy, policy: { mode: 'allowed', allowedModels: ['primary'] } });
  assert.equal(created.status, 201);
  // Personal model providers are on unless an admin explicitly opts a user out.
  assert.equal(created.body.user.policy.allowOwnKey, true);
  const optedOut = await api(`/api/admin/users/${created.body.user.id}`, 'PATCH', {
    policy: { mode: 'allowed', allowedModels: ['primary'], allowOwnKey: false },
  });
  assert.equal(optedOut.status, 200);
  assert.equal(optedOut.body.user.policy.allowOwnKey, false);
  assert.equal((await api(`/api/admin/users/${created.body.user.id}`, 'PATCH', { policy: { mode: 'allowed', allowedModels: [] } })).status, 400);
  assert.equal((await api(`/api/admin/users/${created.body.user.id}`, 'PATCH', { policy: { mode: 'forced', model: '' } })).status, 400);
  assert.equal((await api(`/api/admin/users/${created.body.user.id}`, 'DELETE')).status, 200);
});

test('personal provider policy migrates once and preserves later admin opt-outs', () => {
  const migrationDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-policy-migration-'));
  const now = new Date().toISOString();
  const seedUsers = [
    { id: 'admin-id', username: 'root', role: 'admin', passwordHash: 'hash', createdAt: now, policy: { mode: 'inherit', model: '', allowedModels: [], allowOwnKey: false } },
    { id: 'user-id', username: 'alice', role: 'user', passwordHash: 'hash', createdAt: now, policy: { mode: 'inherit', model: '', allowedModels: [], allowOwnKey: false } },
  ];
  fs.writeFileSync(path.join(migrationDir, 'users.json'), JSON.stringify(seedUsers));
  fs.writeFileSync(path.join(migrationDir, 'settings.json'), JSON.stringify({ migrations: {} }));
  const authUrl = pathToFileURL(path.resolve('server/auth.js')).href;
  const runMigration = () => {
    const result = spawnSync(process.execPath, [
      '--input-type=module',
      '-e',
      `import { listUsers } from ${JSON.stringify(authUrl)}; console.log('USERS:' + JSON.stringify(listUsers()));`,
    ], {
      env: { ...process.env, REVA_DATA_DIR: migrationDir, REVA_DISABLE_CAPTCHA: '1' },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    const line = result.stdout.split('\n').find((item) => item.startsWith('USERS:'));
    assert.ok(line, result.stdout);
    return JSON.parse(line.slice('USERS:'.length));
  };
  try {
    const migrated = runMigration();
    assert.equal(migrated.find((u) => u.id === 'admin-id').policy.allowOwnKey, false);
    assert.equal(migrated.find((u) => u.id === 'user-id').policy.allowOwnKey, true);
    const storedSettings = JSON.parse(fs.readFileSync(path.join(migrationDir, 'settings.json'), 'utf8'));
    assert.equal(storedSettings.migrations.personalProviders, 1);

    // An admin can turn personal providers back off after the one-time upgrade.
    const storedUsers = JSON.parse(fs.readFileSync(path.join(migrationDir, 'users.json'), 'utf8'));
    storedUsers.find((u) => u.id === 'user-id').policy.allowOwnKey = false;
    fs.writeFileSync(path.join(migrationDir, 'users.json'), JSON.stringify(storedUsers));
    const afterOptOut = runMigration();
    assert.equal(afterOptOut.find((u) => u.id === 'user-id').policy.allowOwnKey, false);
  } finally {
    fs.rmSync(migrationDir, { recursive: true, force: true });
  }
});

test('a provider can detect its models and add them to the unified catalogue once', async (t) => {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, key: req.headers['x-api-key'], agent: req.headers['user-agent'] });
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models') {
      return res.end(JSON.stringify({ data: [{ id: 'detected-b' }, { id: 'detected-a' }, { id: 'detected-a' }] }));
    }
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: { message: 'not found' } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const created = await api('/api/admin/ai-servers', 'POST', {
    name: 'detect-fixture', provider: 'fixture', apiMode: 'anthropic',
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'detect-key',
    defaultModel: 'keep-model', userAgent: 'detect-agent',
  });
  assert.equal(created.status, 201);
  const serverId = created.body.server.id;

  const first = await api(`/api/admin/ai-servers/${serverId}/detect-models`, 'POST');
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.models, ['detected-a', 'detected-b']);
  assert.equal(first.body.added, 2);
  assert.equal(first.body.server.defaultModel, 'detected-a', 'a stale default is replaced by a detected model');
  assert.ok(first.body.server.models.includes('keep-model'));
  assert.ok(first.body.server.models.includes('detected-a'));
  assert.ok(first.body.server.models.includes('detected-b'));
  assert.equal(requests[0].url, '/v1/models');
  assert.equal(requests[0].key, 'detect-key');
  assert.equal(requests[0].agent, 'detect-agent');

  const catalog = await api('/api/admin/models');
  const entries = catalog.body.models.filter((entry) => entry.serverId === serverId);
  assert.deepEqual(entries.map((entry) => entry.model).sort(), ['detected-a', 'detected-b', 'keep-model']);

  const second = await api(`/api/admin/ai-servers/${serverId}/detect-models`, 'POST');
  assert.equal(second.status, 200);
  assert.equal(second.body.added, 0);
  const after = await api('/api/admin/models');
  assert.equal(after.body.models.filter((entry) => entry.serverId === serverId && entry.model === 'detected-a').length, 1);

  const inline = await api('/api/llm/models', 'POST', {
    provider: 'fixture', apiMode: 'anthropic',
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'inline-key',
  });
  assert.equal(inline.status, 200);
  assert.deepEqual(inline.body.models, ['detected-a', 'detected-b']);
  assert.equal(requests.at(-1).key, 'inline-key');

  assert.equal((await api(`/api/admin/ai-servers/${serverId}`, 'DELETE')).status, 200);
  const removed = await api('/api/admin/models');
  assert.equal(removed.body.models.some((entry) => entry.serverId === serverId), false);
});

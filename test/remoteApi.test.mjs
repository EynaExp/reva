import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-remote-api-'));
process.env.REVA_DATA_DIR = dir;
const { app, sessions, jobManager } = await import('../server/index.js');
const { createSession, listUsers, addUser, updateUser } = await import('../server/auth.js');
const admin = listUsers().find(u => u.role === 'admin');
const alice = addUser({ username: 'alice', password: 'test-password', role: 'user', maxSandboxes: 1, policy: { mode: 'forced', model: 'primary' } });
const bob = addUser({ username: 'bob', password: 'test-password', role: 'user' });
const cookies = Object.fromEntries([admin, alice, bob].map(u => [u.id, `reva_session=${createSession(u.id)}; reva_csrf=remote-test`]));
const listener = app.listen(0, '127.0.0.1');
await new Promise(resolve => listener.once('listening', resolve));
const base = `http://127.0.0.1:${listener.address().port}`;
const cookieHeaders = (u = alice) => ({ cookie: cookies[u.id], 'x-csrf-token': 'remote-test' });
const bearer = token => ({ authorization: `Bearer ${token}` });
async function request(url, method = 'GET', body, headers = cookieHeaders()) {
  const response = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, body: data, headers: response.headers };
}
async function tokenFor(u = alice) {
  const result = await request('/api/account/tokens', 'POST', { name: 'Remote app', expiresInDays: 1 }, cookieHeaders(u));
  assert.equal(result.status, 201);
  return result.body;
}
test.after(async () => {
  await new Promise(resolve => listener.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('admin creates and edits user caps, validates input and protects administration', async () => {
  const created = await request('/api/admin/users', 'POST', { username: 'limited', password: 'test-password', role: 'user', maxSandboxes: 2 }, cookieHeaders(admin));
  assert.equal(created.status, 201);
  assert.equal(created.body.user.maxSandboxes, 2);
  const url = `/api/admin/users/${created.body.user.id}`;
  assert.equal((await request(url, 'PATCH', { maxSandboxes: 3 }, cookieHeaders(admin))).body.user.maxSandboxes, 3);
  for (const value of [-1, 0.5, 101, null, true, 'garbage']) {
    assert.equal((await request(url, 'PATCH', { maxSandboxes: value }, cookieHeaders(admin))).status, 400);
  }
  assert.equal((await request(url, 'PATCH', { maxSandboxes: 0 }, cookieHeaders(admin))).body.user.maxSandboxes, 0);
  assert.equal((await request(url, 'PATCH', { maxSandboxes: 100 })).status, 403);
});

test('CSRF refresh restores cookie-authenticated writes without weakening rejection or rotating a valid token', async () => {
  const url = '/api/account/tokens';
  const cookieOnly = cookies[alice.id].split(';')[0];
  const rejected = await request(url, 'POST', { name: 'CSRF regression' }, { cookie: cookieOnly });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.body.code, 'CSRF_INVALID');
  const refresh = await request('/api/auth/csrf', 'GET', undefined, { cookie: cookieOnly });
  assert.equal(refresh.status, 200);
  assert.equal(refresh.headers.get('cache-control'), 'no-store');
  const token = refresh.body.token;
  assert.match(token, /^[a-f0-9]{48}$/);
  assert.ok(refresh.headers.get('set-cookie').includes(`reva_csrf=${token}`));
  const cookie = `${cookieOnly}; reva_csrf=${token}`;
  const refreshedAgain = await request('/api/auth/csrf', 'GET', undefined, { cookie });
  assert.equal(refreshedAgain.body.token, token, 'other tabs refreshing must not invalidate an in-flight token');
  assert.equal((await request(url, 'POST', { name: 'Stale header' }, { cookie, 'x-csrf-token': 'stale-token' })).status, 403);
  const accepted = await request(url, 'POST', { name: 'Recovered cookie' }, { cookie, 'x-csrf-token': token });
  assert.equal(accepted.status, 201);
  await request(`${url}/${accepted.body.apiToken.id}`, 'DELETE');
});

test('tokens are shown once, hashed on disk, authenticate without cookies, and retain policy and ownership', async () => {
  const issued = await tokenFor();
  assert.match(issued.token, /^reva_/);
  assert.ok(!JSON.stringify(issued.apiToken).includes('hash'));
  assert.ok(!fs.readFileSync(path.join(dir, 'users.json'), 'utf8').includes(issued.token));
  const headers = bearer(issued.token);
  const me = await request('/api/auth/me', 'GET', undefined, headers);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.id, alice.id);
  assert.equal(me.body.model.model, 'primary');
  assert.equal(me.body.user.maxSandboxes, 1);
  assert.ok(!JSON.stringify(me.body).includes('apiTokens'));
  const list = await request('/api/account/tokens', 'GET', undefined, headers);
  assert.ok(list.body.tokens.some(t => t.id === issued.apiToken.id));
  assert.ok(!JSON.stringify(list.body).includes(issued.token));
  assert.ok(!JSON.stringify(list.body).includes('hash'));
  assert.equal((await request('/api/admin/users', 'GET', undefined, headers)).status, 403);
  assert.equal((await request('/api/account/tokens', 'POST', { name: 'Cannot mint more' }, headers)).status, 403);
  assert.equal((await request('/api/account/tokens', 'POST', { name: 'Missing CSRF' }, { cookie: cookies[alice.id] })).status, 403);
  assert.equal((await request('/api/auth/me', 'GET', undefined, { ...cookieHeaders(), authorization: 'Bearer invalid' })).status, 401);
  assert.equal((await request('/api/auth/me', 'GET', undefined, { authorization: 'Basic irrelevant' })).status, 401);
  sessions.set('bobs', { id: 'bobs', ownerId: bob.id, chatHistory: [], container: null });
  assert.equal((await request('/api/sessions/bobs', 'GET', undefined, headers)).status, 403);
  assert.equal((await request('/api/sessions/bobs/findings/export', 'GET', undefined, headers)).status, 403);
  assert.equal((await request(`/api/account/tokens/${issued.apiToken.id}`, 'DELETE', undefined, cookieHeaders(bob))).status, 404);
  assert.equal((await request('/api/auth/me', 'GET', undefined, headers)).status, 200);
  const docs = await request('/api/docs', 'GET', undefined, headers);
  assert.equal(docs.status, 200);
  assert.match(docs.body, /Authorization: Bearer/);
  assert.equal((await request(`/api/account/tokens/${issued.apiToken.id}`, 'DELETE', undefined, headers)).status, 200);
  assert.equal((await request('/api/auth/me', 'GET', undefined, headers)).status, 401);
});

test('tokens persist across process restarts, reject expired credentials, and password resets revoke access', async () => {
  const issued = await tokenFor();
  const checkInChild = (dataDir) => {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { authMiddleware } from './server/auth.js';
      const req = { headers: { authorization: 'Bearer ' + process.env.TEST_API_TOKEN } };
      const res = { setHeader() {}, status(code) { this.code = code; return this; }, json() { console.log(this.code); } };
      authMiddleware(req, res, () => console.log(200));
    `], { encoding: 'utf8', env: { ...process.env, REVA_DATA_DIR: dataDir, TEST_API_TOKEN: issued.token } });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout.trim();
  };
  assert.equal(checkInChild(dir), '200');
  const expiredDir = path.join(dir, 'expired');
  fs.mkdirSync(expiredDir);
  const records = JSON.parse(fs.readFileSync(path.join(dir, 'users.json')));
  for (const user of records) for (const token of user.apiTokens || []) token.expiresAt = '2000-01-01T00:00:00.000Z';
  fs.writeFileSync(path.join(expiredDir, 'users.json'), JSON.stringify(records));
  assert.equal(checkInChild(expiredDir), '401');
  updateUser(alice.id, { password: 'changed-password' });
  assert.equal((await request('/api/auth/me', 'GET', undefined, bearer(issued.token))).status, 401);
  cookies[alice.id] = `reva_session=${createSession(alice.id)}; reva_csrf=remote-test`;
});

test('quota gates multipart creates, resume, upgrade and chat/tool auto-resume before Docker runs', async () => {
  const issued = await tokenFor();
  const headers = bearer(issued.token);
  sessions.set('online', { id: 'online', ownerId: alice.id, mcp: { close() {} }, chatHistory: [], container: null });
  sessions.set('stopped', { id: 'stopped', ownerId: alice.id, mcp: null, chatHistory: [{ role: 'user', content: 'old' }, { role: 'assistant', content: 'answer' }], container: null });
  const form = new FormData();
  form.append('files', new Blob(['owned fixture']), 'fixture.bin');
  const created = await fetch(base + '/api/sessions', { method: 'POST', headers, body: form });
  assert.equal(created.status, 409);
  assert.equal((await created.json()).code, 'SANDBOX_LIMIT_REACHED');
  for (const [suffix, body] of [
    ['resume', {}], ['upgrade', {}], ['ask/async', { question: 'Explain' }],
    ['ask', { question: 'Explain' }], ['tool', { tool: 'file_info' }],
    ['edit-question/async', { messageIndex: 0, question: 'New question' }], ['regenerate', { messageIndex: 1 }],
  ]) {
    const blocked = await request(`/api/sessions/stopped/${suffix}`, 'POST', body, headers);
    assert.equal(blocked.status, 409, suffix);
    assert.match(blocked.body.error, /Online sandbox limit reached/, suffix);
  }
  const list = await request('/api/sessions', 'GET', undefined, headers);
  assert.deepEqual(list.body.sandboxQuota, { online: 1, max: 1 });
  assert.ok(!list.body.sessions.some(s => s.id === 'bobs'));
  assert.equal((await request('/api/sessions/online/stop', 'POST', {}, headers)).status, 200);
  assert.deepEqual((await request('/api/sessions', 'GET', undefined, headers)).body.sandboxQuota, { online: 0, max: 1 });
});

test('a remote token runs an async analysis, polls and streams the result, saves findings, exports and deletes', async () => {
  const issued = await tokenFor();
  const headers = bearer(issued.token);
  const upstream = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    assert.equal(body.model, 'primary');
    res.writeHead(200, { 'content-type': 'application/json' });
    const review = body.messages[0]?.content.startsWith('REVA_COMPLETION_REVIEW');
    res.end(JSON.stringify({ choices: [{ message: { content: review ? JSON.stringify({ status: 'complete', reason: 'The fixture explanation is sufficient.', next_action: '' }) : 'Remote API answer.' } }] }));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  try {
    const session = { id: 'remote', ownerId: alice.id, filename: 'fixture', createdAt: new Date().toISOString(), mcp: { close() {} }, container: null, availableTools: [], chatHistory: [], analysis: {} };
    sessions.set(session.id, session);
    // Forced model policy uses the configured workspace endpoint.
    const { addServer } = await import('../server/aiServers.js');
    addServer({ name: 'Remote fixture provider', provider: 'custom', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, defaultModel: 'primary', models: ['primary'], apiKey: '', active: true });
    const started = await request('/api/sessions/remote/ask/async', 'POST', { question: 'Explain this owned file', llmConfig: { model: 'forbidden-model' } }, headers);
    assert.equal(started.status, 202);
    await jobManager.get(session, started.body.jobId).done;
    const jobPath = `/api/sessions/remote/jobs/${started.body.jobId}`;
    const result = await request(jobPath, 'GET', undefined, headers);
    assert.equal(result.body.status, 'done', result.body.error);
    assert.equal(result.body.answer, 'Remote API answer.');
    assert.equal(result.body.model, 'primary');
    const stream = await request(jobPath + '/stream', 'GET', undefined, headers);
    assert.match(stream.body, /event: snapshot/);
    assert.match(stream.body, /event: final/);
    const finding = await request('/api/sessions/remote/findings', 'POST', { text: 'Review manually', status: 'unverified', severity: 'low' }, headers);
    assert.equal(finding.status, 201);
    assert.equal((await request('/api/sessions/remote/findings/export?format=sarif', 'GET', undefined, headers)).status, 200);
    assert.equal((await request('/api/sessions/remote/export.md', 'GET', undefined, headers)).status, 200);
    assert.equal((await request('/api/sessions/remote', 'DELETE', undefined, headers)).status, 200);
    assert.equal((await request('/api/sessions/remote', 'GET', undefined, headers)).status, 404);
  } finally {
    await new Promise(resolve => upstream.close(resolve));
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import dns from 'node:dns';
import { spawnSync } from 'node:child_process';

const directory = fs.mkdtempSync('/tmp/opencode/reva-security-');
process.env.REVA_DATA_DIR = directory;
process.env.REVA_DISABLE_CAPTCHA = '1';
const { app, sessions } = await import('../server/index.js');
const auth = await import('../server/auth.js');
const { readAudit } = await import('../server/audit.js');
const outbound = await import('../server/outboundSecurity.js');
const { listModels } = await import('../server/qa.js');
const admin = auth.listUsers().find(user => user.role === 'admin');
const alice = auth.addUser({ username: 'security-alice', password: 'a-long-test-password', role: 'user', policy: { allowOwnKey: true } });
const bob = auth.addUser({ username: 'security-bob', password: 'a-long-test-password', role: 'user' });
const cookie = user => `reva_session=${auth.createSession(user.id)}; reva_csrf=security-test`;
const aliceCookie = cookie(alice);
const adminCookie = cookie(admin);
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
async function request(url, { method = 'GET', body, headers = {}, userCookie = aliceCookie } = {}) {
  return fetch(base + url, {
    method,
    headers: { cookie: userCookie, 'x-csrf-token': 'security-test', 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
test.after(async () => {
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(directory, { recursive: true, force: true });
});

test('A02: security policies protect pages and authenticated API responses', async () => {
  const page = await request('/');
  const csp = page.headers.get('content-security-policy') || '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'(?:;| )/);
  assert.ok(!csp.includes("'unsafe-eval'"));
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-powered-by'), null);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(page.headers.get('permissions-policy'));
  const profile = await request('/api/auth/me');
  assert.match(profile.headers.get('cache-control') || '', /no-store/);
});

test('A01: cross-site writes fail even with a matching CSRF cookie/header', async () => {
  const response = await request('/api/account/tokens', { method: 'POST', body: { name: 'cross-site' }, headers: { origin: 'https://attacker.example', 'sec-fetch-site': 'cross-site' } });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, 'ORIGIN_INVALID');
  const sameOrigin = await request('/api/account/tokens', { method: 'POST', body: { name: 'same-origin' }, headers: { origin: base, 'sec-fetch-site': 'same-origin' } });
  assert.equal(sameOrigin.status, 201);
});

test('A01: session ownership, administration and path traversal remain protected', async () => {
  sessions.set('security-owned', { id: 'security-owned', ownerId: bob.id, files: [], chatHistory: [], findings: [], artifacts: [], container: {} });
  for (const route of ['/api/sessions/security-owned', '/api/sessions/security-owned/export.md', '/api/sessions/security-owned/findings/export', '/api/sessions/security-owned/artifacts/absent']) {
    assert.equal((await request(route)).status, 403, route);
  }
  for (const route of ['/api/admin/users', '/api/admin/settings', '/api/admin/audit', '/api/admin/skills']) assert.equal((await request(route)).status, 403, route);
  assert.equal((await request('/api/sessions/security-owned')).status, 403);
  assert.equal((await request('/%2e%2e%2fserver/auth.js', { userCookie: '' })).status, 404);
  const denied = await request('/api/account/tokens', { method: 'POST', body: { name: 'missing csrf' }, headers: { 'x-csrf-token': '' } });
  assert.equal(denied.status, 403);
});

test('A01/A06: personal provider URLs cannot target internal or metadata addresses', async () => {
  for (const baseUrl of ['http://127.0.0.1:9/v1', 'https://169.254.169.254/latest', 'https://10.0.0.1/v1', 'https://[::1]/v1', 'https://[::ffff:127.0.0.1]/v1', 'https://2130706433/v1', 'https://0x7f000001/v1', 'https://localhost/v1', 'file:///etc/passwd']) {
    const response = await request('/api/account/llm', { method: 'PUT', body: { provider: 'custom', model: 'test', baseUrl } });
    assert.ok(response.status >= 400 && response.status < 500, `${baseUrl} must be blocked`);
  }
});

test('A01/A06: address classification blocks special IPv4, IPv6 and mapped encodings', () => {
  for (const address of ['127.0.0.1', '0.0.0.0', '10.1.2.3', '169.254.169.254', '172.31.0.1', '192.168.1.1', '100.127.1.1', '198.19.1.1', '224.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '2001:db8::1']) assert.equal(outbound.isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(outbound.isPublicAddress(address), true, address);
});

test('A01/A06: private and mixed DNS answers are blocked at connection time', async () => {
  const original = dns.lookup;
  try {
    for (const addresses of [[{ address: '127.0.0.1', family: 4 }], [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]]) {
      let lookedUp = false;
      dns.lookup = (_host, _options, callback) => { lookedUp = true; callback(null, addresses); };
      await assert.rejects(outbound.fetchPersonalProvider('https://dns-security-fixture.example/models', { signal: AbortSignal.timeout(2000) }));
      assert.equal(lookedUp, true);
    }
  } finally { dns.lookup = original; }
});

test('A01/A04: personal endpoint overrides do not inherit workspace API credentials', () => {
  const effective = auth.effectiveModelFor({ role: 'user', policy: { mode: 'allowed', allowedModels: ['test'], allowOwnKey: true } }, { baseUrl: 'https://personal.example/v1', model: 'test' }, { baseUrl: 'https://workspace.example/v1', apiKey: 'workspace-secret', model: 'test' });
  assert.equal(effective.config.apiKey, '');
  assert.equal(effective.config.baseUrl, 'https://personal.example/v1');
});

test('A01/A04: trusted local providers work only at an explicitly approved origin and redirects are rejected', async () => {
  let secretTargetRequests = 0;
  const target = http.createServer((_req, res) => { secretTargetRequests++; res.end('{}'); });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  const provider = http.createServer((req, res) => {
    if (req.url.startsWith('/redirect')) { res.writeHead(302, { location: `http://127.0.0.1:${target.address().port}/secret` }); res.end(); }
    else { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'approved-model' }] })); }
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${provider.address().port}`;
  const previous = process.env.REVA_PERSONAL_LLM_ALLOWED_ORIGINS;
  process.env.REVA_PERSONAL_LLM_ALLOWED_ORIGINS = origin;
  try {
    const response = await request('/api/account/llm/models', { method: 'POST', body: { baseUrl: origin + '/v1', model: 'approved-model', provider: 'custom' } });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).models, ['approved-model']);
    await assert.rejects(listModels({ baseUrl: origin + '/redirect', provider: 'custom', apiKey: 'private-key', restrictPersonalEndpoint: true }));
    // Admin-configured providers also must not forward credentials on redirects.
    await assert.rejects(listModels({ baseUrl: origin + '/redirect', provider: 'custom', apiKey: 'workspace-key' }));
    assert.equal(secretTargetRequests, 0);
    assert.throws(() => outbound.validatePersonalEndpoint(`http://127.0.0.1:${target.address().port}/v1`));
  } finally {
    if (previous === undefined) delete process.env.REVA_PERSONAL_LLM_ALLOWED_ORIGINS;
    else process.env.REVA_PERSONAL_LLM_ALLOWED_ORIGINS = previous;
    await Promise.all([new Promise(resolve => target.close(resolve)), new Promise(resolve => provider.close(resolve))]);
  }
});

test('A07: new accounts and password resets reject weak and oversized passwords', async () => {
  for (const password of ['123456', 'x'.repeat(1025), { invalid: true }]) {
    const response = await request('/api/admin/users', { method: 'POST', userCookie: adminCookie, body: { username: 'weak-security-' + String(password).slice(0, 5), password, role: 'user' } });
    assert.equal(response.status, 400);
  }
  assert.equal((await request(`/api/admin/users/${bob.id}`, { method: 'PATCH', userCookie: adminCookie, body: { password: '123456' } })).status, 400);
});

test('A08/A10: corrupt identity storage fails closed instead of creating a new admin', () => {
  const corrupt = fs.mkdtempSync(path.join(directory, 'corrupt-'));
  fs.writeFileSync(path.join(corrupt, 'users.json'), '{broken');
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./server/auth.js')"], { cwd: path.resolve('.'), env: { ...process.env, REVA_DATA_DIR: corrupt }, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(path.join(corrupt, 'users.json'), 'utf8'), '{broken');
});

test('A09: rejected authentication and CSRF attempts are audited without credentials', async () => {
  const sentinel = 'do-not-log-this-password';
  await request('/api/auth/login', { method: 'POST', userCookie: '', body: { username: 'missing-security-user', password: sentinel } });
  await request('/api/account/tokens', { method: 'POST', body: { name: 'blocked-audit' }, headers: { 'x-csrf-token': 'invalid' } });
  const records = readAudit(200);
  assert.ok(records.some(record => record.status === 403 && record.target.includes('/account/tokens')));
  assert.ok(records.some(record => record.action === 'login_failed'));
  assert.ok(!JSON.stringify(records).includes(sentinel));
});

test('A10: malformed JSON gets a bounded client error, not parser details or status 500', async () => {
  const response = await fetch(base + '/api/account/tokens', { method: 'POST', headers: { cookie: aliceCookie, 'content-type': 'application/json' }, body: '{invalid-sensitive-body' });
  assert.equal(response.status, 400);
  const text = await response.text();
  assert.ok(!text.includes('invalid-sensitive-body'));
  assert.ok(!text.includes('SyntaxError'));
  assert.match(response.headers.get('content-type'), /application\/json/);
});

test('A06/A10: malformed multipart and excessive fields return client errors', async () => {
  const form = new FormData();
  for (let index = 0; index < 9; index++) form.append(`extra-${index}`, 'test');
  const response = await fetch(base + '/api/sessions', { method: 'POST', headers: { cookie: aliceCookie, 'x-csrf-token': 'security-test' }, body: form });
  assert.equal(response.status, 400);
  const foreign = new FormData();
  foreign.append('files', new Blob(['not authorized']), 'fixture.txt');
  const denied = await fetch(base + '/api/sessions/security-owned/files', { method: 'POST', headers: { cookie: aliceCookie, 'x-csrf-token': 'security-test' }, body: foreign });
  assert.equal(denied.status, 403);
});

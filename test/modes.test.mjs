import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-modes-test-'));
process.env.REVA_DATA_DIR = dir;
process.env.REVA_DISABLE_CAPTCHA = '1';
process.env.ADMIN_PASSWORD = 'modes-test-password-123';
process.env.REVA_ADMIN_USER = 'teamroot';

const { app } = await import('../server/index.js');
const auth = await import('../server/auth.js');
const cli = await import('../cli/reva.js');
const serverService = await import('../cli/serverService.js');
const listener = app.listen(0, '127.0.0.1');
await new Promise((resolve) => listener.once('listening', resolve));
const base = `http://127.0.0.1:${listener.address().port}`;

test.after(async () => {
  delete process.env.ADMIN_PASSWORD;
  delete process.env.REVA_ADMIN_USER;
  await new Promise((resolve) => listener.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

async function json(url, options = {}) {
  const response = await fetch(base + url, options);
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body, headers: response.headers };
}

test('web and server info metadata and bootstrap admin username', async () => {
  const info = await json('/api/server/info');
  assert.equal(info.status, 200);
  assert.equal(info.body.name, 'REVA');
  assert.equal(info.body.mode, 'web');
  assert.equal(info.body.web, true);
  assert.equal(info.body.clientLogin, true);
  assert.equal(info.body.captcha, false);

  const health = await json('/api/health');
  assert.equal(health.body.ok, true);
  assert.equal(health.body.mode, 'web');
  assert.equal(health.body.version, info.body.version);

  const page = await json('/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.body, /REVA/i);

  const admin = auth.listUsers().find((user) => user.role === 'admin');
  assert.equal(admin.username, 'teamroot');
  assert.equal(fs.existsSync(path.join(dir, 'bootstrap-admin-password')), false);
});

test('client login issues a bearer session token without captcha while web login keeps captcha', async () => {
  const login = await json('/api/auth/client/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'teamroot', password: 'modes-test-password-123' }),
  });
  assert.equal(login.status, 200);
  assert.match(login.body.token, /^[a-f0-9]{64}$/);
  assert.equal(login.body.user.username, 'teamroot');
  assert.equal(login.body.user.role, 'admin');
  assert.equal(login.headers.get('set-cookie'), null);
  assert.match(login.headers.get('cache-control') || '', /no-store/);

  const wrong = await json('/api/auth/client/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'teamroot', password: 'wrong-password-123' }),
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.error, 'Invalid username or password.');

  const previous = process.env.REVA_DISABLE_CAPTCHA;
  delete process.env.REVA_DISABLE_CAPTCHA;
  try {
    const captcha = await json('/api/auth/captcha');
    assert.equal(captcha.body.disabled, false);
    assert.match(captcha.body.svg, /<svg/);
    // The browser login still requires the interactive captcha.
    const blockedWeb = await json('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'teamroot', password: 'modes-test-password-123' }),
    });
    assert.equal(blockedWeb.status, 401);
    assert.equal(blockedWeb.body.error, 'Captcha is incorrect or expired.');
    // The native client signs in directly without a captcha.
    const nativeLogin = await json('/api/auth/client/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'teamroot', password: 'modes-test-password-123' }),
    });
    assert.equal(nativeLogin.status, 200);
    assert.match(nativeLogin.body.token, /^[a-f0-9]{64}$/);
  } finally {
    if (previous === undefined) delete process.env.REVA_DISABLE_CAPTCHA;
    else process.env.REVA_DISABLE_CAPTCHA = previous;
  }
});

test('bearer sessions can use the API, admin routes, and logout; CSRF stays on cookies', async () => {
  const login = await json('/api/auth/client/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'teamroot', password: 'modes-test-password-123' }),
  });
  const token = login.body.token;
  const bearer = { authorization: `Bearer ${token}` };

  const me = await json('/api/auth/me', { headers: bearer });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.username, 'teamroot');

  const sessions = await json('/api/sessions', { headers: bearer });
  assert.equal(sessions.status, 200);
  assert.deepEqual(sessions.body.sessions, []);

  // No CSRF header is needed for a bearer request.
  const created = await json('/api/admin/users', {
    method: 'POST',
    headers: { ...bearer, 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'analyst-one', password: 'analyst-password-123', role: 'user' }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.user.username, 'analyst-one');

  // Client sessions are not browser sessions and cannot mint long-lived API tokens.
  const minted = await json('/api/account/tokens', {
    method: 'POST',
    headers: { ...bearer, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'not-allowed' }),
  });
  assert.equal(minted.status, 403);

  const userLogin = await json('/api/auth/client/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'analyst-one', password: 'analyst-password-123' }),
  });
  assert.equal(userLogin.body.user.role, 'user');
  const forbidden = await json('/api/admin/users', {
    headers: { authorization: `Bearer ${userLogin.body.token}` },
  });
  assert.equal(forbidden.status, 403);

  // A bearer client that changes its own password gets a replacement token.
  const changedPassword = await json('/api/auth/change-password', {
    method: 'POST',
    headers: { authorization: `Bearer ${userLogin.body.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ currentPassword: 'analyst-password-123', newPassword: 'analyst-new-password-123' }),
  });
  assert.equal(changedPassword.status, 200);
  assert.match(changedPassword.body.token, /^[a-f0-9]{64}$/);
  assert.equal((await json('/api/auth/me', { headers: { authorization: `Bearer ${userLogin.body.token}` } })).status, 401);
  assert.equal((await json('/api/auth/me', { headers: { authorization: `Bearer ${changedPassword.body.token}` } })).status, 200);

  const admin = auth.listUsers().find((user) => user.role === 'admin');
  // Logout with both a cookie and a bearer token invalidates both sessions.
  const dualCookie = auth.createSession(admin.id);
  const dualBearer = auth.createSession(admin.id);
  const dualLogout = await json('/api/auth/logout', {
    method: 'POST',
    headers: { cookie: `reva_session=${dualCookie}`, authorization: `Bearer ${dualBearer}` },
  });
  assert.equal(dualLogout.status, 200);
  assert.equal((await json('/api/auth/me', { headers: { cookie: `reva_session=${dualCookie}` } })).status, 401);
  assert.equal((await json('/api/auth/me', { headers: { authorization: `Bearer ${dualBearer}` } })).status, 401);
  const cookie = `reva_session=${auth.createSession(admin.id)}; reva_csrf=modes-csrf`;
  const noCsrf = await json('/api/admin/users', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'cookie-user', password: 'cookie-password-123', role: 'user' }),
  });
  assert.equal(noCsrf.status, 403);
  assert.equal(noCsrf.body.code, 'CSRF_INVALID');

  // An explicit bad bearer header must not fall back to a valid cookie.
  const badBearer = await json('/api/auth/me', {
    headers: { cookie, authorization: 'Bearer not-a-token' },
  });
  assert.equal(badBearer.status, 401);

  const logout = await json('/api/auth/logout', { method: 'POST', headers: bearer });
  assert.equal(logout.status, 200);
  const afterLogout = await json('/api/auth/me', { headers: bearer });
  assert.equal(afterLogout.status, 401);
});

test('server mode serves the team web interface and API', () => {
  const childDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-server-mode-'));
  try {
    const script = `
      process.env.REVA_DATA_DIR = process.env.TEST_DATA_DIR;
      process.env.REVA_DISABLE_CAPTCHA = '1';
      process.env.REVA_MODE = 'server';
      const { app } = await import('./server/index.js');
      const listener = app.listen(0, '127.0.0.1');
      await new Promise((resolve) => listener.once('listening', resolve));
      const base = 'http://127.0.0.1:' + listener.address().port;
      const root = await fetch(base + '/');
      const rootHtml = await root.text();
      const health = await (await fetch(base + '/api/health')).json();
      const info = await (await fetch(base + '/api/server/info')).json();
      const index = await fetch(base + '/index.html');
      console.log(JSON.stringify({
        rootStatus: root.status,
        rootType: root.headers.get('content-type'),
        rootHasApp: rootHtml.includes('/app.js'),
        health,
        info,
        indexStatus: index.status,
      }));
      await new Promise((resolve) => listener.close(resolve));
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: root,
      env: { ...process.env, TEST_DATA_DIR: childDir, REVA_ADMIN_USER: '', ADMIN_PASSWORD: '' },
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout.trim().split('\n').pop());
    assert.equal(output.rootStatus, 200);
    assert.match(output.rootType, /text\/html/);
    assert.equal(output.rootHasApp, true);
    assert.equal(output.health.ok, true);
    assert.equal(output.health.mode, 'server');
    assert.equal(output.info.mode, 'server');
    assert.equal(output.info.web, true);
    assert.equal(output.indexStatus, 200);
    assert.equal(fs.existsSync(path.join(childDir, 'bootstrap-admin-password')), true);
  } finally {
    fs.rmSync(childDir, { recursive: true, force: true });
  }
});

test('auth bootstrap honors REVA_ADMIN_USER and rejects short env passwords', () => {
  const goodDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-bootstrap-good-'));
  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-bootstrap-bad-'));
  try {
    const readUsers = `
      const { listUsers } = await import('./server/auth.js');
      console.log(JSON.stringify(listUsers()));
    `;
    const good = spawnSync(process.execPath, ['--input-type=module', '-e', readUsers], {
      cwd: root,
      env: { ...process.env, REVA_DATA_DIR: goodDir, REVA_ADMIN_USER: 'opsroot', ADMIN_PASSWORD: 'child-admin-pass-123' },
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(good.status, 0, good.stderr);
    const users = JSON.parse(good.stdout.trim().split('\n').pop());
    assert.equal(users.length, 1);
    assert.equal(users[0].username, 'opsroot');
    assert.equal(users[0].role, 'admin');
    assert.equal(fs.existsSync(path.join(goodDir, 'bootstrap-admin-password')), false);

    const bad = spawnSync(process.execPath, ['--input-type=module', '-e', readUsers], {
      cwd: root,
      env: { ...process.env, REVA_DATA_DIR: badDir, ADMIN_PASSWORD: 'short' },
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /Password must be between 12 and 1024 characters/);
  } finally {
    fs.rmSync(goodDir, { recursive: true, force: true });
    fs.rmSync(badDir, { recursive: true, force: true });
  }
});

test('update state follows REVA_DATA_DIR instead of the application tree', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-update-state-'));
  try {
    fs.writeFileSync(path.join(stateDir, 'update_state.json'), JSON.stringify({
      available: true, latestSha: 'abc123', latestDate: '', htmlUrl: 'https://example.test', checkedAt: 'now', error: '',
    }));
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', "const { getUpdateStatus } = await import('./server/updateChecker.js'); console.log(JSON.stringify(getUpdateStatus()));"], {
      cwd: root,
      env: { ...process.env, REVA_DATA_DIR: stateDir },
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const status = JSON.parse(result.stdout.trim().split('\n').pop());
    assert.equal(status.available, true);
    assert.equal(status.latestSha, 'abc123');
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('CLI argument parsing covers web, server and client modes', () => {
  assert.equal(cli.parseArgs([]).command, 'web');
  const server = cli.parseArgs(['server', '--host', '0.0.0.0', '--port', '8080', '--data-dir', '/tmp/reva-data']);
  assert.equal(server.command, 'server');
  assert.equal(server.action, 'run');
  assert.equal(server.host, '0.0.0.0');
  assert.equal(server.port, 8080);
  assert.equal(server.dataDir, '/tmp/reva-data');

  const serviceStart = cli.parseArgs(['server', 'start', '--id', 'team', '--port', '3001']);
  assert.equal(serviceStart.action, 'start');
  assert.equal(serviceStart.serviceId, 'team');
  assert.equal(serviceStart.port, 3001);
  const serviceStatus = cli.parseArgs(['server', 'status']);
  assert.equal(serviceStatus.action, 'status');
  const serviceStop = cli.parseArgs(['server', 'stop', 'team']);
  assert.equal(serviceStop.action, 'stop');
  assert.equal(serviceStop.serviceId, 'team');
  assert.equal(cli.parseArgs(['server', '--id', 'team', 'status']).serviceId, 'team');
  assert.throws(() => cli.parseArgs(['server', 'status', '--port', '3001']), /cannot be used with server status/);
  assert.equal(cli.parseArgs(['server', 'stop']).action, 'stop');
  assert.throws(() => cli.parseArgs(['server', 'start', '--id', '..bad']), /Service id/);
  assert.throws(() => cli.parseArgs(['server', '--id', 'team']), /server start/);
  assert.throws(() => cli.parseArgs(['server', 'start', 'team']), /Unexpected argument: team/);

  const web = cli.parseArgs(['web', '--port=3555', '--tls-cert', 'cert.pem', '--tls-key', 'key.pem']);
  assert.equal(web.command, 'web');
  assert.equal(web.port, 3555);
  assert.equal(web.tlsCert, 'cert.pem');
  assert.equal(web.tlsKey, 'key.pem');

  const client = cli.parseArgs(['client', '--server', 'http://team.example:3000', '--debug']);
  assert.equal(client.command, 'client');
  assert.equal(client.serverUrl, 'http://team.example:3000');
  assert.deepEqual(client.clientArgs, ['--debug']);

  const imported = cli.parseArgs(['client', '--config', '/tmp/reva-login.json']);
  assert.equal(imported.command, 'client');
  assert.deepEqual(imported.clientArgs, ['--config', '/tmp/reva-login.json']);

  assert.equal(cli.parseArgs(['client', '--server=http://host:1']).serverUrl, 'http://host:1');
  assert.equal(cli.parseArgs(['client', '-s', 'http://host:2']).serverUrl, 'http://host:2');
  assert.throws(() => cli.parseArgs(['--server', 'http://host:1']), /client mode/);
  assert.throws(() => cli.parseArgs(['web', '--server', 'http://host:1']), /client mode/);
  assert.throws(() => cli.parseArgs(['desktop']), /Unknown mode/);
  assert.throws(() => cli.parseArgs(['server', '--nope']), /Unknown option/);
  assert.throws(() => cli.parseArgs(['server', '--port']), /needs a value/);
  assert.throws(() => cli.parseArgs(['server', '--port', '70000']), /Port must be/);
  assert.throws(() => cli.parseArgs(['server', '--tls-cert', 'cert.pem']), /Both --tls-cert and --tls-key/);
  assert.throws(() => cli.parseArgs(['--port', '3000', 'client']), /cannot be used with client mode/);
  assert.throws(() => cli.parseArgs(['web', '--admin-password', 'short']), /at least 12 characters/);
});

test('CLI version, help and loopback detection', async () => {
  const version = { out: '', err: '' };
  const code = await cli.main(['--version'], {
    stdout: { write: (chunk) => { version.out += chunk; } },
    stderr: { write: (chunk) => { version.err += chunk; } },
    env: process.env,
  });
  assert.equal(code, 0);
  assert.equal(version.out.trim(), JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version);
  assert.equal(version.err, '');

  const help = { out: '', err: '' };
  const helpCode = await cli.main(['help'], {
    stdout: { write: (chunk) => { help.out += chunk; } },
    stderr: { write: (chunk) => { help.err += chunk; } },
    env: process.env,
  });
  assert.equal(helpCode, 0);
  assert.match(help.out, /reva \[web\]/);
  assert.match(help.out, /reva server/);
  assert.match(help.out, /reva client/);

  const invalid = { out: '', err: '' };
  const invalidCode = await cli.main(['unknown'], {
    stdout: { write: (chunk) => { invalid.out += chunk; } },
    stderr: { write: (chunk) => { invalid.err += chunk; } },
    env: process.env,
  });
  assert.equal(invalidCode, 2);
  assert.match(invalid.err, /Unknown mode/);

  for (const host of ['127.0.0.1', 'localhost', '::1', '[::1]', '127.1.2.3']) assert.equal(cli.isLoopbackHost(host), true, host);
  for (const host of ['0.0.0.0', '::', '192.168.1.10', 'team.example', '']) assert.equal(cli.isLoopbackHost(host), false, host);
});

class FakeTty extends EventEmitter {
  constructor(responses) {
    super();
    this.responses = [...responses];
    this.isTTY = true;
    this.isRaw = false;
  }
  setRawMode(value) { this.isRaw = value; }
  setEncoding() {}
  resume() {}
  pause() {}
  on(event, handler) {
    const result = super.on(event, handler);
    if (event === 'data') {
      const next = this.responses.shift();
      if (next !== undefined) {
        setImmediate(() => {
          if (this.listeners('data').includes(handler)) handler(next);
        });
      }
    }
    return result;
  }
}

test('first-run admin setup prompts on a TTY, confirms and validates', async () => {
  const output = { text: '', write(chunk) { this.text += chunk; } };
  const input = new FakeTty(['short\r', 'first-password-123\r', 'different-password-123\r', 'team-admin-pass-123\r', 'team-admin-pass-123\r']);
  const result = await cli.prepareTeamAdmin({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'reva-admin-prompt-')),
    adminUser: 'lead',
    env: {},
    interactive: true,
    input,
    output,
  });
  assert.equal(result.bootstrap, true);
  assert.equal(result.username, 'lead');
  assert.equal(result.password, 'team-admin-pass-123');
  assert.match(output.text, /Password must be at least 12 characters/);
  assert.match(output.text, /Passwords did not match/);
  assert.ok(!output.text.includes('team-admin-pass-123'), 'password must not be echoed');
  fs.rmSync(result.dataDir, { recursive: true, force: true });
});

test('prepareTeamAdmin supports non-interactive env, existing data and rejects short passwords', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-admin-env-'));
  try {
    const fromEnv = await cli.prepareTeamAdmin({
      dataDir,
      env: { ADMIN_PASSWORD: 'env-admin-pass-123', REVA_ADMIN_USER: 'ops' },
      interactive: false,
    });
    assert.equal(fromEnv.bootstrap, true);
    assert.equal(fromEnv.username, 'ops');
    assert.equal(fromEnv.password, 'env-admin-pass-123');

    const fallback = await cli.prepareTeamAdmin({ dataDir, env: {}, interactive: false });
    assert.equal(fallback.bootstrap, true);
    assert.equal(fallback.password, '');
    assert.equal(fallback.username, 'admin');

    await assert.rejects(
      cli.prepareTeamAdmin({ dataDir, env: { ADMIN_PASSWORD: 'short' }, interactive: false }),
      /12 characters/
    );

    // An explicit valid password overrides a stale short environment value.
    const explicit = await cli.prepareTeamAdmin({
      dataDir,
      env: { ADMIN_PASSWORD: 'short' },
      adminPassword: 'explicit-admin-pass-123',
      interactive: false,
    });
    assert.equal(explicit.bootstrap, true);
    assert.equal(explicit.password, 'explicit-admin-pass-123');

    assert.equal(cli.needsAdminBootstrap(dataDir), true);
    fs.writeFileSync(path.join(dataDir, 'users.json'), JSON.stringify([{ id: 'x', username: 'existing' }]));
    assert.equal(cli.needsAdminBootstrap(dataDir), false);
    // Existing identity storage ignores first-run password variables.
    const existing = await cli.prepareTeamAdmin({
      dataDir,
      env: { ADMIN_PASSWORD: 'short', REVA_ADMIN_USER: 'x'.repeat(101) },
      interactive: false,
    });
    assert.equal(existing.bootstrap, false);
    assert.equal(existing.password, '');

    // An existing empty or corrupt users.json is never silently bootstrapped.
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-admin-empty-'));
    try {
      fs.writeFileSync(path.join(emptyDir, 'users.json'), '[]');
      assert.equal(cli.needsAdminBootstrap(emptyDir), false);
      const empty = await cli.prepareTeamAdmin({ dataDir: emptyDir, env: { ADMIN_PASSWORD: 'short' }, interactive: false });
      assert.equal(empty.bootstrap, false);
      assert.equal(empty.password, '');
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('default data directory falls back when the app prefix is not writable', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-data-dir-'));
  try {
    const appRoot = path.join(tempDir, 'app');
    fs.mkdirSync(appRoot);
    assert.equal(cli.resolveDefaultDataDir({ env: {}, root: appRoot }), path.join(appRoot, 'data'));

    const fileRoot = path.join(tempDir, 'not-a-directory');
    fs.writeFileSync(fileRoot, 'x');
    assert.equal(
      cli.resolveDefaultDataDir({ env: { HOME: tempDir }, root: fileRoot }),
      path.join(tempDir, '.local', 'share', 'reva')
    );
    assert.equal(
      cli.resolveDefaultDataDir({ env: { HOME: tempDir, XDG_DATA_HOME: path.join(tempDir, 'xdg') }, root: fileRoot }),
      path.join(tempDir, 'xdg', 'reva')
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('background server state paths follow platform conventions and prune stale records', () => {
  assert.equal(
    serverService.serviceStateDir({ env: { REVA_SERVER_STATE_DIR: '/tmp/reva-service-state' }, platform: 'linux' }),
    path.resolve('/tmp/reva-service-state')
  );
  assert.equal(
    serverService.serviceStateDir({ env: { HOME: '/home/alice' }, platform: 'linux' }),
    path.join('/home/alice', '.local', 'state', 'reva', 'services')
  );
  assert.equal(
    serverService.serviceStateDir({ env: { XDG_STATE_HOME: '/var/state' }, platform: 'linux' }),
    path.join('/var/state', 'reva', 'services')
  );
  assert.equal(
    serverService.serviceStateDir({ env: { LOCALAPPDATA: '/appdata' }, platform: 'win32' }),
    path.join('/appdata', 'reva', 'services')
  );
  assert.equal(
    serverService.serviceStateDir({ env: { USERPROFILE: '/Users/alice' }, platform: 'win32' }),
    path.join('/Users/alice', 'AppData', 'Local', 'reva', 'services')
  );

  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-service-stale-'));
  try {
    fs.writeFileSync(
      path.join(stateDir, 'stale.json'),
      JSON.stringify({
        id: 'stale',
        pid: 999999,
        url: 'http://127.0.0.1:3998',
        dataDir: '/tmp/does-not-exist',
      })
    );
    const env = { REVA_SERVER_STATE_DIR: stateDir };
    assert.deepEqual(serverService.listManagedServices({ env, platform: 'linux' }), []);
    assert.equal(fs.existsSync(path.join(stateDir, 'stale.json')), false);

    const missing = { text: '', write(chunk) { this.text += chunk; } };
    assert.equal(cli.showTeamServiceStatus({}, { env, stdout: missing }), 0);
    assert.match(missing.text, /No REVA team server services are running/);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

async function freeTcpPort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function runCliCaptured(argv, env) {
  const stdout = { text: '', write(chunk) { this.text += chunk; } };
  const stderr = { text: '', write(chunk) { this.text += chunk; } };
  const code = await cli.main(argv, { env, stdout, stderr });
  return { code, stdout: stdout.text, stderr: stderr.text };
}

test('server start runs in the background, reports its id and stops by id', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-service-lifecycle-'));
  const dataDir = path.join(tempRoot, 'data');
  const stateDir = path.join(tempRoot, 'services');
  const binDir = path.join(tempRoot, 'bin');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.copyFileSync(path.join(dir, 'users.json'), path.join(dataDir, 'users.json'));
  const fakeDocker = path.join(binDir, 'docker');
  fs.writeFileSync(fakeDocker, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(fakeDocker, 0o755);

  const port = await freeTcpPort();
  const env = {
    ...process.env,
    HOME: tempRoot,
    XDG_CONFIG_HOME: path.join(tempRoot, 'config'),
    XDG_STATE_HOME: path.join(tempRoot, 'state'),
    PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}`,
    REVA_SERVER_STATE_DIR: stateDir,
    REVA_ZWORD_ENABLED: '0',
  };
  delete env.REVA_DATA_DIR;
  delete env.REVA_ADMIN_USER;
  delete env.ADMIN_PASSWORD;
  delete env.REVA_ADMIN_PASSWORD;
  const stateFile = path.join(stateDir, 'teamsvc.json');

  try {
    const start = spawnSync(
      process.execPath,
      [path.join(root, 'bin', 'reva.js'), 'server', 'start', '--port', String(port), '--data-dir', dataDir, '--id', 'teamsvc'],
      { cwd: root, env, encoding: 'utf8', timeout: 30_000 }
    );
    assert.equal(start.status, 0, `${start.stdout}\n${start.stderr}`);
    assert.match(start.stdout, /REVA server mode is ready\./);
    assert.match(start.stdout, /Service ID:\s+teamsvc/);
    assert.ok(start.stdout.includes(`Team server: http://127.0.0.1:${port}`));
    assert.ok(start.stdout.includes(`Data:        ${dataDir}`));
    assert.match(start.stdout, /Accounts:\s+existing team accounts/);

    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(state.id, 'teamsvc');
    assert.equal(state.url, `http://127.0.0.1:${port}`);
    assert.equal(state.accountsLine.trim(), 'Accounts:    existing team accounts');
    assert.equal(serverService.isProcessAlive(state.pid), true);

    const status = await runCliCaptured(['server', 'status'], env);
    assert.equal(status.code, 0, status.stderr);
    assert.match(status.stdout, /Service ID:\s+teamsvc/);
    assert.match(status.stdout, new RegExp(`Status:\\s+running \\(PID ${state.pid}\\)`));
    assert.ok(status.stdout.includes(`Team server: http://127.0.0.1:${port}`));
    assert.match(status.stdout, /Accounts:\s+existing team accounts/);

    const selected = await runCliCaptured(['server', 'status', 'teamsvc'], env);
    assert.equal(selected.code, 0, selected.stderr);
    assert.match(selected.stdout, /Service ID:\s+teamsvc/);

    const duplicate = await runCliCaptured(
      ['server', 'start', '--id', 'teamsvc', '--port', String(port), '--data-dir', dataDir],
      env
    );
    assert.equal(duplicate.code, 1);
    assert.match(duplicate.stderr, /already running/);

    const stop = await runCliCaptured(['server', 'stop', 'teamsvc'], env);
    assert.equal(stop.code, 0, stop.stderr);
    assert.match(stop.stdout, /REVA team server stopped\./);
    assert.match(stop.stdout, /Service ID:\s+teamsvc/);
    assert.equal(fs.existsSync(stateFile), false);
    assert.equal(serverService.isProcessAlive(state.pid), false);

    const empty = await runCliCaptured(['server', 'status'], env);
    assert.equal(empty.code, 0, empty.stderr);
    assert.match(empty.stdout, /No REVA team server services are running\./);

    const missing = await runCliCaptured(['server', 'stop', 'teamsvc'], env);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /not running/);
  } finally {
    try {
      const leftover = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (leftover?.pid) {
        try { process.kill(leftover.pid, 'SIGTERM'); } catch { /* already gone */ }
      }
    } catch {
      // Stopped and cleaned up normally.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('client launcher finds the native binary or explains how to build it', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-client-launcher-'));
  try {
    const missing = await cli.launchClient({
      options: { clientArgs: [], serverUrl: 'http://127.0.0.1:3000' },
      env: { PATH: '', REVA_CLIENT_BIN: '' },
      root: tempDir,
      stderr: { write() {} },
    });
    assert.equal(missing.code, 1);
    assert.equal(missing.missing, true);

    const binary = path.join(tempDir, 'reva-client');
    fs.writeFileSync(binary, '#!/bin/sh\nexit 0\n');
    fs.chmodSync(binary, 0o755);
    assert.equal(cli.findClientBinary({ env: { PATH: '', REVA_CLIENT_BIN: binary }, root: tempDir }), binary);

    let captured = null;
    const exitCode = await cli.launchClient({
      options: { clientArgs: ['--debug'], serverUrl: 'http://127.0.0.1:3000' },
      env: { PATH: '', REVA_CLIENT_BIN: binary },
      root: tempDir,
      stderr: { write() {} },
      spawnImpl: (command, args, options) => {
        captured = { command, args, options };
        const child = new EventEmitter();
        setImmediate(() => child.emit('exit', 0, null));
        return child;
      },
    });
    assert.equal(exitCode.code, 0);
    assert.equal(captured.command, binary);
    assert.deepEqual(captured.args, ['--debug', '--server', 'http://127.0.0.1:3000']);
    assert.equal(captured.options.stdio, 'inherit');
    assert.equal(Boolean(captured.options.detached), false);

    let detached = null;
    let unreffed = false;
    const launched = await cli.launchClient({
      options: { clientArgs: [], serverUrl: 'http://127.0.0.1:3000' },
      env: { PATH: '', REVA_CLIENT_BIN: binary },
      root: tempDir,
      stderr: { write() {} },
      spawnImpl: (command, args, options) => {
        detached = { command, args, options };
        const child = new EventEmitter();
        child.unref = () => { unreffed = true; };
        return child;
      },
    });
    assert.equal(launched.code, 0);
    assert.equal(launched.detached, true);
    assert.equal(detached.options.stdio, 'ignore');
    assert.equal(detached.options.detached, true);
    assert.equal(unreffed, true);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

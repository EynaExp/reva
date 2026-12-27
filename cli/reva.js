import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  findManagedService,
  generateServiceId,
  listManagedServices,
  readProcStartTime,
  removeServiceStateIfOwned,
  servicePaths,
  serviceStateDir,
  stopManagedService,
  tailFile,
  validateServiceId,
  writeServiceState,
} from './serverService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = path.resolve(__dirname, '..');

export function appVersion(root = PACKAGE_ROOT) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version || 'unknown';
  } catch {
    return 'unknown';
  }
}

export function usage(version = 'unknown') {
  return `REVA ${version} — Reverse Anything

Usage:
  reva [web] [options]       Run the web interface and team server together
  reva server [options]      Run the team server in the foreground
  reva server start [options]  Start the team server in the background
  reva server status [id]    Show running background team servers
  reva server stop [id]      Stop a running background team server
  reva client [options]      Open the native REVA desktop client
  reva help                  Show this help
  reva --version             Show the version

Options (web / server):
  --host <address>           Bind address (default: 127.0.0.1)
  --port <number>            TCP port (default: 3000)
  --data-dir <path>          Team data directory (default: <app>/data or XDG data)
  --tls-cert <file>          PEM certificate for HTTPS
  --tls-key <file>           PEM private key for HTTPS
  --admin-user <name>        First-run admin username (default: admin)
  --admin-password <value>   First-run admin password (12+ characters)
                             Prefer the interactive prompt or ADMIN_PASSWORD.
  --id <id>                  Name a background server (server start) or select
                             a running server (server status / stop)

Options (server status / stop):
  [id]                       Service id shown by "reva server status"

Options (client):
  --server <url>             Open the desktop client directly at this server
  --config <file>            Import a login config JSON (server, username, password)
  --debug                    Enable WebKit developer extras and stay attached
  --foreground               Keep the desktop client attached to this terminal

Environment:
  ADMIN_PASSWORD             Non-interactive first-run admin password
  REVA_DATA_DIR              Same as --data-dir
  REVA_SERVER_STATE_DIR      Override background server state/log directory
  REVA_CLIENT_BIN            Override the desktop client binary
  REVA_CLIENT_CONFIG         Override the desktop client login config path

Examples:
  reva web --port 8080
  reva server --host 0.0.0.0 --port 3000
  reva server start --port 3001 --data-dir /opt/reva/data
  reva server status
  reva server stop
  reva client
  reva client --config /path/to/reva-login.json
`;
}

const VALUE_FLAGS = new Map([
  ['--host', 'host'],
  ['--port', 'port'],
  ['--data-dir', 'dataDir'],
  ['--tls-cert', 'tlsCert'],
  ['--tls-key', 'tlsKey'],
  ['--admin-user', 'adminUser'],
  ['--admin-password', 'adminPassword'],
  ['--server', 'serverUrl'],
  ['--id', 'serviceId'],
]);
const CLIENT_FLAGS = new Set(['serverUrl']);
const SERVER_ACTIONS = new Set(['start', 'stop', 'status']);
const TEAM_ONLY_FLAGS = new Map([
  ['host', '--host'],
  ['port', '--port'],
  ['dataDir', '--data-dir'],
  ['tlsCert', '--tls-cert'],
  ['tlsKey', '--tls-key'],
  ['adminUser', '--admin-user'],
  ['adminPassword', '--admin-password'],
]);

function parseValueFlag(flag, value, options) {
  if (value === undefined || value === '' || value.startsWith('--')) {
    throw new Error(`Option ${flag} needs a value.`);
  }
  return value;
}

export function parseArgs(argv) {
  const options = {
    command: null,
    host: undefined,
    port: undefined,
    dataDir: undefined,
    tlsCert: undefined,
    tlsKey: undefined,
    adminUser: undefined,
    adminPassword: undefined,
    serverUrl: undefined,
    serviceId: undefined,
    action: undefined,
    clientArgs: [],
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (arg === '--version' || arg === '-V') {
      options.version = true;
      continue;
    }
    if (arg === '-p') {
      options.port = parseValueFlag(arg, argv[++i], options);
      continue;
    }
    const eq = arg.indexOf('=');
    const flag = arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg;
    if (VALUE_FLAGS.has(flag)) {
      const key = VALUE_FLAGS.get(flag);
      if (key === 'serviceId' && options.serviceId !== undefined) {
        throw new Error('Option --id was specified more than once.');
      }
      const value = parseValueFlag(flag, eq > 0 && arg.startsWith('--') ? arg.slice(eq + 1) : argv[++i], options);
      options[key] = value;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    }
    if (!options.command) {
      options.command = arg;
      // Everything after "client" is forwarded to the desktop client, except
      // its own connection prefill flag which we parse here.
      if (arg === 'client') {
        const rest = argv.slice(i + 1);
        for (let j = 0; j < rest.length; j++) {
          const item = rest[j];
          if (item === '--server' || item === '-s') {
            options.serverUrl = parseValueFlag(item, rest[++j], options);
          } else if (item.startsWith('--server=')) {
            options.serverUrl = parseValueFlag('--server', item.slice('--server='.length), options);
          } else {
            options.clientArgs.push(item);
          }
        }
        break;
      }
    } else if (options.command === 'server') {
      if (!options.action && SERVER_ACTIONS.has(arg)) {
        options.action = arg;
      } else if ((options.action === 'stop' || options.action === 'status') && options.serviceId === undefined) {
        options.serviceId = arg;
      } else {
        throw new Error(`Unexpected argument: ${arg}`);
      }
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }

  if (!options.command) options.command = 'web';
  if (!['web', 'server', 'client', 'help'].includes(options.command)) {
    throw new Error(`Unknown mode "${options.command}". Use web, server or client.`);
  }
  if (options.command === 'server' && !options.action) options.action = 'run';
  if (options.serverUrl !== undefined && options.command !== 'client') {
    throw new Error('Option --server can only be used with client mode.');
  }
  if (options.command === 'client') {
    for (const [flag, key] of VALUE_FLAGS) {
      if (!CLIENT_FLAGS.has(key) && options[key] !== undefined) {
        throw new Error(`Option ${flag} cannot be used with client mode.`);
      }
    }
  }
  const hasServiceAction = options.command === 'server' && SERVER_ACTIONS.has(options.action);
  if (options.serviceId !== undefined) {
    if (!hasServiceAction) {
      throw new Error('Option --id can only be used with server start, status or stop.');
    }
    options.serviceId = validateServiceId(options.serviceId);
  }
  if (options.command === 'server' && (options.action === 'stop' || options.action === 'status')) {
    for (const [key, flag] of TEAM_ONLY_FLAGS) {
      if (options[key] !== undefined) {
        throw new Error(`Option ${flag} cannot be used with server ${options.action}.`);
      }
    }
  }
  if ((options.tlsCert && !options.tlsKey) || (!options.tlsCert && options.tlsKey)) {
    throw new Error('Both --tls-cert and --tls-key are required for HTTPS.');
  }
  if (options.port !== undefined) {
    const port = Number(options.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Port must be an integer from 1 to 65535.');
    }
    options.port = port;
  }
  if (options.adminPassword !== undefined && options.adminPassword.length < 12) {
    throw new Error('Admin password must be at least 12 characters.');
  }
  return options;
}

export function isLoopbackHost(host) {
  const normalized = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost' || normalized === '::1' || normalized === '0:0:0:0:0:0:0:1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized);
}

function directoryIsWritable(dir) {
  try {
    return fs.statSync(dir).isDirectory() && (fs.accessSync(dir, fs.constants.W_OK), true);
  } catch {
    return false;
  }
}

/**
 * The checkout, Docker image and per-user tarball install can keep team data
 * under <app>/data. A system package lives under a read-only prefix such as
 * /opt/reva, so fall back to the user's XDG data directory instead of failing
 * with EACCES on startup.
 */
export function resolveDefaultDataDir({ env = process.env, root = PACKAGE_ROOT } = {}) {
  const appData = path.join(root, 'data');
  let writable = false;
  try {
    const stat = fs.statSync(appData);
    writable = stat.isDirectory() && (fs.accessSync(appData, fs.constants.W_OK), true);
  } catch (error) {
    if (error.code === 'ENOENT') writable = directoryIsWritable(root);
  }
  if (writable) return appData;
  const xdgDataHome = String(env.XDG_DATA_HOME || '').trim();
  if (xdgDataHome) return path.join(path.resolve(xdgDataHome), 'reva');
  const home = String(env.HOME || '').trim();
  if (home) return path.join(path.resolve(home), '.local', 'share', 'reva');
  return appData;
}

export function needsAdminBootstrap(dataDir) {
  // server/auth.js treats an existing (even empty or corrupt) users.json as
  // identity storage that must be repaired, never silently recreated.
  return !fs.existsSync(path.join(dataDir, 'users.json'));
}

/** Prompt on a TTY without echoing the password. */
export function promptHidden(question, { input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve, reject) => {
    if (!input.isTTY || typeof input.setRawMode !== 'function') {
      reject(new Error('An interactive terminal is required to prompt for the admin password.'));
      return;
    }
    output.write(question);
    const wasRaw = Boolean(input.isRaw);
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    let value = '';
    const cleanup = () => {
      input.removeListener('data', onData);
      try { input.setRawMode(wasRaw); } catch { /* ignore */ }
      input.pause();
    };
    const finish = (result, error) => {
      cleanup();
      output.write('\n');
      if (error) reject(error); else resolve(result);
    };
    const onData = (chunk) => {
      for (const ch of String(chunk)) {
        if (ch === '\r' || ch === '\n') {
          finish(value);
          return;
        }
        if (ch === '\u0003') {
          finish(null, new Error('Cancelled.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value) {
            value = value.slice(0, -1);
            output.write('\b \b');
          }
          continue;
        }
        if (ch >= ' ') {
          value += ch;
          output.write('*');
        }
      }
    };
    input.on('data', onData);
  });
}

export async function prepareTeamAdmin({
  dataDir,
  adminPassword,
  adminUser,
  env = process.env,
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  input = process.stdin,
  output = process.stdout,
} = {}) {
  const resolvedDataDir = path.resolve(
    dataDir || env.REVA_DATA_DIR || resolveDefaultDataDir({ env })
  );
  fs.mkdirSync(resolvedDataDir, { recursive: true });
  const username = String(adminUser || env.REVA_ADMIN_USER || 'admin').trim() || 'admin';

  const usersFile = path.join(resolvedDataDir, 'users.json');
  const usersFileExists = fs.existsSync(usersFile);
  const bootstrap = !usersFileExists;
  let password = '';

  if (bootstrap) {
    if (username.length > 100) throw new Error('Admin username must be at most 100 characters.');
    const passwordFromEnv = env.ADMIN_PASSWORD || env.REVA_ADMIN_PASSWORD || '';
    password = adminPassword || passwordFromEnv || '';
    if (password && password.length < 12) {
      throw new Error('Admin password must be at least 12 characters.');
    }

    if (!password && interactive) {
      output.write('\nCreate the first team server admin account.\n');
      for (let attempt = 0; attempt < 5 && !password; attempt++) {
        const first = await promptHidden(`Admin password for "${username}" (12+ characters): `, { input, output });
        if (first.length < 12) {
          output.write('Password must be at least 12 characters. Try again.\n');
          continue;
        }
        const second = await promptHidden('Confirm admin password: ', { input, output });
        if (first !== second) {
          output.write('Passwords did not match. Try again.\n');
          continue;
        }
        password = first;
      }
      if (!password) throw new Error('Admin account was not created.');
      output.write('\n');
    }
  }

  return {
    dataDir: resolvedDataDir,
    username,
    password,
    bootstrap,
    usersFile,
  };
}

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function findOnPath(name, env = process.env) {
  const extensions = process.platform === 'win32'
    ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';')
    : [''];
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of extensions) {
      const candidate = path.join(dir, name + ext);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

export function findClientBinary({ env = process.env, root = PACKAGE_ROOT } = {}) {
  const exe = process.platform === 'win32' ? 'reva-client.exe' : 'reva-client';
  const candidates = [
    env.REVA_CLIENT_BIN,
    path.join(root, 'bin', exe),
    path.join(root, 'client', 'target', 'release', exe),
    path.join(root, 'client', 'target', 'debug', exe),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (isExecutable(candidate)) return path.resolve(candidate);
  }
  return findOnPath(exe, env);
}

export async function launchClient({
  options,
  env = process.env,
  root = PACKAGE_ROOT,
  stdout = process.stdout,
  stderr = process.stderr,
  spawnImpl = spawn,
} = {}) {
  const binary = findClientBinary({ env, root });
  if (!binary) {
    stderr.write(
      'The REVA desktop client is not installed yet.\n' +
      'Build it from a checkout with "npm run client:build", or install the packaged REVA desktop app.\n'
    );
    return { code: 1, missing: true };
  }
  // `--foreground` is a CLI-only switch; the client itself always has the
  // option, but older installed clients only need `--debug`.
  const args = [...(options.clientArgs || [])].filter((arg) => arg !== '--foreground');
  if (options.serverUrl) args.push('--server', options.serverUrl);
  const foreground = (options.clientArgs || []).includes('--debug')
    || (options.clientArgs || []).includes('--foreground');
  const child = spawnImpl(binary, args, {
    stdio: foreground ? 'inherit' : 'ignore',
    detached: !foreground,
    windowsHide: !foreground,
    env: foreground ? { ...env, REVA_CLIENT_FOREGROUND: '1' } : env,
  });
  if (!foreground) {
    // Launch the GUI detached so the shell prompt returns and GTK/WebView
    // warnings stay out of the terminal. `--debug`/`--foreground` keep it
    // attached for development.
    child.on?.('error', () => {});
    child.unref?.();
    return { code: 0, missing: false, detached: true };
  }
  return await new Promise((resolve, reject) => {
    child.once('error', (err) => reject(new Error(`Could not start REVA client: ${err.message}`)));
    child.once('exit', (code, signal) => resolve({ code: code ?? (signal ? 1 : 0), signal, missing: false }));
  });
}

function resolveTeamTarget(options, env) {
  const host = options.host || env.HOST || '127.0.0.1';
  const port = options.port ?? Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Port must be an integer from 1 to 65535.');
  }
  const tlsCert = options.tlsCert ? path.resolve(options.tlsCert) : undefined;
  const tlsKey = options.tlsKey ? path.resolve(options.tlsKey) : undefined;
  if ((tlsCert && !tlsKey) || (!tlsCert && tlsKey)) {
    throw new Error('Both --tls-cert and --tls-key are required for HTTPS.');
  }
  if (tlsCert && !fs.existsSync(tlsCert)) throw new Error(`TLS certificate not found: ${tlsCert}`);
  if (tlsKey && !fs.existsSync(tlsKey)) throw new Error(`TLS private key not found: ${tlsKey}`);
  return { host, port, tlsCert, tlsKey };
}

function accountsReadyLine(admin, env) {
  if (admin.bootstrap && !admin.password && !env.ADMIN_PASSWORD && !env.REVA_ADMIN_PASSWORD) {
    return `Admin:       read the one-time password from ${path.join(admin.dataDir, 'bootstrap-admin-password')}`;
  }
  if (admin.bootstrap && (admin.password || env.ADMIN_PASSWORD || env.REVA_ADMIN_PASSWORD)) {
    return `Admin:       ${admin.username} (password supplied during setup)`;
  }
  return 'Accounts:    existing team accounts';
}

function buildReadySummary({ mode, runtime, admin, env, serviceId, logFile }) {
  const accountsLine = accountsReadyLine(admin, env);
  const lines = ['', `REVA ${mode} mode is ready.`];
  if (serviceId) lines.push(`  Service ID:  ${serviceId}`);
  lines.push(`  Team server: ${runtime.url}`);
  if (mode === 'web') lines.push(`  Web UI:      ${runtime.url}`);
  lines.push(`  Data:        ${admin.dataDir}`);
  lines.push(`  ${accountsLine}`);
  if (serviceId && logFile) lines.push(`  Log:         ${logFile}`);
  if (mode === 'web') lines.push('  Desktop client: point REVA Client at the team server address above.');
  lines.push('');
  return { lines, accountsLine };
}

async function runTeamMode(options, { env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  const mode = options.command === 'server' ? 'server' : 'web';
  const { host, port, tlsCert, tlsKey } = resolveTeamTarget(options, env);
  const serviceId = mode === 'server' && env.REVA_SERVER_SERVICE_ID
    ? validateServiceId(env.REVA_SERVER_SERVICE_ID)
    : null;

  const admin = await prepareTeamAdmin({
    dataDir: options.dataDir,
    adminPassword: options.adminPassword,
    adminUser: options.adminUser,
    env,
    input: process.stdin,
    output: stdout,
  });

  env.REVA_MODE = mode;
  env.HOST = host;
  env.PORT = String(port);
  env.REVA_DATA_DIR = admin.dataDir;
  env.REVA_ADMIN_USER = admin.username;
  if (admin.password) env.ADMIN_PASSWORD = admin.password;
  if (tlsCert) {
    env.REVA_TLS_CERT = tlsCert;
    env.REVA_TLS_KEY = tlsKey;
    if (env.REVA_FORCE_SECURE_COOKIES === undefined) env.REVA_FORCE_SECURE_COOKIES = '1';
  }

  if (!isLoopbackHost(host) && !tlsCert) {
    stderr.write('Warning: REVA is listening on a non-loopback address without TLS. Put it behind an HTTPS reverse proxy or use --tls-cert/--tls-key.\n');
  }

  let managedStateFile = null;
  const cleanupServiceState = () => {
    if (!managedStateFile) return;
    removeServiceStateIfOwned(managedStateFile, process.pid);
    managedStateFile = null;
  };
  process.once('exit', cleanupServiceState);

  const serverModule = await import('../server/index.js');
  let runtime;
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await serverModule.stopRevaServer(runtime);
    } catch (error) {
      stderr.write(`Shutdown error: ${error.message}\n`);
    } finally {
      cleanupServiceState();
    }
    if (signal) process.exitCode = 0;
  };
  process.once('SIGINT', () => { shutdown('SIGINT').finally(() => process.exit(0)); });
  process.once('SIGTERM', () => { shutdown('SIGTERM').finally(() => process.exit(0)); });

  try {
    runtime = await serverModule.startRevaServer({ host, port, tlsCert, tlsKey });
  } catch (error) {
    await serverModule.stopRevaServer(runtime).catch(() => {});
    cleanupServiceState();
    throw error;
  }

  const servicePathsForId = serviceId ? servicePaths(serviceId, { env }) : null;
  const logFile = serviceId
    ? (env.REVA_SERVER_SERVICE_LOG_FILE ? path.resolve(env.REVA_SERVER_SERVICE_LOG_FILE) : servicePathsForId.logFile)
    : null;
  const summary = buildReadySummary({ mode, runtime, admin, env, serviceId, logFile });
  let serviceState = null;
  if (serviceId) {
    serviceState = {
      id: serviceId,
      pid: process.pid,
      pidStartTime: readProcStartTime(process.pid),
      mode,
      url: runtime.url,
      host: runtime.host || host,
      port: runtime.port ?? port,
      scheme: runtime.scheme,
      dataDir: admin.dataDir,
      accountsLine: summary.accountsLine,
      startedAt: new Date().toISOString(),
      logFile,
    };
    try {
      managedStateFile = servicePathsForId.stateFile;
      writeServiceState(serviceState, { env });
    } catch (error) {
      cleanupServiceState();
      await serverModule.stopRevaServer(runtime).catch(() => {});
      throw error;
    }
  }

  stdout.write(summary.lines.join('\n') + '\n');
  if (serviceState && typeof process.send === 'function') {
    try {
      process.send({ type: 'ready', service: serviceState });
    } catch {
      // The service keeps running from its state file if the CLI exited early.
    }
  }
  return runtime;
}

function waitForServiceReady(child, { timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, service) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener('message', onMessage);
      child.removeListener('error', onError);
      child.removeListener('exit', onExit);
      if (error) reject(error); else resolve(service);
    };
    const onMessage = (message) => {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'ready' && message.service && typeof message.service.id === 'string') {
        finish(null, message.service);
      } else if (message.type === 'error') {
        finish(new Error(String(message.message || 'The REVA team server failed to start.')));
      }
    };
    const onError = (error) => finish(new Error(`Could not launch the REVA team server: ${error.message}`));
    const onExit = (code, signal) => finish(
      new Error(`The REVA team server exited before it was ready (${signal || `exit code ${code}`}).`)
    );
    const timer = setTimeout(() => {
      finish(new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for the REVA team server to start.`));
    }, timeoutMs);
    child.on('message', onMessage);
    child.once('error', onError);
    child.once('exit', onExit);
  });
}

export async function startTeamService(
  options,
  { env = process.env, stdout = process.stdout, stderr = process.stderr, spawnImpl = spawn } = {}
) {
  const { host, port, tlsCert, tlsKey } = resolveTeamTarget(options, env);
  const stateDir = serviceStateDir({ env });
  const existing = listManagedServices({ env });
  let id;
  if (options.serviceId) {
    id = validateServiceId(options.serviceId);
    const collision = existing.find((service) => service.id.toLowerCase() === id.toLowerCase());
    if (collision) {
      throw new Error(`REVA team server service "${collision.id}" is already running (PID ${collision.pid}).`);
    }
  } else {
    id = generateServiceId(existing.map((service) => service.id), { env });
  }
  const paths = servicePaths(id, { env });

  const admin = await prepareTeamAdmin({
    dataDir: options.dataDir,
    adminPassword: options.adminPassword,
    adminUser: options.adminUser,
    env,
    input: process.stdin,
    output: stdout,
  });
  fs.mkdirSync(paths.stateDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(paths.stateDir, 0o700);
  } catch {
    // Not supported on Windows.
  }
  if (options.serviceId) fs.rmSync(paths.stateFile, { force: true });

  const childArgs = [
    path.join(PACKAGE_ROOT, 'bin', 'reva.js'),
    'server',
    '--host', host,
    '--port', String(port),
    '--data-dir', admin.dataDir,
  ];
  if (tlsCert) childArgs.push('--tls-cert', tlsCert, '--tls-key', tlsKey);

  const childEnv = {
    ...env,
    REVA_DATA_DIR: admin.dataDir,
    REVA_ADMIN_USER: admin.username,
    REVA_SERVER_SERVICE_ID: id,
    REVA_SERVER_STATE_DIR: paths.stateDir,
    REVA_SERVER_SERVICE_LOG_FILE: paths.logFile,
  };
  if (admin.password) {
    childEnv.ADMIN_PASSWORD = admin.password;
  } else {
    delete childEnv.ADMIN_PASSWORD;
    delete childEnv.REVA_ADMIN_PASSWORD;
  }
  if (!isLoopbackHost(host) && !tlsCert) {
    stderr.write('Warning: REVA is listening on a non-loopback address without TLS. Put it behind an HTTPS reverse proxy or use --tls-cert/--tls-key.\n');
  }

  let logFd;
  let child;
  try {
    logFd = fs.openSync(paths.logFile, 'w', 0o600);
    child = spawnImpl(process.execPath, childArgs, {
      cwd: PACKAGE_ROOT,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd, 'ipc'],
      env: childEnv,
    });
  } finally {
    if (logFd !== undefined) {
      try {
        fs.closeSync(logFd);
      } catch {
        // Already closed.
      }
    }
  }

  let service;
  try {
    const timeoutMs = Number(env.REVA_SERVER_START_TIMEOUT_MS) || 60_000;
    service = await waitForServiceReady(child, { timeoutMs });
  } catch (error) {
    try {
      if (child?.exitCode === null && !child.killed) child.kill('SIGTERM');
    } catch {
      // It may have exited already.
    }
    if (child?.pid) removeServiceStateIfOwned(paths.stateFile, child.pid);
    const logTail = tailFile(paths.logFile, 12);
    const message = logTail
      ? `${error.message}\nRecent server log (${paths.logFile}):\n${logTail}`
      : `${error.message}\nLog: ${paths.logFile}`;
    throw new Error(message);
  }

  try {
    child.removeAllListeners();
    child.on('error', () => {});
  } catch {
    // Keep detaching even if listeners were already removed.
  }
  try {
    child.disconnect();
  } catch {
    // The IPC channel may already be closed.
  }
  try {
    child.unref();
  } catch {
    // The detached service is already running and recorded in its state file.
  }

  const lines = ['', 'REVA server mode is ready.'];
  lines.push(`  Service ID:  ${service.id}`);
  lines.push(`  Team server: ${service.url}`);
  lines.push(`  Data:        ${service.dataDir}`);
  lines.push(`  ${service.accountsLine || 'Accounts:    existing team accounts'}`);
  if (service.logFile) lines.push(`  Log:         ${service.logFile}`);
  lines.push('');
  stdout.write(lines.join('\n') + '\n');
  return service;
}

function formatServiceStatus(service) {
  const lines = [
    `  Service ID:  ${service.id}`,
    `  Status:      running (PID ${service.pid})`,
    `  Team server: ${service.url}`,
    `  Data:        ${service.dataDir}`,
    `  ${service.accountsLine || 'Accounts:    existing team accounts'}`,
  ];
  if (service.startedAt) lines.push(`  Started:     ${service.startedAt}`);
  if (service.logFile) lines.push(`  Log:         ${service.logFile}`);
  return lines.join('\n');
}

export function showTeamServiceStatus(options, { env = process.env, stdout = process.stdout } = {}) {
  if (options.serviceId) {
    const id = validateServiceId(options.serviceId);
    const service = findManagedService(id, { env });
    if (!service) throw new Error(`REVA team server service "${id}" is not running.`);
    stdout.write(`${formatServiceStatus(service)}\n`);
    return 0;
  }
  const services = listManagedServices({ env });
  if (!services.length) {
    stdout.write('No REVA team server services are running.\n');
    return 0;
  }
  const heading = services.length === 1
    ? 'REVA team server service:'
    : `REVA team server services (${services.length}):`;
  stdout.write(`${heading}\n\n${services.map(formatServiceStatus).join('\n\n')}\n`);
  return 0;
}

export async function stopTeamService(options, { env = process.env, stdout = process.stdout } = {}) {
  let targets;
  if (options.serviceId) {
    const id = validateServiceId(options.serviceId);
    const service = findManagedService(id, { env });
    if (!service) throw new Error(`REVA team server service "${id}" is not running.`);
    targets = [service];
  } else {
    targets = listManagedServices({ env });
    if (!targets.length) throw new Error('No REVA team server services are running.');
    if (targets.length > 1) {
      throw new Error(
        `Multiple REVA team server services are running (${targets.map((service) => service.id).join(', ')}). Pass a service id to stop.`
      );
    }
  }
  const timeoutMs = Number(env.REVA_SERVER_STOP_TIMEOUT_MS) || 10_000;
  for (const service of targets) {
    await stopManagedService(service, { timeoutMs });
    const paths = servicePaths(service.id, { env });
    removeServiceStateIfOwned(paths.stateFile, service.pid);
    const lines = [
      '',
      'REVA team server stopped.',
      `  Service ID:  ${service.id}`,
      `  Team server: ${service.url}`,
      '',
    ];
    stdout.write(lines.join('\n') + '\n');
  }
}

async function reportServiceStartupError(error, env) {
  if (!env.REVA_SERVER_SERVICE_ID || typeof process.send !== 'function' || !process.connected) return;
  const message = String(error?.message || error);
  await new Promise((resolve) => {
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 500);
    try {
      process.send({ type: 'error', message }, done);
    } catch {
      done();
    }
  });
  try {
    if (process.connected) process.disconnect();
  } catch {
    // Ignore a closed IPC channel.
  }
}

export async function main(argv = process.argv.slice(2), io = {}) {
  const { stdout = process.stdout, stderr = process.stderr, env = process.env } = io;
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    stderr.write(`Error: ${error.message}\nRun "reva --help" for usage.\n`);
    return 2;
  }
  if (options.version) {
    stdout.write(`${appVersion()}\n`);
    return 0;
  }
  if (options.help || options.command === 'help') {
    stdout.write(usage(appVersion()));
    return 0;
  }
  try {
    if (options.command === 'client') {
      const result = await launchClient({ options, env, stdout, stderr });
      return result.code;
    }
    if (options.command === 'server' && options.action === 'start') {
      await startTeamService(options, { env, stdout, stderr });
      return 0;
    }
    if (options.command === 'server' && options.action === 'status') {
      return showTeamServiceStatus(options, { env, stdout });
    }
    if (options.command === 'server' && options.action === 'stop') {
      await stopTeamService(options, { env, stdout });
      return 0;
    }
    await runTeamMode(options, { env, stdout, stderr });
    return 0;
  } catch (error) {
    await reportServiceStartupError(error, env);
    stderr.write(`Error: ${error.message || error}\n`);
    return 1;
  }
}

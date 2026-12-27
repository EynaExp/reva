import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
  reva server [options]      Run the team server for web and desktop clients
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

Options (client):
  --server <url>             Open the desktop client directly at this server
  --config <file>            Import a login config JSON (server, username, password)
  --debug                    Enable WebKit developer extras

Environment:
  ADMIN_PASSWORD             Non-interactive first-run admin password
  REVA_DATA_DIR              Same as --data-dir
  REVA_CLIENT_BIN            Override the desktop client binary
  REVA_CLIENT_CONFIG         Override the desktop client login config path

Examples:
  reva web --port 8080
  reva server --host 0.0.0.0 --port 3000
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
]);
const CLIENT_FLAGS = new Set(['serverUrl']);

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
      const value = parseValueFlag(flag, eq > 0 && arg.startsWith('--') ? arg.slice(eq + 1) : argv[++i], options);
      options[VALUE_FLAGS.get(flag)] = value;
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
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }

  if (!options.command) options.command = 'web';
  if (!['web', 'server', 'client', 'help'].includes(options.command)) {
    throw new Error(`Unknown mode "${options.command}". Use web, server or client.`);
  }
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
  const args = [...(options.clientArgs || [])];
  if (options.serverUrl) args.push('--server', options.serverUrl);
  const child = spawnImpl(binary, args, { stdio: 'inherit', env });
  // The GUI process detaches from the shell on Windows; keep the CLI attached
  // everywhere so terminal logs and exit codes stay visible.
  return await new Promise((resolve, reject) => {
    child.once('error', (err) => reject(new Error(`Could not start REVA client: ${err.message}`)));
    child.once('exit', (code, signal) => resolve({ code: code ?? (signal ? 1 : 0), signal, missing: false }));
  });
}

async function runTeamMode(options, { env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  const mode = options.command === 'server' ? 'server' : 'web';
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
    }
    if (signal) process.exitCode = 0;
  };
  process.once('SIGINT', () => { shutdown('SIGINT').finally(() => process.exit(0)); });
  process.once('SIGTERM', () => { shutdown('SIGTERM').finally(() => process.exit(0)); });

  try {
    runtime = await serverModule.startRevaServer({ host, port, tlsCert, tlsKey });
  } catch (error) {
    await serverModule.stopRevaServer(runtime).catch(() => {});
    throw error;
  }

  const lines = ['', `REVA ${mode} mode is ready.`];
  lines.push(`  Team server: ${runtime.url}`);
  if (mode === 'web') lines.push(`  Web UI:      ${runtime.url}`);
  lines.push(`  Data:        ${admin.dataDir}`);
  if (admin.bootstrap && !admin.password && !env.ADMIN_PASSWORD && !env.REVA_ADMIN_PASSWORD) {
    lines.push(`  Admin:       read the one-time password from ${path.join(admin.dataDir, 'bootstrap-admin-password')}`);
  } else if (admin.bootstrap && (admin.password || env.ADMIN_PASSWORD || env.REVA_ADMIN_PASSWORD)) {
    lines.push(`  Admin:       ${admin.username} (password supplied during setup)`);
  } else {
    lines.push('  Accounts:    existing team accounts');
  }
  if (mode === 'web') lines.push('  Desktop client: point REVA Client at the team server address above.');
  lines.push('');
  stdout.write(lines.join('\n') + '\n');
  return runtime;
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
    await runTeamMode(options, { env, stdout, stderr });
    return 0;
  } catch (error) {
    stderr.write(`Error: ${error.message || error}\n`);
    return 1;
  }
}

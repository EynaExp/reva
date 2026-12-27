import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SERVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;

export function validateServiceId(value) {
  const id = String(value ?? '').trim();
  if (!SERVICE_ID_PATTERN.test(id)) {
    throw new Error(
      'Service id must be 1-48 characters using letters, numbers, "-" or "_", starting with a letter or number.'
    );
  }
  return id;
}

/** Directory holding background team-server state and log files. */
export function serviceStateDir({ env = process.env, platform = process.platform } = {}) {
  const override = String(env.REVA_SERVER_STATE_DIR || '').trim();
  if (override) return path.resolve(override);

  if (platform === 'win32') {
    const base = String(env.LOCALAPPDATA || env.APPDATA || '').trim();
    if (base) return path.join(path.resolve(base), 'reva', 'services');
    const profile = String(env.USERPROFILE || env.HOME || '').trim();
    if (profile) {
      return path.join(path.resolve(profile), 'AppData', 'Local', 'reva', 'services');
    }
    return path.join(os.tmpdir(), 'reva-services');
  }

  const xdgState = String(env.XDG_STATE_HOME || '').trim();
  if (xdgState) return path.join(path.resolve(xdgState), 'reva', 'services');
  const home = String(env.HOME || '').trim();
  if (home) return path.join(path.resolve(home), '.local', 'state', 'reva', 'services');
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';
  return path.join(os.tmpdir(), `reva-services-${uid}`);
}

export function servicePaths(id, options = {}) {
  const stateDir = serviceStateDir(options);
  return {
    stateDir,
    stateFile: path.join(stateDir, `${id}.json`),
    logFile: path.join(stateDir, `${id}.log`),
  };
}

function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Windows and some filesystems do not support POSIX modes.
  }
}

export function writeServiceState(state, options = {}) {
  if (!state || typeof state !== 'object') throw new Error('Invalid service state.');
  const id = validateServiceId(state.id);
  const { stateDir, stateFile } = servicePaths(id, options);
  ensurePrivateDir(stateDir);
  const temporary = `${stateFile}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify({ ...state, id }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, stateFile);
  return stateFile;
}

function parseServiceStateFile(file, expectedId) {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
    if (typeof state.id !== 'string' || state.id !== expectedId) return null;
    if (!SERVICE_ID_PATTERN.test(state.id)) return null;
    if (!Number.isInteger(state.pid) || state.pid <= 0) return null;
    if (typeof state.url !== 'string' || typeof state.dataDir !== 'string') return null;
    return state;
  } catch {
    return null;
  }
}

/** Linux /proc start tick used to distinguish a live service from a recycled PID. */
export function readProcStartTime(pid) {
  if (process.platform !== 'linux') return null;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const end = stat.lastIndexOf(')');
    if (end === -1) return null;
    const fields = stat.slice(end + 2).trim().split(/\s+/);
    return fields[19] || null;
  } catch {
    return null;
  }
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function isManagedServiceAlive(state) {
  if (!state || !isProcessAlive(state.pid)) return false;
  if (state.pidStartTime) {
    const current = readProcStartTime(state.pid);
    if (current && String(current) !== String(state.pidStartTime)) return false;
  }
  return true;
}

function removeStateFile(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // Ignore cleanup failures; a stale state file is pruned on the next query.
  }
}

export function removeServiceStateIfOwned(file, pid) {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (state && state.pid === pid) {
      removeStateFile(file);
      return true;
    }
  } catch {
    // Missing or unreadable state is already effectively removed.
  }
  return false;
}

/** List running background services, pruning state left by dead processes. */
export function listManagedServices({ env = process.env, platform = process.platform, prune = true } = {}) {
  const stateDir = serviceStateDir({ env, platform });
  let entries;
  try {
    entries = fs.readdirSync(stateDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const services = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const id = entry.name.slice(0, -'.json'.length);
    if (!SERVICE_ID_PATTERN.test(id)) continue;
    const file = path.join(stateDir, entry.name);
    const state = parseServiceStateFile(file, id);
    if (!state) {
      if (prune) removeStateFile(file);
      continue;
    }
    if (!isManagedServiceAlive(state)) {
      if (prune) removeStateFile(file);
      continue;
    }
    services.push({ ...state, stateFile: file });
  }
  services.sort((a, b) => {
    const started = String(a.startedAt || '').localeCompare(String(b.startedAt || ''));
    return started || a.id.localeCompare(b.id);
  });
  return services;
}

export function findManagedService(id, { env = process.env, platform = process.platform } = {}) {
  const normalized = validateServiceId(id);
  const { stateFile } = servicePaths(normalized, { env, platform });
  const state = parseServiceStateFile(stateFile, normalized);
  if (!state) return null;
  if (!isManagedServiceAlive(state)) {
    removeStateFile(stateFile);
    return null;
  }
  return { ...state, stateFile };
}

export function generateServiceId(existingIds = [], options = {}) {
  const taken = new Set(Array.from(existingIds, (id) => String(id).toLowerCase()));
  for (let attempt = 0; attempt < 32; attempt++) {
    const id = crypto.randomBytes(4).toString('hex');
    if (taken.has(id)) continue;
    const { stateFile } = servicePaths(id, options);
    if (!fs.existsSync(stateFile)) return id;
  }
  throw new Error('Could not allocate a REVA team server service id.');
}

export function tailFile(file, maxLines = 12) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-maxLines)
      .join('\n');
  } catch {
    return '';
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Ask a background service to stop and wait for it to exit. */
export async function stopManagedService(state, { timeoutMs = 10_000, pollMs = 100 } = {}) {
  if (!isManagedServiceAlive(state)) return { stopped: false, alreadyStopped: true };
  try {
    process.kill(state.pid, 'SIGTERM');
  } catch (error) {
    if (error?.code !== 'ESRCH') {
      throw new Error(`Could not stop service "${state.id}": ${error.message}`);
    }
    return { stopped: false, alreadyStopped: true };
  }

  const deadline = Date.now() + Math.max(100, timeoutMs);
  while (Date.now() < deadline) {
    if (!isManagedServiceAlive(state)) return { stopped: true, alreadyStopped: false };
    await delay(pollMs);
  }

  if (isManagedServiceAlive(state)) {
    try {
      process.kill(state.pid, 'SIGKILL');
    } catch (error) {
      if (error?.code !== 'ESRCH') {
        throw new Error(`Could not stop service "${state.id}": ${error.message}`);
      }
    }
    const killDeadline = Date.now() + 2_000;
    while (Date.now() < killDeadline && isManagedServiceAlive(state)) await delay(50);
  }
  if (isManagedServiceAlive(state)) {
    throw new Error(`Service "${state.id}" did not stop.`);
  }
  return { stopped: true, alreadyStopped: false };
}

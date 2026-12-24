import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { sanitizeRelativePath } from './fileUtils.js';
import { getSandboxRuntime, getEgressConfig, getSandboxImage } from './auth.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
// Keep cleanup local to the data store when several REVA installations share Docker.
const owner = process.env.REVA_INSTANCE_ID || createHash('sha256')
  .update(path.resolve(process.env.REVA_DATA_DIR || path.join(PROJECT_ROOT, 'data'))).digest('hex');
const sandboxLabel = `io.reva.sandbox.owner=${owner}`;

const SANDBOX_IMAGE = 'reva-sandbox:latest';
const MCP_IMAGE = 'reva-mcp:latest';
export const ZWORD_IMAGE = process.env.REVA_ZWORD_IMAGE || 'reva-zword:latest';
let zwordAvailable = false;
export const hasZwordImage = () => zwordAvailable && process.env.REVA_ZWORD_ENABLED !== '0';
const zwordWorkers = new Map();
const MAX_BUFFER = 16 * 1024 * 1024;

// Uploaded files live in INPUT_ROOT and are what the user sent; WORK_ROOT is
// the agent's own persistent scratch space (venvs, cloned tools, gdb scripts)
// and survives container restarts.
export const INPUT_ROOT = '/workspace/input';
export const WORK_ROOT = '/workspace/work';

const SECCOMP_PROFILE = path.join(PROJECT_ROOT, 'security', 'seccomp-reva.json');

// Shared hardening for every container we create. The custom seccomp profile
// denies kernel/module/namespace attacks while still allowing ptrace, which
// gdb needs. /tmp and the home directory stay writable through small tmpfs
// mounts so package installs and build tools work without a writable rootfs.
const BASE_HARDENING = [
  '--label', sandboxLabel,
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
  '--security-opt', `seccomp=${SECCOMP_PROFILE}`,
  '--tmpfs', '/tmp:rw,nosuid,size=128m,uid=10001,gid=10001',
  '--tmpfs', '/home/sandbox:rw,nosuid,size=128m,uid=10001,gid=10001',
];

const HARDENING = ['--network=none', ...BASE_HARDENING];
const readOnly = (network) => (network ? [] : ['--read-only']);

function egressFlags(network) {
  if (!network) return [];
  const config = getEgressConfig();
  if (!config.enabled) return [];
  const proxy = `http://host.docker.internal:${config.port}`;
  return [
    // apt/pip need to switch users and own cache paths; only granted when the
    // admin has explicitly enabled network/package installs.
    '--cap-add=DAC_OVERRIDE', '--cap-add=CHOWN', '--cap-add=SETUID', '--cap-add=SETGID',
    '--add-host', 'host.docker.internal:host-gateway',
    '-e', `HTTP_PROXY=${proxy}`,
    '-e', `HTTPS_PROXY=${proxy}`,
    '-e', `http_proxy=${proxy}`,
    '-e', `https_proxy=${proxy}`,
    '-e', 'NO_PROXY=localhost,127.0.0.1,::1',
  ];
}

// Used by optional third-party MCP containers with the same baseline policy.
export { HARDENING as CONTAINER_HARDENING };

async function docker(args, options = {}) {
  return execFileAsync('docker', args, { maxBuffer: MAX_BUFFER, ...options });
}

async function imageExists(image) {
  try {
    await docker(['image', 'inspect', image]);
    return true;
  } catch {
    return false;
  }
}

async function resourceExists(kind, name) {
  if (!name) return false;
  try { await docker([kind, 'inspect', name]); return true; }
  catch { return false; }
}

async function buildImage(dockerfile, tag) {
  await docker(['build', '-f', dockerfile, '-t', tag, '.'], { cwd: PROJECT_ROOT });
}

/**
 * Builds the two images once:
 *  - reva-sandbox: bare isolated container that only holds the uploaded file
 *  - reva-mcp:     container with the `rea` binary used for analysis
 */
export async function ensureImages() {
  const result = { built: [] };

  if (!(await imageExists(SANDBOX_IMAGE))) {
    await buildImage('Dockerfile.sandbox', SANDBOX_IMAGE);
    result.built.push(SANDBOX_IMAGE);
  }
  if (!(await imageExists(MCP_IMAGE))) {
    await buildImage('Dockerfile.mcp', MCP_IMAGE);
    result.built.push(MCP_IMAGE);
  }

  // Zword is optional and built explicitly; its absence never delays chat startup.
  zwordAvailable = process.env.REVA_ZWORD_ENABLED !== '0' && await imageExists(ZWORD_IMAGE);

  return {
    ...result,
    sandboxImage: SANDBOX_IMAGE,
    mcpImage: MCP_IMAGE,
    zwordImage: hasZwordImage() ? ZWORD_IMAGE : null,
  };
}

async function removeByName(kind, name) {
  if (!name) return;
  try {
    await docker([kind, 'rm', '-f', name]);
  } catch {
    // already gone
  }
}

/**
 * Normalize uploads into { hostFilePath, relPath } entries. `files` takes
 * precedence; the legacy single-file arguments are kept for compatibility.
 */
function normalizeEntries({ files, hostFilePath, filename }) {
  const source = Array.isArray(files) && files.length
    ? files
    : [{ hostFilePath, relPath: filename }];
  return source.map((entry) => ({
    hostFilePath: entry.hostFilePath,
    relPath: sanitizeRelativePath(entry.relPath || entry.name || filename || 'sample.bin', filename),
  }));
}

/**
 * `docker cp` preserves the host file's mode and owner. The sandbox user cannot
 * chmod host-owned files (root inside the container has no CAP_FOWNER), so files
 * must be readable on the host before they are copied in. For older volumes
 * whose files are already 0600, round-trip only unreadable files through a
 * private host temp file with mode 0644.
 */
export async function ensureInputFilesReadable(sandbox, files) {
  for (const file of files || []) {
    if (!file?.path) continue;
    const readable = await docker(['exec', sandbox, 'test', '-r', file.path]).then(() => true, () => false);
    if (readable) continue;
    const temp = path.join(os.tmpdir(), `reva-perm-${randomUUID()}`);
    try {
      await docker(['cp', `${sandbox}:${file.path}`, temp]);
      await fs.chmod(temp, 0o644);
      await docker(['cp', temp, `${sandbox}:${file.path}`]);
    } catch (err) {
      console.error(`Could not repair permissions for ${file.path}: ${err.message}`);
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
    }
  }
}

// When a folder is dropped, the analysis target should be the file a person
// would open first: a known entry point, then the largest file.
const ENTRY_POINTS = [
  'package.json', 'cargo.toml', 'go.mod', 'pyproject.toml', 'setup.py', 'pom.xml',
  'build.gradle', 'cmakelists.txt', 'makefile', 'dockerfile',
  'main.rs', 'main.go', 'main.py', 'main.c', 'main.cpp', 'main.cc', 'main.js', 'main.ts',
  'index.js', 'index.ts', 'app.js', 'app.py', 'server.js', 'readme.md',
];

export function pickPrimary(files) {
  if (!Array.isArray(files) || !files.length) return null;
  if (files.length === 1) return files[0];
  const rank = (file) => {
    const name = String(file?.name || path.posix.basename(file?.relPath || '')).toLowerCase();
    const index = ENTRY_POINTS.indexOf(name);
    return index === -1 ? ENTRY_POINTS.length : index;
  };
  return [...files].sort((a, b) =>
    rank(a) - rank(b) ||
    (Number(b.size) || 0) - (Number(a.size) || 0) ||
    String(a.relPath).localeCompare(String(b.relPath))
  )[0];
}

/** Copy files into /workspace/input and return their manifest with sizes. */
async function copyEntries(sandbox, entries) {
  if (entries.length > 1) return copyEntryTree(sandbox, entries);

  const entry = entries[0];
  const dest = `/workspace/input/${entry.relPath}`;
  const dir = path.posix.dirname(dest);
  if (dir !== '/workspace/input') {
    await docker(['exec', sandbox, 'mkdir', '-p', dir]);
  }
  await fs.chmod(entry.hostFilePath, 0o644).catch(() => {});
  await docker(['cp', entry.hostFilePath, `${sandbox}:${dest}`]);
  const { stdout } = await docker(['exec', sandbox, 'stat', '-c', '%s', dest]);
  return [{
    name: path.posix.basename(entry.relPath),
    relPath: entry.relPath,
    path: dest,
    size: Number(stdout.trim()) || 0,
  }];
}

/**
 * A dropped folder can hold hundreds of files. One `docker cp` of a staged
 * tree is far faster than a cp+stat pair per file, and it keeps every nested
 * path intact.
 */
async function copyEntryTree(sandbox, entries) {
  const staging = await fs.mkdtemp(path.join(os.tmpdir(), 'reva-upload-'));
  try {
    const manifest = [];
    for (const entry of entries) {
      const relPath = sanitizeRelativePath(entry.relPath);
      const dest = path.join(staging, relPath);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(entry.hostFilePath, dest);
      await fs.chmod(dest, 0o644).catch(() => {});
      const { size } = await fs.stat(dest);
      manifest.push({ name: path.posix.basename(relPath), relPath, path: `/workspace/input/${relPath}`, size });
    }
    await docker(['cp', `${staging}${path.sep}.`, `${sandbox}:/workspace/input`]);
    return manifest;
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Per-session sandbox:
 *  1. a dedicated Docker volume holds all uploaded files
 *  2. a minimal, network-isolated sandbox container receives them via `docker cp`
 *  3. a separate REA MCP container mounts the same volume and analyzes the primary
 *
 * All files live only inside the isolated volume, never in a shared host
 * directory, and both containers are network-less with all capabilities dropped.
 */
export async function createSandbox({ sessionId, hostFilePath, filename, files, network = false }) {
  await ensureImages();
  const image = getSandboxImage();
  const runtime = await runtimeFlags();
  const egress = egressFlags(network);

  const entries = normalizeEntries({ files, hostFilePath, filename });
  const id = sessionId.slice(0, 8);
  const volume = `reva-vol-${id}`;
  const workVolume = `reva-work-${id}`;
  const sandbox = `reva-sbx-${id}`;
  const mcp = `reva-mcp-${id}`;

  const info = {
    volume,
    workVolume,
    sandbox,
    mcp,
    network: Boolean(network),
    sandboxImage: image,
    mcpImage: MCP_IMAGE,
  };

  try {
    await docker(['volume', 'create', '--label', sandboxLabel, volume]);
    await docker(['volume', 'create', '--label', sandboxLabel, workVolume]);

    // 1. Isolated sandbox container that owns the file volume.
    await docker([
      'run', '-d',
      '--name', sandbox,
      // Network is isolated by default; only an explicit admin opt-in allows
      // the agent to install packages inside the sandbox.
      ...(network ? HARDENING.slice(1) : HARDENING),
      ...readOnly(network),
      // Compiling a patch/keygen needs more headroom than just holding a file.
      network ? '--memory=1g' : '--memory=512m',
      '--cpus=1',
      network ? '--pids-limit=256' : '--pids-limit=64',
      '-v', `${volume}:/workspace/input`,
      '-v', `${workVolume}:/workspace/work`,
      ...egress,
      image,
    ]);

    // Named volumes are root-owned; the sandbox user must be able to write its
    // own workspace (uploads stay read-only by convention, not by mount flags).
    await docker(['exec', '-u', 'root', sandbox, 'chown', '-R', 'sandbox:sandbox', WORK_ROOT])
      .catch(() => {});

    // 2. Copy every uploaded file into the sandbox volume (not a host bind mount).
    const manifest = await copyEntries(sandbox, entries);
    const primary = pickPrimary(manifest) || manifest[0];

    // 3. REA MCP container shares the volume read-write so tools such as `unpack`
    //    or `generate_dossier` can emit artifacts, still with no network access.
    await docker([
      'run', '-d',
      '--name', mcp,
      ...runtime,
      ...HARDENING,
      '--read-only',
      '--memory=1g',
      '--cpus=2',
      '--pids-limit=128',
      '-v', `${volume}:/workspace/input`,
      MCP_IMAGE,
    ]);

    // 4. Prove the analyzer can see the primary file before starting MCP.
    const { stdout } = await docker(['exec', mcp, 'stat', '-c', '%s', primary.path]);
    const primarySize = Number(stdout.trim()) || primary.size;

    return {
      ...info,
      filename: primary.name,
      targetPath: primary.path,
      files: manifest,
      fileCount: manifest.length,
      sizeInSandbox: manifest.reduce((sum, file) => sum + file.size, 0) || primarySize,
      isolation: {
        network: network ? 'bridge (admin-enabled for package installs)' : 'none',
        capabilities: 'all dropped',
        noNewPrivileges: true,
        sandboxMemory: network ? '1g' : '512m',
        mcpMemory: '1g',
        runtime: runtime.length ? 'gvisor (runsc)' : 'runc',
        seccomp: 'custom deny-list profile',
        rootFilesystem: network ? 'writable (network installs)' : 'read-only + tmpfs',
        egress: network
          ? (egress.length ? `allowlist proxy at host.docker.internal:${getEgressConfig().port}` : 'direct bridge')
          : 'none',
        fileLocation: `volume ${volume}:/workspace/input (not host bind mount)`,
        workLocation: `volume ${workVolume}:${WORK_ROOT} (persists across restarts)`,
      },
    };
  } catch (err) {
    await removeSandbox(info);
    throw new Error(`Failed to create sandbox: ${err.message}`);
  }
}

/** Add more files to an existing session volume, keeping the same containers. */
export async function appendFilesToSandbox(info, files) {
  if (!info?.sandbox) throw new Error('Missing sandbox info');
  if (!Array.isArray(files) || !files.length) return [];

  const { stdout } = await docker(['inspect', '-f', '{{.State.Running}}', info.sandbox]);
  const wasRunning = stdout.trim() === 'true';
  if (!wasRunning) await docker(['start', info.sandbox]);

  try {
    return await copyEntries(info.sandbox, files);
  } finally {
    if (!wasRunning) await docker(['stop', '-t', '2', info.sandbox]).catch(() => {});
  }
}

/** Remove one file (and its leanrea disassembly dump) from the session volume. */
export async function removeFileFromSandbox(info, relPath) {
  if (!info?.sandbox) throw new Error('Missing sandbox info');
  const clean = sanitizeRelativePath(relPath);
  const dest = `/workspace/input/${clean}`;

  const { stdout } = await docker(['inspect', '-f', '{{.State.Running}}', info.sandbox]);
  const wasRunning = stdout.trim() === 'true';
  if (!wasRunning) await docker(['start', info.sandbox]);

  try {
    await docker(['exec', info.sandbox, 'rm', '-f', '--', dest]);
    await docker(['exec', info.sandbox, 'rm', '-f', '--', `${dest}.leanrea-dis.txt`]).catch(() => {});
    const parent = path.posix.dirname(dest);
    if (parent !== '/workspace/input') {
      await docker(['exec', info.sandbox, 'rmdir', '--', parent]).catch(() => {});
    }
  } finally {
    if (!wasRunning) await docker(['stop', '-t', '2', info.sandbox]).catch(() => {});
  }
}

/** Runtimes Docker knows about (used by the gVisor admin switch). */
export async function availableRuntimes() {
  try {
    const { stdout } = await docker(['info', '--format', '{{json .Runtimes}}']);
    return Object.keys(JSON.parse(stdout));
  } catch {
    return [];
  }
}

/** Extra docker flags for the selected isolation runtime. */
export async function runtimeFlags() {
  if (getSandboxRuntime() !== 'gvisor') return [];
  const runtimes = await availableRuntimes();
  if (!runtimes.includes('runsc')) {
    throw new Error('gVisor is enabled but the "runsc" runtime is not registered with Docker. Install runsc and add it /etc/docker/daemon.json, then restart Docker.');
  }
  return ['--runtime=runsc'];
}

/** Start previously stopped containers (keeps the same volume and names). */
export async function startSandbox(info) {
  if (!info) throw new Error('Missing sandbox info');
  if (!info.volume) throw new Error('This saved session has no file-volume metadata and cannot be resumed safely. Re-upload its original files to create a new session.');
  if (!(await resourceExists('volume', info.volume))) {
    const err = new Error(`The saved session file volume "${info.volume}" is missing.`);
    err.code = 'SESSION_VOLUME_MISSING';
    throw err;
  }

  let sandboxRecreated = false;
  let mcpRecreated = false;
  if (info.sandbox) {
    if (!(await resourceExists('container', info.sandbox))) {
      await recreateSandboxContainer(info);
      sandboxRecreated = true;
    } else {
      // Sessions created before the work volume existed need a one-time rebuild
      // of the sandbox container so /workspace/work is actually mounted.
      const rebuilt = await ensureWorkVolume(info);
      if (rebuilt) sandboxRecreated = true;
      else {
        try { await docker(['start', info.sandbox]); }
        catch (err) { if (!/already started/i.test(err.message)) throw err; }
      }
    }
  }
  if (info.mcp) {
    if (!(await resourceExists('container', info.mcp))) {
      await recreateMcpContainer(info);
      mcpRecreated = true;
    } else {
    try {
      await docker(['start', info.mcp]);
    } catch (err) {
      if (!/already started/i.test(err.message)) throw err;
    }
    }
  }
  const expectedFiles = info.files?.length ? info.files : (info.targetPath ? [{ path: info.targetPath }] : []);
  if (info.sandbox) await ensureInputFilesReadable(info.sandbox, expectedFiles);
  for (const file of expectedFiles) {
    try { await docker(['exec', info.sandbox, 'test', '-f', file.path]); }
    catch {
      const err = new Error(`The saved session file "${file.relPath || file.path}" is missing from its Docker volume.`);
      err.code = 'SESSION_FILES_MISSING';
      throw err;
    }
  }
  return { ...await sandboxStatus(info), recreated: { sandbox: sandboxRecreated, mcp: mcpRecreated } };
}

/** Remove only session containers so a saved file volume can be reattached. */
export async function removeSessionContainers(info) {
  if (!info) return;
  await Promise.allSettled([
    removeZwordContainer(info),
    removeByName('container', info.mcp),
    removeByName('container', info.sandbox),
  ]);
}

/** Reuse a network-isolated CLI worker and the session's persistent analysis store. */
export async function ensureZwordContainer(info) {
  if (!info?.sandbox || !info.volume) throw new Error('No file sandbox is available for Zword.');
  const name = info.zword ||= `reva-zword-${createHash('sha256').update(info.volume).digest('hex').slice(0, 16)}`;
  if (!zwordWorkers.has(name)) {
    const pending = (async () => {
      await ensureWorkVolume(info);
      if (await resourceExists('container', name)) {
        await docker(['start', name]);
      } else {
        await docker([
          'run', '-d', '--name', name, ...HARDENING, ...await runtimeFlags(), '--read-only',
          '--memory=512m', '--cpus=1', '--pids-limit=64',
          '-v', `${info.volume}:${INPUT_ROOT}:ro`, '-v', `${info.workVolume}:${WORK_ROOT}`,
          '--entrypoint', '/usr/bin/sleep', ZWORD_IMAGE, 'infinity',
        ]);
      }
      return name;
    })();
    zwordWorkers.set(name, pending);
    pending.catch(() => { if (zwordWorkers.get(name) === pending) zwordWorkers.delete(name); });
  }
  return zwordWorkers.get(name);
}

export async function removeZwordContainer(info) {
  if (!info?.zword) return;
  const name = info.zword;
  await zwordWorkers.get(name)?.catch(() => {});
  zwordWorkers.delete(name);
  await removeByName('container', name);
}

/**
 * Make sure the sandbox container has a persistent /workspace/work mount.
 * Returns true when the container had to be recreated (it is then running).
 */
export async function ensureWorkVolume(info) {
  if (!info?.sandbox) return false;

  const id = info.sandbox.replace(/^reva-sbx-/, '');
  if (!info.workVolume) info.workVolume = `reva-work-${id}`;

  try {
    await docker(['volume', 'create', '--label', sandboxLabel, info.workVolume]);
  } catch {
    // volume already exists
  }

  let mounted = false;
  try {
    const { stdout } = await docker([
      'inspect', '-f', '{{range .Mounts}}{{.Destination}} {{end}}', info.sandbox,
    ]);
    mounted = stdout.trim().split(/\s+/).includes(WORK_ROOT);
  } catch {
    // container is gone; nothing to migrate here
    return false;
  }

  if (!mounted) {
    await recreateSandboxContainer(info);
    return true;
  }

  // Best effort: keep the volume writable for the sandbox user.
  await docker(['exec', '-u', 'root', info.sandbox, 'chown', '-R', 'sandbox:sandbox', WORK_ROOT])
    .catch(() => {});
  return false;
}

/**
 * Recreate only the sandbox container (same volumes, same network policy).
 * Used to add the work volume to sessions created before it existed.
 */
export async function recreateSandboxContainer(info) {
  if (!info?.volume || !info?.sandbox) throw new Error('Missing sandbox info');
  const name = info.sandbox;

  let network = info.network;
  if (typeof network !== 'boolean') {
    try {
      const { stdout } = await docker(['inspect', '-f', '{{.HostConfig.NetworkMode}}', name]);
      network = stdout.trim() !== 'none';
    } catch {
      network = false;
    }
  }

  if (!info.workVolume) info.workVolume = `reva-work-${name.replace(/^reva-sbx-/, '')}`;
  await docker(['volume', 'create', '--label', sandboxLabel, info.workVolume]).catch(() => {});

  const runtime = await runtimeFlags();
  const egress = egressFlags(network);
  await docker(['rm', '-f', name]).catch(() => {});

  await docker([
    'run', '-d',
    '--name', name,
    ...runtime,
    ...(network ? HARDENING.slice(1) : HARDENING),
    ...readOnly(network),
    ...egress,
    network ? '--memory=1g' : '--memory=512m',
    '--cpus=1',
    network ? '--pids-limit=256' : '--pids-limit=64',
    '-v', `${info.volume}:/workspace/input`,
    '-v', `${info.workVolume}:${WORK_ROOT}`,
    info.sandboxImage || getSandboxImage(),
  ]);

  await docker(['exec', '-u', 'root', name, 'chown', '-R', 'sandbox:sandbox', WORK_ROOT])
    .catch(() => {});

  info.network = network;
  return { ...info, network };
}

/** Stop containers without deleting them or their volume. */
export async function stopSandbox(info) {
  if (!info) return;
  await removeZwordContainer(info);
  await Promise.all([info.mcp, info.sandbox].filter(Boolean).map(async (name) => {
    try {
      await docker(['stop', '-t', '1', name]);
    } catch {
      // already stopped
    }
  }));
}

/** Recreate only the MCP container with the current image, keeping the file volume. */
export async function recreateMcpContainer(info) {
  if (!info?.volume || !info?.mcp) throw new Error('Missing sandbox info');
  const name = info.mcp;
  const runtime = await runtimeFlags();
  await docker(['rm', '-f', name]).catch(() => {});

  await docker([
    'run', '-d',
    '--name', name,
    ...runtime,
    ...HARDENING,
    '--read-only',
    '--memory=1g',
    '--cpus=2',
    '--pids-limit=128',
    '-v', `${info.volume}:/workspace/input`,
    MCP_IMAGE,
  ]);

  return { ...info, mcp: name, mcpImage: MCP_IMAGE };
}

export async function removeSandbox(info) {
  if (!info) return;
  await Promise.allSettled([
    removeZwordContainer(info),
    removeByName('container', info.mcp),
    removeByName('container', info.sandbox),
  ]);
  for (const volume of [info.volume, info.workVolume].filter(Boolean)) {
    try {
      await docker(['volume', 'rm', '-f', volume]);
    } catch {
      // volume already gone or busy
    }
  }
}

export async function sandboxStatus(info) {
  if (!info) return { running: false };
  try {
    const [sandboxExists, mcpExists] = await Promise.all([
      resourceExists('container', info.sandbox), resourceExists('container', info.mcp),
    ]);
    const [sandboxState, mcpState] = await Promise.all([
      sandboxExists ? docker(['inspect', '-f', '{{.State.Running}}', info.sandbox]).then(r => r.stdout.trim() === 'true') : false,
      mcpExists ? docker(['inspect', '-f', '{{.State.Running}}', info.mcp]).then(r => r.stdout.trim() === 'true') : false,
    ]);
    const containers = [sandboxState && info.sandbox, mcpState && info.mcp].filter(Boolean);
    return {
      running: Boolean(info.sandbox && info.mcp && sandboxState && mcpState),
      sandboxRunning: sandboxState,
      mcpRunning: mcpState,
      sandboxExists,
      mcpExists,
      containers,
    };
  } catch (err) {
    return { running: false, error: err.message };
  }
}

export async function cleanupOrphanContainers(keepContainers = [], keepVolumes = []) {
  // Legacy, unlabeled resources can belong to a different installation.
  const keepNames = new Set(keepContainers.filter(Boolean));
  const keepVols = new Set(keepVolumes.filter(Boolean));

  try {
    const { stdout } = await docker(['ps', '-a', '--filter', `label=${sandboxLabel}`, '--format', '{{.Names}}']);
    const names = stdout.split('\n').filter(name => /^reva-(sbx|mcp|xmcp|zword)-/.test(name));
    for (const name of names) {
      if (!keepNames.has(name)) await removeByName('container', name);
    }
  } catch {
    // docker unavailable
  }

  try {
    const { stdout } = await docker(['volume', 'ls', '--filter', `label=${sandboxLabel}`, '--format', '{{.Name}}']);
    const volumes = stdout.split('\n').filter(name => /^reva-(vol|work)-/.test(name));
    for (const name of volumes) {
      if (!keepVols.has(name)) {
        try {
          await docker(['volume', 'rm', '-f', name]);
        } catch {
          // volume still in use
        }
      }
    }
  } catch {
    // docker unavailable
  }
}

export async function removeSessionFiles(dir) {
  if (!dir) return;
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

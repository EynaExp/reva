import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { formatBytes } from './fileUtils.js';
import { getSandboxTools } from './auth.js';
import { saveRecord } from './sessionStore.js';
import { ensureWorkVolume, hasZwordImage } from './container.js';
import { ENTROPY_SCRIPT, entropyChart } from './entropy.js';
import { isZwordTool, runZwordTool, zwordToolDefinitions } from './zwordTools.js';

const execFileAsync = promisify(execFile);
const INPUT_ROOT = '/workspace/input';
const WORK_ROOT = '/workspace/work';
const RUNS_ROOT = `${WORK_ROOT}/.runs`;
const EXPORTS_ROOT = `${WORK_ROOT}/exports`;
const SAFE_TARGET = /^\/workspace\/input\/[A-Za-z0-9._@+/-]+$/;
const SAFE_SANDBOX_PATH = /^\/workspace\/(?:input|work)\/[A-Za-z0-9._@+/-]+$/;
const OUTPUT_FILE = (target) => `${target}.leanrea-dis.txt`;

const SANDBOX_TOOLS = new Set([
  'sandbox_exec',
  'sandbox_exec_start',
  'sandbox_exec_poll',
  'sandbox_exec_kill',
  'sandbox_install',
  'sandbox_share',
  'sandbox_diff',
  'sandbox_fetch',
  'sandbox_ps',
  'sandbox_kill',
  'sandbox_ports',
]);

/** True for tools implemented in this process rather than by the REA MCP. */
export function isLocalTool(name) {
  return typeof name === 'string' && (name.startsWith('leanrea_') || SANDBOX_TOOLS.has(name) || isZwordTool(name));
}

/** Tool definitions the model may see; sandbox tools only when enabled. */
export function availableLeanreaTools() {
  const sandboxEnabled = getSandboxTools().enabled;
  return leanreaToolDefinitions.filter(tool => (sandboxEnabled || !SANDBOX_TOOLS.has(tool.name)) && (!isZwordTool(tool.name) || hasZwordImage()));
}

const pathProperty = {
  path: { type: 'string', description: 'Optional file path inside /workspace/input (defaults to the active target).' },
};

export const leanreaToolDefinitions = [
  ...zwordToolDefinitions,
  {
    name: 'leanrea_files',
    description: 'List every file in this session package with its path and size. Use this to decide which file to inspect next.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'leanrea_inventory',
    description: 'Fast first recon exactly like the leanrea workflow: file type, printable strings, and imports/headers. Run this before disassembly.',
    inputSchema: { type: 'object', properties: { ...pathProperty } },
  },
  {
    name: 'leanrea_checksec',
    description: 'Statically inspect an ELF file for common hardening indicators using readelf: PIE, NX, RELRO, stack-canary symbols, and fortified imports. Does not execute the file; missing symbols are indicators, not proof that protection is absent.',
    inputSchema: { type: 'object', properties: { ...pathProperty } },
  },
  {
    name: 'leanrea_entropy',
    description: 'Compute Shannon byte entropy from the actual uploaded file without executing it. Returns overall entropy, SHA-256, and up to 128 contiguous windows covering the whole file, plus a ready-to-display reva-chart block. Include that block unchanged in your answer when the user asks for an entropy graph. High entropy alone does not prove encryption or packing.',
    inputSchema: { type: 'object', properties: {
      ...pathProperty,
      windowSize: { type: 'integer', minimum: 256, maximum: 16777216, description: 'Desired window in bytes (default 4096). Increased automatically when necessary to cover the file in at most 128 points; actual window size is reported.' },
    } },
  },
  {
    name: 'leanrea_strings',
    description: 'Search printable strings in the target using a regex (grep -E). Returns bounded output.',
    inputSchema: {
      type: 'object',
      properties: {
        ...pathProperty,
        pattern: { type: 'string', description: 'grep -E pattern, e.g. password|complete|GoodBoy' },
        limit: { type: 'number', description: 'max lines (default 80, max 300)' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'leanrea_disasm',
    description: 'Dump Intel-syntax disassembly once to a file in the sandbox, then grep it with leanrea_grep. Returns the dump path and size.',
    inputSchema: { type: 'object', properties: { ...pathProperty } },
  },
  {
    name: 'leanrea_grep',
    description: 'Grep the dumped disassembly (or the raw target) for a regex with optional context. Slice output; never read the whole dump.',
    inputSchema: {
      type: 'object',
      properties: {
        ...pathProperty,
        pattern: { type: 'string', description: 'grep -E pattern' },
        source: { type: 'string', enum: ['disasm', 'target'], description: 'default: disasm' },
        context: { type: 'number', description: 'context lines before/after (default 2)' },
        limit: { type: 'number', description: 'max lines (default 120, max 400)' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'leanrea_ropgadget',
    description: 'Search the target for ROP gadgets with ROPgadget (static scan; the target is not executed). Optionally filter gadgets by include/exclude regex, depth or an address range. Returns bounded gadget lines.',
    inputSchema: {
      type: 'object',
      properties: {
        ...pathProperty,
        only: { type: 'string', description: 'Regex of instructions a gadget must contain, e.g. "pop|ret" or "syscall".' },
        filter: { type: 'string', description: 'Regex of instructions to exclude, e.g. "leave|jmp".' },
        depth: { type: 'integer', minimum: 1, maximum: 30, description: 'Max gadget instruction count (default 10).' },
        range: { type: 'string', description: 'Hex address range like "0x1000-0x2000" or a single address "0x1000".' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Max gadget lines (default 100).' },
      },
    },
  },
  {
    name: 'leanrea_one_gadget',
    description: 'Find one-shot execve("/bin/sh") gadgets and their constraints in a libc ELF using one_gadget (static scan; the target is not executed). Pair with leanrea_ropgadget for ret2libc work.',
    inputSchema: {
      type: 'object',
      properties: {
        ...pathProperty,
        limit: { type: 'integer', minimum: 1, maximum: 400, description: 'Max output lines (default 120, max 400).' },
      },
    },
  },
  {
    name: 'leanrea_binwalk',
    description: 'Scan the target for embedded files, archives, firmware headers and compression signatures with binwalk (static). With extract=true, unpack recognized payloads into a directory under /workspace/work and list the extracted files.',
    inputSchema: {
      type: 'object',
      properties: {
        ...pathProperty,
        extract: { type: 'boolean', description: 'Extract recognized payloads into a /workspace/work directory (default false).' },
      },
    },
  },
  {
    name: 'leanrea_xxd',
    description: 'Hex dump a byte range of the target with xxd (default first 256 bytes, max 8192). Useful for headers, embedded blobs and planning binary patches.',
    inputSchema: {
      type: 'object',
      properties: {
        ...pathProperty,
        offset: { type: 'string', description: 'Start byte offset, decimal or 0x-prefixed hex (default 0).' },
        length: { type: 'integer', minimum: 1, maximum: 8192, description: 'Number of bytes to dump (default 256, max 8192).' },
      },
    },
  },
  {
    name: 'sandbox_exec',
    description: 'Run a shell command inside this session\'s sandbox (working directory /workspace/work). Uploaded files are at /workspace/input. Synchronous: max 120 s. For gdb sessions, angr, fuzzing or anything longer use sandbox_exec_start + sandbox_exec_poll. Python 3, gcc, binutils, gdb (+ gdb-gef / gdb-peda), radare2, ROPgadget, ropper, one_gadget, pwntools, binwalk, upx, hexdump, checksec, nasm, volatility3 and z3/capstone/pefile are preinstalled.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'shell command to run in /workspace/work' },
        timeout: { type: 'number', description: 'timeout in seconds (default 30, max 120)' },
      },
      required: ['command'],
    },
  },
  {
    name: 'sandbox_exec_start',
    description: 'Start a long-running command in the background (gdb, angr, hashcat, builds, servers). Returns a runId; use sandbox_exec_poll to read output and the exit code, sandbox_exec_kill to stop it. Working directory /workspace/work.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'shell command to run in /workspace/work' },
        timeout: { type: 'number', description: 'kill after this many seconds (default 600, max 3600)' },
      },
      required: ['command'],
    },
  },
  {
    name: 'sandbox_exec_poll',
    description: 'Read the state and recent output of a run started with sandbox_exec_start. Returns state (running/exited), exit code, elapsed time and the tail of stdout/stderr. Poll every few seconds; do not spin.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'runId returned by sandbox_exec_start' },
        stdoutBytes: { type: 'number', description: 'tail size for stdout (default 8000, max 60000)' },
        stderrBytes: { type: 'number', description: 'tail size for stderr (default 4000, max 30000)' },
      },
      required: ['runId'],
    },
  },
  {
    name: 'sandbox_exec_kill',
    description: 'Stop a run started with sandbox_exec_start (kills the whole process group).',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'runId returned by sandbox_exec_start' },
      },
      required: ['runId'],
    },
  },
  {
    name: 'sandbox_install',
    description: 'Install pip or apt packages inside the sandbox (e.g. a missing solver library). Requires the admin option "Sandbox network" and a session created after it was enabled.',
    inputSchema: {
      type: 'object',
      properties: {
        manager: { type: 'string', enum: ['pip', 'apt'], description: 'pip (Python) or apt (system packages)' },
        packages: { type: 'string', description: 'package names, e.g. "angr" or "radare2"' },
      },
      required: ['packages'],
    },
  },
  {
    name: 'sandbox_share',
    description: 'Share files from the sandbox with the user. Pass one path, or several paths to bundle them into a zip. Paths may be in /workspace/work or /workspace/input. Returns a download link to put in the answer as a Markdown link.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path (absolute, or relative to /workspace/work)' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Several files; they are zipped into one download' },
        name: { type: 'string', description: 'Optional archive/file name, e.g. "keygen.zip"' },
        description: { type: 'string', description: 'Short description shown next to the download link' },
      },
    },
  },
  {
    name: 'sandbox_diff',
    description: 'Produce a unified diff between two files (e.g. the original binary and your patched copy), save it as a .patch file, share it and return the diff text.',
    inputSchema: {
      type: 'object',
      properties: {
        original: { type: 'string', description: 'Original file path' },
        patched: { type: 'string', description: 'Patched file path' },
        name: { type: 'string', description: 'Optional patch filename (default diff.patch)' },
      },
      required: ['original', 'patched'],
    },
  },
  {
    name: 'sandbox_fetch',
    description: 'Download a URL into /workspace/work (needs admin-enabled sandbox network). Use it for wordlists, scripts, tools or challenge files. Returns size and sha256.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'http(s) URL to download' },
        path: { type: 'string', description: 'Destination path, relative to /workspace/work (default: filename from the URL)' },
        maxBytes: { type: 'number', description: 'Maximum download size in bytes (default 50 MB, max 200 MB)' },
      },
      required: ['url'],
    },
  },
  {
    name: 'sandbox_ps',
    description: 'List processes running inside the sandbox (pid, ppid, state, elapsed, cpu, command).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'sandbox_kill',
    description: 'Kill a process inside the sandbox by pid (use sandbox_ps to find it). Sends TERM, or KILL when force is true.',
    inputSchema: {
      type: 'object',
      properties: {
        pid: { type: 'number', description: 'Process id from sandbox_ps' },
        force: { type: 'boolean', description: 'Use SIGKILL instead of SIGTERM' },
      },
      required: ['pid'],
    },
  },
  {
    name: 'sandbox_ports',
    description: 'List listening TCP ports inside the sandbox with the owning pid, useful for local servers and web challenges.',
    inputSchema: { type: 'object', properties: {} },
  },
];

function cleanPattern(pattern, fallback = '.') {
  const value = typeof pattern === 'string'
    ? pattern.replace(/[`'$\\"\\]/g, '').slice(0, 240)
    : fallback;
  return value || fallback;
}

function cleanRegexArg(value, max = 160) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\r\n\0]/g, '').trim().slice(0, max);
}

function parseNonNegativeInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const raw = typeof value === 'number' ? String(value) : String(value).trim();
  if (!/^(?:0x[0-9a-f]+|\d+)$/i.test(raw)) return null;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

function parseAddressRange(value) {
  const match = String(value || '').trim().match(/^0x([0-9a-f]+)(?:-0x([0-9a-f]+))?$/i);
  if (!match) return null;
  const start = BigInt(`0x${match[1]}`);
  const end = match[2] ? BigInt(`0x${match[2]}`) : start;
  if (end < start) return null;
  return `0x${start.toString(16)}-0x${end.toString(16)}`;
}

function bounded(value, limit = 16000) {
  const text = String(value || '');
  return text.length > limit ? text.slice(0, limit) + `\n... [truncated; ${text.length} total chars]` : text;
}

function checksecReport(output) {
  const text = String(output || '');
  const type = text.match(/^\s*Type:\s+(\S+)(?:\s+\(([^)]*)\))?/m);
  if (!type || /not an ELF|wrong magic bytes|failed to read file header/i.test(text)) {
    return {
      ok: false,
      text: 'ELF hardening checks require an ELF file. This target did not produce a readable ELF header.\n' + bounded(text, 1200),
    };
  }

  const machine = text.match(/^\s*Machine:\s+(.+)$/m)?.[1]?.trim() || 'unknown';
  const stackLine = text.split('\n').find((line) => /GNU_STACK/.test(line));
  let nx = 'Unknown (GNU_STACK header missing)';
  if (stackLine) {
    const fields = stackLine.trim().split(/\s+/);
    if (fields.includes('RWE')) nx = 'Disabled (executable GNU_STACK)';
    else if (fields.includes('RW') || fields.includes('R')) nx = 'Enabled (non-executable GNU_STACK)';
  }

  const hasRelro = /\bGNU_RELRO\b/.test(text);
  const bindNow = /\(BIND_NOW\)|\(FLAGS\).*\bBIND_NOW\b|\(FLAGS_1\).*\bNOW\b/.test(text);
  const relro = !hasRelro ? 'None detected' : bindNow ? 'Full (GNU_RELRO + BIND_NOW/NOW)' : 'Partial (GNU_RELRO; no BIND_NOW/NOW detected)';
  const interpreter = /Requesting program interpreter:/.test(text);
  const elfType = type[1];
  const pie = elfType === 'EXEC'
    ? 'No (ET_EXEC)'
    : elfType === 'DYN' && interpreter
      ? 'Likely yes (ET_DYN with an interpreter)'
      : elfType === 'DYN'
        ? 'Ambiguous (ET_DYN without an interpreter; may be a shared object)'
        : `Unknown (ELF type ${elfType})`;

  const canary = /\b__stack_chk_(?:fail|guard)(?:@|\b)/.test(text)
    ? 'Detected (__stack_chk symbol reference)'
    : 'Not detected (stripped/static binaries may hide this indicator)';
  const fortifyImports = [...new Set(text.match(/\b__[A-Za-z0-9_]+_chk\b/g) || [])].slice(0, 20);
  const fortify = fortifyImports.length ? fortifyImports.join(', ') : 'No fortified imports detected';

  return {
    ok: true,
    text: [
      'Static ELF hardening indicators (readelf; the binary was not executed)',
      `Type: ${elfType}${type[2] ? ` (${type[2]})` : ''}`,
      `Architecture: ${machine}`,
      `PIE: ${pie}`,
      `NX: ${nx}`,
      `RELRO: ${relro}`,
      `Stack canary: ${canary}`,
      `Fortify: ${fortify}`,
      'Note: these are static indicators; absent symbols or headers do not prove a protection is absent.',
    ].join('\n'),
  };
}

async function dockerExec(container, args) {
  const { stdout, stderr } = await execFileAsync('docker', ['exec', container, ...args], {
    maxBuffer: 4 * 1024 * 1024,
  });
  return String(stdout || '') + (stderr ? `\n[stderr] ${stderr}` : '');
}

/** Resolve an optional package path, confined to /workspace/input. */
export function safeInputTarget(value) {
  const normalized = path.posix.normalize(String(value || '').trim());
  return SAFE_TARGET.test(normalized) ? normalized : null;
}

function resolveTarget(session, requested) {
  const active = session?.activeTarget || session?.analysis?.activeTarget || session?.container?.targetPath || '';
  const value = typeof requested === 'string' ? requested.trim() : '';
  if (!value) {
    const safeActive = safeInputTarget(active);
    if (!safeActive) throw new Error('No active target. Choose a file path inside /workspace/input.');
    return safeActive;
  }

  const normalized = path.posix.isAbsolute(value)
    ? path.posix.normalize(value)
    : path.posix.normalize(path.posix.join(INPUT_ROOT, value));

  if (!safeInputTarget(normalized)) {
    throw new Error('Path must be a plain file path inside /workspace/input.');
  }
  return normalized;
}

const ZIP_SCRIPT = [
  'import sys, zipfile',
  "z = zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED)",
  'for i in range(2, len(sys.argv), 2):',
  '    z.write(sys.argv[i], sys.argv[i + 1])',
  'z.close()',
].join('\n');

const PORTS_SCRIPT = [
  'import glob, os, re',
  'owners = {}',
  "for p in glob.glob('/proc/[0-9]*/fd/*'):",
  '    try:',
  '        target = os.readlink(p)',
  '    except OSError:',
  '        continue',
  "    m = re.match(r'socket:\\[(\\d+)\\]', target)",
  '    if m:',
  "        owners[m.group(1)] = p.split('/')[2]",
  'rows = set()',
  "for table in ('/proc/net/tcp', '/proc/net/tcp6'):",
  '    try:',
  "        lines = open(table).read().splitlines()[1:]",
  '    except OSError:',
  '        continue',
  '    for line in lines:',
  '        parts = line.split()',
  "        if len(parts) < 10 or parts[3] != '0A':",
  '            continue',
  "        ip, port = parts[1].split(':')",
  '        rows.add((int(port, 16), owners.get(parts[9], \'-\'), ip))',
  "print('PORT\\tPID\\tADDRESS')",
  'for port, pid, ip in sorted(rows):',
  "    print(f'{port}\\t{pid}\\t{ip}')",
].join('\n');

/** Resolve a path confined to /workspace/work or /workspace/input. */
function resolveSandboxFile(requested) {
  const value = String(requested || '').trim();
  if (!value) throw new Error('A file path is required.');
  const abs = path.posix.normalize(value.startsWith('/') ? value : path.posix.join(WORK_ROOT, value));
  if (!SAFE_SANDBOX_PATH.test(abs)) {
    throw new Error('Path must be a plain file inside /workspace/work or /workspace/input.');
  }
  const root = abs.startsWith(`${WORK_ROOT}/`) ? 'work' : 'input';
  const base = root === 'work' ? WORK_ROOT : INPUT_ROOT;
  return { abs, root, rel: abs.slice(base.length + 1) };
}

/** Keep a user/model supplied name plain and give it the expected extension. */
function safeFileName(requested, fallback, ext = '') {
  let name = String(requested || '').trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '');
  if (!name) name = fallback;
  if (ext && !name.toLowerCase().endsWith(ext)) name += ext;
  return name;
}

/** Only allow plain public http(s) URLs from sandbox_fetch. */
function assertPublicUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || '').trim());
  } catch {
    throw new Error('Invalid URL.');
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('Only http and https URLs are allowed.');
  const host = url.hostname.toLowerCase();
  const bareHost = host.replace(/^\[|\]$/g, '');
  const privateIpv6 = net.isIP(bareHost) === 6 && (
    bareHost === '::1' || bareHost === '::' || bareHost.startsWith('fc')
    || bareHost.startsWith('fd') || bareHost.startsWith('fe8')
    || bareHost.startsWith('fe9') || bareHost.startsWith('fea') || bareHost.startsWith('feb')
    || bareHost.startsWith('::ffff:127.') || bareHost.startsWith('::ffff:10.')
    || bareHost.startsWith('::ffff:192.168.') || bareHost.startsWith('::ffff:172.')
  );
  const priv = host === 'localhost' || host.endsWith('.localhost')
    || host === 'host.docker.internal' || host.endsWith('.docker.internal') || privateIpv6
    || host === '0.0.0.0' || /^127\./.test(host) || /^10\./.test(host)
    || /^192\.168\./.test(host) || /^169\.254\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (priv) throw new Error('Refusing to fetch a private or loopback address.');
  return url;
}

/** Register a sandbox file as a downloadable session artifact. */
async function shareArtifact(session, sandbox, { abs, root, rel, name, description }) {
  const stat = await execFileAsync('docker', ['exec', sandbox, 'stat', '-c', '%F|%s', abs], { maxBuffer: 65536 });
  const [type, sizeText] = String(stat.stdout).trim().split('|');
  if (!/regular/.test(type)) throw new Error(`Not a regular file: ${rel}`);
  const size = Number(sizeText) || 0;

  const { stdout: shaOut } = await execFileAsync('docker', ['exec', sandbox, 'sha256sum', abs], { maxBuffer: 65536 });
  const sha256 = String(shaOut).trim().split(/\s+/)[0] || '';

  const artifacts = Array.isArray(session.artifacts) ? session.artifacts : (session.artifacts = []);
  const existing = artifacts.find((a) => a.relPath === rel && (a.root || 'input') === root);
  let id = existing?.id || `a_${sha256.slice(0, 12) || Date.now().toString(16)}`;
  if (!existing && artifacts.some((a) => a.id === id)) {
    id = `a_${sha256.slice(0, 8)}${Date.now().toString(16).slice(-4)}`;
  }

  const artifact = {
    id,
    name: name || path.posix.basename(rel),
    relPath: rel,
    root,
    size,
    sha256,
    description: String(description || '').slice(0, 300),
    createdAt: existing?.createdAt || new Date().toISOString(),
  };
  if (existing) Object.assign(existing, artifact);
  else artifacts.push(artifact);
  saveRecord(session);

  const link = `/api/sessions/${session.id}/artifacts/${artifact.id}`;
  return {
    artifact,
    text: `Shared "${artifact.name}" (${formatBytes(size)}, sha256 ${sha256.slice(0, 16)}…)\nDownload link: ${link}\nGive this link to the user as a Markdown link, e.g. [${artifact.name}](${link}).`,
  };
}

/** Human/model readable summary of a finished synchronous command. */function describeExec({ exit, stdout, stderr, ms, timedOut = false }) {
  const head = `exit=${exit === null || exit === undefined ? 'unknown' : exit} · ${ms} ms${timedOut ? ' · timed out' : ''}`;
  const out = String(stdout || '').replace(/\s+$/, '');
  const err = String(stderr || '').replace(/\s+$/, '');
  const parts = [head];
  if (out) parts.push(`--- stdout ---\n${bounded(out, 12000)}`);
  if (err) parts.push(`--- stderr ---\n${bounded(err, 6000)}`);
  if (!out && !err) parts.push('(no output)');
  return parts.join('\n');
}

const RUN_ID = /^r_[a-f0-9]{8}$/;

function safeRunId(runId) {
  const value = String(runId || '').trim();
  if (!RUN_ID.test(value)) {
    throw new Error('Invalid runId. Use the id returned by sandbox_exec_start (format r_xxxxxxxx).');
  }
  return value;
}

function quote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** Package install runs as root so pip/apt files survive sandbox stop/start. */
export function sandboxInstallArgs(manager, packages, sandbox) {
  const command = manager === 'apt'
    ? `apt-get -o APT::Sandbox::User=root update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o APT::Sandbox::User=root install -y -qq --no-install-recommends ${packages}`
    : `(pip install --quiet --break-system-packages ${packages} 2>/dev/null || python3 -m pip install --quiet --break-system-packages ${packages})`;
  return ['exec', '-u', 'root', '-w', WORK_ROOT, sandbox, 'sh', '-c', command];
}

/** Start a detached command; output and exit code are written under .runs/. */
async function startRun(sandbox, command, timeoutSec) {
  const runId = `r_${crypto.randomBytes(4).toString('hex')}`;
  const base = `${RUNS_ROOT}/${runId}`;

  const runner = [
    '#!/bin/sh',
    `sh ${quote(`${base}.cmd`)} > ${quote(`${base}.out`)} 2> ${quote(`${base}.err`)}`,
    `echo $? > ${quote(`${base}.exit`)}`,
  ].join('\n');

  const cmdB64 = Buffer.from(command, 'utf8').toString('base64');
  const runnerB64 = Buffer.from(runner, 'utf8').toString('base64');
  const startedAt = Math.floor(Date.now() / 1000);

  const script = [
    `mkdir -p ${quote(RUNS_ROOT)}`,
    `printf '%s' '${cmdB64}' | base64 -d > ${quote(`${base}.cmd`)}`,
    `printf '%s' '${runnerB64}' | base64 -d > ${quote(`${base}.run`)}`,
    `printf '%s' ${startedAt} > ${quote(`${base}.start`)}`,
    `printf '%s' ${timeoutSec} > ${quote(`${base}.limit`)}`,
    `setsid sh ${quote(`${base}.run`)} < /dev/null > /dev/null 2>&1 &`,
    `echo $! > ${quote(`${base}.pid`)}`,
  ].join('\n');

  await execFileAsync('docker', ['exec', '-d', '-w', WORK_ROOT, sandbox, 'sh', '-c', script], {
    timeout: 15000,
  });

  return runId;
}

/** Read state, exit code and the tail of a detached run. */
async function readRun(sandbox, runId, outBytes, errBytes) {
  const base = `${RUNS_ROOT}/${runId}`;
  const script = [
    `cd ${quote(RUNS_ROOT)} 2>/dev/null || exit 0`,
    // Bound output on disk as well as in the reply (1 MB stdout / 512 KB stderr).
    `for pair in 'out:1048576' 'err:524288'; do`,
    '  stem=${pair%%:*}; cap=${pair##*:}; f="${runId}.$stem"',
    '  if [ -f "$f" ]; then',
    '    size=$(wc -c < "$f" 2>/dev/null || echo 0)',
    '    if [ "$size" -gt "$cap" ]; then',
    '      tail -c "$cap" "$f" > "$f.capped" && mv "$f.capped" "$f"',
    '    fi',
    '  fi',
    'done',
    `state=running; [ -f ${quote(`${base}.exit`)} ] && state=exited`,
    `code=$(cat ${quote(`${base}.exit`)} 2>/dev/null || true)`,
    `start=$(cat ${quote(`${base}.start`)} 2>/dev/null || echo 0)`,
    `limit=$(cat ${quote(`${base}.limit`)} 2>/dev/null || echo 600)`,
    'now=$(date +%s)',
    `outb=$(wc -c < ${quote(`${base}.out`)} 2>/dev/null || echo 0)`,
    `errb=$(wc -c < ${quote(`${base}.err`)} 2>/dev/null || echo 0)`,
    `echo "__META__|$state|$code|$((now-start))|$limit|$outb|$errb"`,
    'echo "__STDOUT__"',
    `tail -c ${outBytes} ${quote(`${base}.out`)} 2>/dev/null || true`,
    'echo "__STDERR__"',
    `tail -c ${errBytes} ${quote(`${base}.err`)} 2>/dev/null || true`,
  ].join('\n');

  const { stdout } = await execFileAsync('docker', ['exec', '-w', WORK_ROOT, sandbox, 'sh', '-c', script], {
    maxBuffer: 4 * 1024 * 1024,
  });

  const text = String(stdout || '');
  const metaLine = text.split('\n').find((line) => line.startsWith('__META__')) || '';
  const [, state = 'running', code = '', elapsed = '0', limit = '600', outb = '0', errb = '0'] =
    metaLine.trim().split('|');

  const iOut = text.indexOf('__STDOUT__');
  const iErr = text.indexOf('__STDERR__');
  const stdoutTail = iOut >= 0 && iErr > iOut
    ? text.slice(iOut + '__STDOUT__'.length, iErr)
    : '';
  const stderrTail = iErr >= 0 ? text.slice(iErr + '__STDERR__'.length) : '';

  return {
    state,
    exit: state === 'exited' && code !== '' ? Number(code) : null,
    elapsed: Number(elapsed) || 0,
    limit: Number(limit) || 600,
    outBytes: Number(outb) || 0,
    errBytes: Number(errb) || 0,
    stdout: stdoutTail.replace(/^\n/, '').replace(/\s+$/, ''),
    stderr: stderrTail.replace(/^\n/, '').replace(/\s+$/, ''),
  };
}

/** Kill a detached run's process group. */
async function killRun(sandbox, runId) {
  const base = `${RUNS_ROOT}/${runId}`;
  const script = [
    `pid=$(cat ${quote(`${base}.pid`)} 2>/dev/null || true)`,
    'if [ -n "$pid" ]; then',
    '  kill -TERM -"$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true',
    '  sleep 1',
    '  kill -KILL -"$pid" 2>/dev/null || true',
    'fi',
    `[ -f ${quote(`${base}.exit`)} ] || echo 143 > ${quote(`${base}.exit`)}`,
    'echo killed',
  ].join('\n');

  await execFileAsync('docker', ['exec', '-w', WORK_ROOT, sandbox, 'sh', '-c', script], {
    timeout: 15000,
  }).catch(() => {});
}

export async function runLeanreaTool(session, toolName, args = {}) {
  const sandbox = session?.container?.sandbox;

  if (isZwordTool(toolName)) {
    if (!hasZwordImage()) return { ok: false, text: 'Zword is not installed or is disabled. Build it with npm run build:zword, then restart REVA. Existing REA tools remain available.' };
    try { return await runZwordTool(session, toolName, args, resolveTarget(session, args.path)); }
    catch (error) { return { ok: false, text: error.message }; }
  }

  if (toolName === 'leanrea_entropy') {
    if (!sandbox) return { ok: false, text: 'No sandbox container is available for this session.' };
    try {
      const target = resolveTarget(session, args.path);
      const windowSize = args.windowSize ?? 4096;
      if (!Number.isInteger(windowSize) || windowSize < 256 || windowSize > 16777216) return { ok: false, text: 'windowSize must be an integer between 256 and 16777216 bytes.' };
      const { stdout } = await execFileAsync('docker', ['exec', sandbox, 'python3', '-I', '-S', '-c', ENTROPY_SCRIPT, target, String(windowSize), INPUT_ROOT], { maxBuffer: 65536, timeout: 60_000 });
      const result = JSON.parse(stdout);
      const chart = entropyChart(result);
      const summary = `File: ${target}\nSize: ${result.size} bytes; SHA-256: ${result.sha256}\nOverall Shannon entropy: ${result.overallEntropy} bits/byte.\nWindow: ${result.windowSize} bytes${result.windowSize !== windowSize ? ` (increased from ${windowSize} to cover the full file in at most 128 points)` : ''}; ${result.points.length} contiguous windows; final window may be shorter.\nThe graph shows each window's entropy at its starting file offset. High entropy alone does not prove encryption or packing.`;
      return { ok: true, text: `${summary}\n\nInclude this graph block unchanged in your answer:\n\n\`\`\`reva-chart\n${JSON.stringify(chart)}\n\`\`\`` };
    } catch (err) {
      return { ok: false, text: `Entropy analysis failed: ${String(err.stderr || err.message).trim().slice(-1600)}` };
    }
  }

  if (toolName === 'sandbox_share' || toolName === 'sandbox_diff') {
    const config = getSandboxTools();
    if (!config.enabled) {
      return { ok: false, text: 'File sharing is disabled. Ask an admin to enable "Agent sandbox tools".' };
    }
    if (!sandbox) return { ok: false, text: 'No sandbox container is available for this session.' };
    await ensureWorkVolume(session.container).catch(() => {});

    try {
      if (toolName === 'sandbox_diff') {
        const a = resolveSandboxFile(args.original);
        const b = resolveSandboxFile(args.patched);
        await execFileAsync('docker', ['exec', sandbox, 'mkdir', '-p', EXPORTS_ROOT]);
        const name = safeFileName(args.name, 'diff.patch', '.patch');
        const dest = `${EXPORTS_ROOT}/${name}`;

        try {
          await execFileAsync('docker', [
            'exec', '-w', WORK_ROOT, sandbox,
            'git', 'diff', '--no-index', '--no-color', '-u', `--output=${dest}`, a.abs, b.abs,
          ], { maxBuffer: 8 * 1024 * 1024 });
        } catch (err) {
          // git diff exits 1 when the files differ, which is the normal case.
          if (Number(err.code) !== 1) throw err;
        }

        const { stdout } = await execFileAsync('docker', ['exec', sandbox, 'cat', dest], {
          maxBuffer: 4 * 1024 * 1024,
        });
        const diffText = String(stdout || '');
        if (!diffText.trim()) return { ok: true, text: 'The files are identical; nothing to diff.' };

        const shared = await shareArtifact(session, sandbox, {
          abs: dest, root: 'work', rel: `exports/${name}`, name,
          description: String(args.description || 'Unified diff').slice(0, 300),
        });
        return {
          ok: true,
          text: `${bounded(diffText, 8000)}\n\n${shared.text}`,
        };
      }

      const requested = Array.isArray(args.paths) && args.paths.length
        ? args.paths
        : [args.path].filter(Boolean);
      if (!requested.length) return { ok: false, text: 'Provide path or paths.' };

      const files = requested.map((value) => resolveSandboxFile(value));
      for (const file of files) {
        const stat = await execFileAsync('docker', ['exec', sandbox, 'stat', '-c', '%F', file.abs], { maxBuffer: 65536 });
        if (!/regular/.test(String(stat.stdout))) {
          return { ok: false, text: `Not a regular file: ${file.abs}` };
        }
      }

      if (files.length === 1) {
        const file = files[0];
        const shared = await shareArtifact(session, sandbox, {
          ...file,
          name: args.name ? safeFileName(args.name, path.posix.basename(file.rel)) : undefined,
          description: args.description,
        });
        return { ok: true, text: shared.text };
      }

      await execFileAsync('docker', ['exec', sandbox, 'mkdir', '-p', EXPORTS_ROOT]);
      const name = safeFileName(args.name, `bundle-${Date.now().toString(36)}.zip`, '.zip');
      const dest = `${EXPORTS_ROOT}/${name}`;
      const argv = ['exec', '-w', WORK_ROOT, sandbox, 'python3', '-c', ZIP_SCRIPT, dest];
      const used = new Set();
      for (const file of files) {
        let arc = path.posix.basename(file.rel);
        if (used.has(arc)) arc = `${used.size}-${arc}`;
        used.add(arc);
        argv.push(file.abs, arc);
      }
      await execFileAsync('docker', argv, { maxBuffer: 1024 * 1024 });

      const shared = await shareArtifact(session, sandbox, {
        abs: dest, root: 'work', rel: `exports/${name}`, name,
        description: String(args.description || `${files.length} files`).slice(0, 300),
      });
      return { ok: true, text: shared.text };
    } catch (err) {
      return { ok: false, text: `Could not share: ${err.stderr || err.message}`.slice(0, 2000) };
    }
  }

  if (toolName === 'sandbox_fetch') {
    const config = getSandboxTools();
    if (!config.enabled) {
      return { ok: false, text: 'Sandbox command tools are disabled. Ask an admin to enable "Agent sandbox tools".' };
    }
    if (!config.network) {
      return { ok: false, text: 'Sandbox network is disabled. Ask an admin to enable "Sandbox network".' };
    }
    if (!sandbox) return { ok: false, text: 'No sandbox container is available for this session.' };

    let url;
    try {
      url = assertPublicUrl(args.url);
    } catch (err) {
      return { ok: false, text: err.message };
    }

    const maxBytes = Math.min(200 * 1024 * 1024, Math.max(1024, Number(args.maxBytes) || 50 * 1024 * 1024));
    let rel = String(args.path || '').trim();
    if (!rel) rel = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || 'download.bin');
    rel = rel.replace(/^\.?\//, '').replace(/[^A-Za-z0-9._@+/-]/g, '_');
    if (!rel || rel.split('/').includes('..')) return { ok: false, text: 'Invalid destination path.' };
    const abs = path.posix.join(WORK_ROOT, rel);

    try {
      await execFileAsync('docker', ['exec', sandbox, 'mkdir', '-p', path.posix.dirname(abs)]);
      await execFileAsync('docker', [
        'exec', '-w', WORK_ROOT, sandbox,
        'sh', '-c', 'curl -fsSL --max-time 120 "$1" | head -c "$2" > "$3"',
        'reva-download', url.href, String(maxBytes + 1), abs,
      ], { maxBuffer: 4 * 1024 * 1024, timeout: 180_000 });

      const { stdout: statOut } = await execFileAsync('docker', ['exec', sandbox, 'stat', '-c', '%s', abs]);
      const { stdout: shaOut } = await execFileAsync('docker', ['exec', sandbox, 'sha256sum', abs]);
      const size = Number(String(statOut).trim()) || 0;
      if (size > maxBytes) {
        await execFileAsync('docker', ['exec', sandbox, 'rm', '-f', abs]).catch(() => {});
        return { ok: false, text: `Download exceeds the ${formatBytes(maxBytes)} limit.` };
      }
      const sha256 = String(shaOut).trim().split(/\s+/)[0] || '';
      return {
        ok: true,
        text: `Downloaded ${url.href}\n→ ${abs} (${formatBytes(size)}, sha256 ${sha256.slice(0, 16)}…)\nShare it with sandbox_share {path:"${rel}"} if the user needs the file.`,
      };
    } catch (err) {
      await execFileAsync('docker', ['exec', sandbox, 'rm', '-f', abs]).catch(() => {});
      const detail = `${err.stderr || ''}${err.stdout || ''}`.trim();
      return { ok: false, text: `Download failed: ${err.message}${detail ? `\n${detail}` : ''}`.slice(0, 2000) };
    }
  }

  if (toolName === 'sandbox_ps' || toolName === 'sandbox_kill' || toolName === 'sandbox_ports') {
    const config = getSandboxTools();
    if (!config.enabled) {
      return { ok: false, text: 'Sandbox command tools are disabled. Ask an admin to enable "Agent sandbox tools".' };
    }
    if (!sandbox) return { ok: false, text: 'No sandbox container is available for this session.' };

    try {
      if (toolName === 'sandbox_ps') {
        const { stdout } = await execFileAsync('docker', [
          'exec', sandbox, 'sh', '-c',
          'ps -eo pid,ppid,stat,etime,pcpu,pmem,args --sort=-pcpu | head -n 40',
        ], { maxBuffer: 1024 * 1024 });
        return { ok: true, text: bounded(stdout || '(no processes)') };
      }

      if (toolName === 'sandbox_kill') {
        const pid = Number(args.pid);
        if (!Number.isInteger(pid) || pid <= 1) {
          return { ok: false, text: 'pid must be an integer greater than 1.' };
        }
        const signal = args.force ? 'KILL' : 'TERM';
        try {
          await execFileAsync('docker', ['exec', sandbox, 'kill', `-${signal}`, String(pid)]);
        } catch (err) {
          return { ok: false, text: `Could not kill ${pid}: ${err.stderr || err.message}` };
        }
        return { ok: true, text: `Sent SIG${signal} to ${pid}.` };
      }

      const { stdout } = await execFileAsync('docker', ['exec', sandbox, 'python3', '-c', PORTS_SCRIPT], {
        maxBuffer: 1024 * 1024,
      });
      return { ok: true, text: bounded(stdout || '(no listening TCP ports)') };
    } catch (err) {
      return { ok: false, text: `Process query failed: ${err.stderr || err.message}` };
    }
  }

  if (toolName === 'sandbox_exec' || toolName === 'sandbox_install'
      || toolName === 'sandbox_exec_start' || toolName === 'sandbox_exec_poll'
      || toolName === 'sandbox_exec_kill') {
    const config = getSandboxTools();
    if (!config.enabled) {
      return { ok: false, text: 'Sandbox command tools are disabled. Ask an admin to enable "Agent sandbox tools" in Admin → Global model.' };
    }
    if (!sandbox) return { ok: false, text: 'No sandbox container is available for this session.' };

    // Older sessions were created before /workspace/work existed; add the
    // mount on first use instead of failing with "cwd does not exist".
    await ensureWorkVolume(session.container).catch(() => {});

    const sandboxExec = async (argv, timeout) => execFileAsync('docker', [
      'exec', '-w', WORK_ROOT, sandbox, ...argv,
    ], { maxBuffer: 4 * 1024 * 1024, timeout });

    if (toolName === 'sandbox_exec_start') {
      const command = String(args.command || '').trim();
      if (!command) return { ok: false, text: 'A command is required.' };
      const timeoutSec = Math.min(3600, Math.max(5, Number(args.timeout) || 600));
      const runId = await startRun(sandbox, command, timeoutSec);
      return {
        ok: true,
        text: `Started ${runId} (timeout ${timeoutSec}s, cwd ${WORK_ROOT}).\nPoll it with sandbox_exec_poll {runId:"${runId}"} — wait a few seconds between polls.`,
      };
    }

    if (toolName === 'sandbox_exec_poll') {
      const runId = safeRunId(args.runId);
      const outBytes = Math.min(60000, Math.max(1000, Number(args.stdoutBytes) || 8000));
      const errBytes = Math.min(30000, Math.max(500, Number(args.stderrBytes) || 4000));
      let run = await readRun(sandbox, runId, outBytes, errBytes);
      let note = '';
      if (run.state === 'running' && run.elapsed > run.limit) {
        await killRun(sandbox, runId);
        note = `\n[timeout: run exceeded ${run.limit}s and was killed]`;
        run = await readRun(sandbox, runId, outBytes, errBytes);
      }
      const head = `runId=${runId} state=${run.state}`
        + (run.exit !== null ? ` exit=${run.exit}` : '')
        + ` elapsed=${run.elapsed}s limit=${run.limit}s`
        + ` stdout=${formatBytes(run.outBytes)} stderr=${formatBytes(run.errBytes)}`;
      const parts = [head];
      if (run.stdout) parts.push(`--- stdout (tail) ---\n${bounded(run.stdout, outBytes + 200)}`);
      if (run.stderr) parts.push(`--- stderr (tail) ---\n${bounded(run.stderr, errBytes + 200)}`);
      if (!run.stdout && !run.stderr) parts.push('(no output yet)');
      return { ok: run.state === 'exited' && run.exit === 0, text: parts.join('\n') + note };
    }

    if (toolName === 'sandbox_exec_kill') {
      const runId = safeRunId(args.runId);
      await killRun(sandbox, runId);
      return { ok: true, text: `Killed ${runId}.` };
    }

    if (toolName === 'sandbox_install') {
      if (!config.network) {
        return { ok: false, text: 'Sandbox network is disabled. Ask an admin to enable "Sandbox network" before installing packages.' };
      }
      const manager = args.manager === 'apt' ? 'apt' : 'pip';
      const packages = String(args.packages || '').trim();
      if (!packages || !/^[A-Za-z0-9._+,\-= ]+$/.test(packages)) {
        return { ok: false, text: 'Invalid package list. Use plain package names separated by spaces.' };
      }
      // Install into the container filesystem as root for both apt and pip.
      // `pip install --user` lands in the sandbox home tmpfs and is lost every
      // time an idle sandbox is stopped and started again, so the model ends up
      // reinstalling or abandoning the library on the next question.
      const dockerArgs = sandboxInstallArgs(manager, packages, sandbox);
      try {
        const { stdout, stderr } = await execFileAsync('docker', dockerArgs, {
          maxBuffer: 4 * 1024 * 1024, timeout: 300_000,
        });
        return { ok: true, text: bounded(`installed (${manager}): ${packages}\n${stdout}\n${stderr}`) };
      } catch (err) {
        const detail = `${err.stdout || ''}${err.stderr || ''}`;
        const hint = /ProxyError|Cannot connect to proxy/i.test(detail)
          ? '\nThe sandbox reached the REVA egress proxy address but the proxy refused or failed the connection. The admin must make REVA\'s allowlist proxy reachable from sandbox containers (port 3128; Compose publishes it).'
          : /Could not resolve|Temporary failure|Network is unreachable|Connection refused/.test(detail)
          ? '\nThe sandbox has no usable network. Start a new session after enabling "Sandbox network" (the setting only applies at container creation).'
          : '';
        return { ok: false, text: `${manager} install failed: ${err.message}\n${detail}${hint}`.slice(0, 4000) };
      }
    }

    const command = String(args.command || '').trim();
    if (!command) return { ok: false, text: 'A command is required.' };
    const timeout = Math.min(120, Math.max(1, Number(args.timeout) || 30)) * 1000;
    const startedAt = Date.now();
    try {
      const { stdout, stderr } = await sandboxExec(['sh', '-c', command], timeout);
      return { ok: true, text: describeExec({ exit: 0, stdout, stderr, ms: Date.now() - startedAt }) };
    } catch (err) {
      const exit = typeof err.code === 'number' ? err.code : null;
      return {
        ok: false,
        text: describeExec({
          exit,
          stdout: err.stdout || '',
          stderr: err.stderr || err.message,
          ms: Date.now() - startedAt,
          timedOut: err.killed === true,
        }),
      };
    }
  }

  const container = session?.container?.mcp;
  if (!container) throw new Error('No active sandbox for leanrea tools');

  if (toolName === 'leanrea_files') {
    const files = Array.isArray(session.files) && session.files.length
      ? session.files
      : (Array.isArray(session.analysis?.files) ? session.analysis.files : []);
    if (!files.length) return { ok: true, text: '(no files in this package)' };
    const text = files.map((file) => {
      const filePath = file.path || `${INPUT_ROOT}/${file.relPath || file.name}`;
      const marker = filePath === (session.activeTarget || session.container.targetPath) ? ' [active]' : '';
      return `${filePath}\t${formatBytes(file.size)}${marker}`;
    }).join('\n');
    return { ok: true, text: bounded(text) };
  }

  const target = resolveTarget(session, args.path);

  switch (toolName) {
    case 'leanrea_inventory': {
      const out = await dockerExec(container, [
        'sh', '-c',
        `echo '--- FILE'; file '${target}'; echo '--- STRINGS'; strings -a -n 6 '${target}' | head -120; echo '--- HEADERS/IMPORTS'; objdump -x '${target}' | grep -Ei 'file format|architecture|DLL Name|\\.dll|Entry|start address' | head -80`,
      ]);
      return { ok: true, text: bounded(out) };
    }

    case 'leanrea_checksec': {
      const { stdout, stderr } = await execFileAsync('docker', [
        'exec', container,
        'sh', '-c', [
          'printf "%s\\n" "--- ELF HEADER ---"',
          'readelf -hW "$1" 2>&1',
          'printf "\\n%s\\n" "--- PROGRAM HEADERS ---"',
          'readelf -lW "$1" 2>&1 | grep -E "GNU_STACK|GNU_RELRO|INTERP|Requesting program interpreter" || true',
          'printf "\\n%s\\n" "--- DYNAMIC FLAGS ---"',
          'readelf -dW "$1" 2>&1 | grep -E "BIND_NOW|FLAGS(_1)?" || true',
          'printf "\\n%s\\n" "--- PROTECTOR SYMBOLS ---"',
          'readelf -sW "$1" 2>&1 | grep -E "__stack_chk_(fail|guard)|__[A-Za-z0-9_]+_chk" | head -n 30 || true',
        ].join('\n'),
        'reva-checksec', target,
      ], { maxBuffer: 2 * 1024 * 1024, timeout: 30_000 });
      return checksecReport(String(stdout || '') + (stderr ? `\n[stderr] ${stderr}` : ''));
    }

    case 'leanrea_strings': {
      const pattern = cleanPattern(args.pattern);
      const limit = Math.min(300, Math.max(1, Number(args.limit) || 80));
      const out = await dockerExec(container, [
        'sh', '-c',
        `strings -a -n 4 '${target}' | grep -E -- '${pattern}' | head -n ${limit}`,
      ]);
      return { ok: true, text: bounded(out || '(no matching strings)') };
    }

    case 'leanrea_disasm': {
      const dumpPath = OUTPUT_FILE(target);
      const out = await dockerExec(container, [
        'sh', '-c',
        `objdump -d -M intel '${target}' > '${dumpPath}' 2>&1; wc -l '${dumpPath}'; head -n 12 '${dumpPath}'`,
      ]);
      const dumpLines = Number(String(out).match(/^\s*(\d+)\s+\//)?.[1] || 0);
      const failed = dumpLines <= 1 || /Permission denied|cannot open|No such file or directory/i.test(out);
      return { ok: !failed, text: bounded(`dump: ${dumpPath}\n${out}${failed ? '\nDisassembly failed; the dump contains an error instead of instructions.' : ''}`) };
    }

    case 'leanrea_grep': {
      const pattern = cleanPattern(args.pattern);
      const source = args.source === 'target' ? target : OUTPUT_FILE(target);
      const requestedContext = Number(args.context);
      const context = Number.isFinite(requestedContext) ? Math.min(12, Math.max(0, requestedContext)) : 2;
      const limit = Math.min(400, Math.max(1, Number(args.limit) || 120));
      const out = await dockerExec(container, [
        'sh', '-c',
        `grep -nE -C ${context} -- '${pattern}' '${source}' | head -n ${limit}`,
      ]);
      return { ok: true, text: bounded(out || '(no matches)') };
    }

    case 'leanrea_ropgadget': {
      if (!sandbox) return { ok: false, text: 'No sandbox container is available for this session.' };
      const depth = parseNonNegativeInt(args.depth, 10, 1, 30);
      if (depth === null) return { ok: false, text: 'depth must be an integer between 1 and 30.' };
      const limit = parseNonNegativeInt(args.limit, 100, 1, 500);
      if (limit === null) return { ok: false, text: 'limit must be an integer between 1 and 500.' };
      const only = cleanRegexArg(args.only);
      const filter = cleanRegexArg(args.filter);
      let range = '';
      if (args.range !== undefined && args.range !== null && String(args.range).trim() !== '') {
        range = parseAddressRange(args.range);
        if (!range) return { ok: false, text: 'range must be hex like 0x1000-0x2000 or 0x1000.' };
      }
      const ropArgs = ['--binary', target, '--depth', String(depth)];
      if (only) ropArgs.push('--only', only);
      if (filter) ropArgs.push('--filter', filter);
      if (range) ropArgs.push('--range', range);
      const script = [
        'set -u',
        'out=$(mktemp)',
        'err=$(mktemp)',
        "trap 'rm -f \"$out\" \"$err\"' EXIT",
        'timeout 60s ROPgadget "$@" >"$out" 2>"$err"',
        'rc=$?',
        `head -n ${limit} "$out"`,
        'if [ -s "$err" ]; then cat "$err" >&2; fi',
        'exit "$rc"',
      ].join('\n');
      try {
        const { stdout, stderr } = await execFileAsync('docker', [
          'exec', sandbox, 'sh', '-c', script, 'reva-rop', ...ropArgs,
        ], { maxBuffer: 2 * 1024 * 1024, timeout: 75_000 });
        const out = `${stdout || ''}${stderr ? `\n[stderr] ${stderr}` : ''}`.trim();
        return { ok: true, text: bounded(out || '(no ROP gadgets matched)', 16000) };
      } catch (err) {
        const detail = `${err.stdout || ''}${err.stderr || err.message}`.trim();
        if (/ROPgadget.*(?:not found|No such file)|failed to run command.*ROPgadget/i.test(detail)) {
          return { ok: false, text: 'ROPgadget is not installed in this sandbox image. Rebuild reva-sandbox:latest (or install it with sandbox_install when network is enabled).' };
        }
        return { ok: false, text: `ROPgadget failed: ${bounded(detail || String(err.message), 4000)}` };
      }
    }

    case 'leanrea_one_gadget': {
      if (!sandbox) return { ok: false, text: 'No sandbox container is available for this session.' };
      const limit = parseNonNegativeInt(args.limit, 120, 1, 400);
      if (limit === null) return { ok: false, text: 'limit must be an integer between 1 and 400.' };
      const script = [
        'set -u',
        'out=$(mktemp)',
        'err=$(mktemp)',
        "trap 'rm -f \"$out\" \"$err\"' EXIT",
        'timeout 60s one_gadget "$1" >"$out" 2>"$err"',
        'rc=$?',
        `head -n ${limit} "$out"`,
        'if [ -s "$err" ]; then cat "$err" >&2; fi',
        'exit "$rc"',
      ].join('\n');
      try {
        const { stdout, stderr } = await execFileAsync('docker', [
          'exec', sandbox, 'sh', '-c', script, 'reva-one-gadget', target,
        ], { maxBuffer: 1024 * 1024, timeout: 75_000 });
        const out = `${stdout || ''}${stderr ? `\n[stderr] ${stderr}` : ''}`.trim();
        return { ok: true, text: bounded(out || '(no one-gadgets found)', 12000) };
      } catch (err) {
        const detail = `${err.stdout || ''}${err.stderr || err.message}`.trim();
        if (/one_gadget.*(?:not found|No such file)|failed to run command.*one_gadget/i.test(detail)) {
          return { ok: false, text: 'one_gadget is not installed in this sandbox image. Rebuild reva-sandbox:latest (or install it with sandbox_install when network is enabled).' };
        }
        return { ok: false, text: `one_gadget failed: ${bounded(detail || String(err.message), 4000)}` };
      }
    }

    case 'leanrea_binwalk': {
      if (!sandbox) return { ok: false, text: 'No sandbox container is available for this session.' };
      const extract = args.extract === true;
      if (!extract) {
        try {
          const { stdout, stderr } = await execFileAsync('docker', ['exec', sandbox, 'binwalk', target], {
            maxBuffer: 4 * 1024 * 1024, timeout: 60_000,
          });
          const out = `${stdout || ''}${stderr ? `\n[stderr] ${stderr}` : ''}`.trim();
          return { ok: true, text: bounded(out || '(no embedded signatures found)', 12000) };
        } catch (err) {
          const detail = `${err.stdout || ''}${err.stderr || err.message}`.trim();
          return { ok: false, text: `binwalk failed: ${bounded(detail || String(err.message), 4000)}` };
        }
      }

      await ensureWorkVolume(session.container).catch(() => {});
      const stamp = Date.now().toString(36);
      const dir = `${WORK_ROOT}/binwalk/binwalk-${stamp}-${crypto.randomBytes(2).toString('hex')}`;
      const script = [
        'mkdir -p "$1" || exit 1',
        'cd "$1" || exit 1',
        'timeout 90s binwalk -e "$2" > scan.txt 2>&1',
        'rc=$?',
        'head -n 200 scan.txt',
        'echo "--- EXTRACTED FILES ---"',
        'find . -maxdepth 5 -type f ! -name scan.txt -printf "%s\\t%p\\n" 2>/dev/null | sort -n | head -n 120',
        'exit "$rc"',
      ].join('\n');
      try {
        const { stdout, stderr } = await execFileAsync('docker', [
          'exec', sandbox, 'sh', '-c', script, 'reva-binwalk', dir, target,
        ], { maxBuffer: 2 * 1024 * 1024, timeout: 100_000 });
        const out = `${stdout || ''}${stderr ? `\n[stderr] ${stderr}` : ''}`.trim();
        return {
          ok: true,
          text: bounded(`Extraction directory: ${dir}\nFrom: ${target}\n${out || '(no output)'}\nUse sandbox_share with a path inside the extraction directory to download chosen files.`, 14000),
        };
      } catch (err) {
        const detail = `${err.stdout || ''}${err.stderr || err.message}`.trim();
        if (/binwalk.*(?:not found|No such file)/i.test(detail)) {
          return { ok: false, text: 'binwalk is not installed in this sandbox image.' };
        }
        return { ok: false, text: `binwalk extract failed: ${bounded(detail || String(err.message), 5000)}` };
      }
    }

    case 'leanrea_xxd': {
      if (!sandbox) return { ok: false, text: 'No sandbox container is available for this session.' };
      const offset = parseNonNegativeInt(args.offset, 0, 0, Number.MAX_SAFE_INTEGER);
      if (offset === null) return { ok: false, text: 'offset must be a non-negative integer or 0x-prefixed hex value.' };
      const length = parseNonNegativeInt(args.length, 256, 1, 8192);
      if (length === null) return { ok: false, text: 'length must be an integer between 1 and 8192 bytes.' };
      try {
        const { stdout, stderr } = await execFileAsync('docker', [
          'exec', sandbox, 'xxd', '-s', String(offset), '-l', String(length), target,
        ], { maxBuffer: 1024 * 1024, timeout: 30_000 });
        const out = `${stdout || ''}${stderr ? `\n[stderr] ${stderr}` : ''}`.trim();
        return { ok: true, text: bounded(`${target} @ 0x${offset.toString(16)}, ${length} bytes\n${out || '(no data)'}`, 16000) };
      } catch (err) {
        const detail = `${err.stdout || ''}${err.stderr || err.message}`.trim();
        if (/xxd.*(?:not found|No such file)/i.test(detail)) {
          return { ok: false, text: 'xxd is not installed in this sandbox image.' };
        }
        return { ok: false, text: `xxd failed: ${bounded(detail || String(err.message), 4000)}` };
      }
    }

    default:
      throw new Error(`Unknown leanrea tool: ${toolName}`);
  }
}

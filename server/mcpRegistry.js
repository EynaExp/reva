import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { McpClient } from './mcpClient.js';
import { CONTAINER_HARDENING } from './container.js';
import { getMcpServers } from './auth.js';

const execFileAsync = promisify(execFile);

/** Split a command into argv, honouring simple single/double quotes. */
function tokenize(command) {
  const args = [];
  let current = '';
  let quote = null;
  for (const char of String(command || '')) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (/\s/.test(char)) {
      if (current) {
        args.push(current);
        current = '';
      }
    } else {
      current += char;
    }
  }
  if (current) args.push(current);
  return args;
}

/** Pull an image only when an enabled server actually needs it. */
export async function ensureMcpImage(image) {
  try {
    await execFileAsync('docker', ['image', 'inspect', image]);
    return { ok: true, cached: true };
  } catch {
    // not cached yet
  }
  try {
    await execFileAsync('docker', ['pull', image], { timeout: 600_000 });
    return { ok: true, cached: false };
  } catch (err) {
    return { ok: false, error: String(err.stderr || err.message).slice(0, 600) };
  }
}

function containerName(server, sessionId) {
  const suffix = String(server.id || server.name).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 10);
  return `reva-xmcp-${String(sessionId).slice(0, 8)}-${suffix || 'mcp'}`;
}

/** Launch one optional MCP container and connect to its stdio server. */
export async function startExtraMcp(server, sessionId, volume) {
  if (!server.image || !server.command) throw new Error('MCP server needs an image and a command.');
  const image = await ensureMcpImage(server.image);
  if (!image.ok) throw new Error(`Could not pull ${server.image}: ${image.error}`);

  const name = containerName(server, sessionId);
  await execFileAsync('docker', ['rm', '-f', name]).catch(() => {});

  const args = [
    'run', '-d', '--name', name,
    ...(server.network ? CONTAINER_HARDENING.slice(1) : CONTAINER_HARDENING),
    `--memory=${server.memory || '512m'}`,
    '--cpus=1',
    '--pids-limit=128',
    '-v', `${volume}:/workspace/input`,
  ];
  for (const [key, value] of Object.entries(server.env || {})) {
    args.push('-e', `${key}=${String(value).replaceAll('\0', '').slice(0, 500)}`);
  }
  args.push(server.image, 'sleep', 'infinity');
  await execFileAsync('docker', args, { timeout: 120_000 });

  const argv = tokenize(server.command);
  if (!argv.length) throw new Error('MCP command is empty.');

  const client = new McpClient('docker', ['exec', '-i', name, ...argv]);
  try {
    const tools = await client.connect();
    return {
      id: server.id,
      name: server.name,
      container: name,
      client,
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description || '',
        inputSchema: tool.inputSchema || { type: 'object', properties: {} },
      })),
    };
  } catch (err) {
    await stopExtraMcp({ container: name, client });
    throw err;
  }
}

/** Start every enabled registry entry for a session; one failure is isolated. */
export async function startEnabledMcps(session) {
  const volume = session.container?.volume;
  if (!volume) return [];

  const extras = [];
  for (const server of getMcpServers().filter((item) => item.enabled)) {
    try {
      const extra = await startExtraMcp(server, session.id, volume);
      if (extra.tools.length) extras.push(extra);
    } catch (err) {
      console.error(`Optional MCP "${server.name}" failed to start: ${err.message}`);
    }
  }
  return extras;
}

export async function stopExtraMcp(extra) {
  if (!extra) return;
  try {
    extra.client?.close();
  } catch {
    // already gone
  }
  try {
    await execFileAsync('docker', ['rm', '-f', extra.container]);
  } catch {
    // already gone
  }
}

export async function stopEnabledMcps(session) {
  const extras = Array.isArray(session.extraMcps) ? session.extraMcps : [];
  await Promise.all(extras.map((extra) => stopExtraMcp(extra)));
  session.extraMcps = [];
}

/** Verify a registry entry by launching it against a throwaway volume. */
export async function testMcpServer(server) {
  const volume = `reva-mcptest-${Date.now().toString(36)}`;
  await execFileAsync('docker', ['volume', 'create', volume]).catch(() => {});
  let extra = null;
  try {
    extra = await startExtraMcp(server, `test${Date.now()}`, volume);
    return { ok: true, tools: extra.tools.map((tool) => tool.name) };
  } finally {
    await stopExtraMcp(extra);
    await execFileAsync('docker', ['volume', 'rm', '-f', volume]).catch(() => {});
  }
}

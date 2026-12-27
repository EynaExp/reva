import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadOpencodeLlm } from './modelConfig.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(process.env.REVA_DATA_DIR || path.resolve(__dirname, '..', 'data'), 'ai_servers.json');

function readServers() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persist() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(servers, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

function normalize(input = {}) {
  return {
    id: input.id || crypto.randomUUID(),
    name: String(input.name || '').trim(),
    provider: String(input.provider || 'custom').trim(),
    apiMode: String(input.apiMode || '').trim(),
    baseUrl: String(input.baseUrl || '').trim().replace(/\/+$/, ''),
    apiKey: String(input.apiKey || '').trim(),
    models: Array.isArray(input.models)
      ? input.models.map((m) => String(m).trim()).filter(Boolean)
      : [],
    defaultModel: String(input.defaultModel || '').trim(),
    userAgent: String(input.userAgent || '').trim(),
    active: Boolean(input.active),
    createdAt: input.createdAt || new Date().toISOString(),
  };
}

let servers = readServers();

// Seed the store with the user's existing OpenCode provider so the app works
// out of the box, while still letting the admin edit or replace it later.
if (servers.length === 0) {
  const fromOpencode = loadOpencodeLlm();
  if (fromOpencode?.baseUrl) {
    servers = [
      normalize({
        name: fromOpencode.provider || '9router',
        provider: fromOpencode.provider || '9router',
        baseUrl: fromOpencode.baseUrl,
        apiKey: fromOpencode.apiKey,
        models: fromOpencode.model ? [fromOpencode.model] : [],
        defaultModel: fromOpencode.model || '',
        active: true,
      }),
    ];
    persist();
    console.log(`AI server store seeded from OpenCode: ${fromOpencode.provider} (${fromOpencode.baseUrl})`);
  }
}

export function listServers() {
  return servers.map((s) => ({ ...s, apiKey: s.apiKey ? '••••••••' : '' }));
}

export function getServerById(id) {
  return servers.find((s) => s.id === id) || null;
}

export function getActiveServer() {
  return servers.find((s) => s.active) || servers[0] || null;
}

export function addServer(input = {}) {
  const server = normalize(input);
  if (!server.name) throw new Error('Server name is required');
  if (!server.baseUrl) throw new Error('Base URL is required');
  if (servers.some((s) => s.name.toLowerCase() === server.name.toLowerCase())) {
    throw new Error('A server with that name already exists');
  }
  if (!server.defaultModel && server.models.length) server.defaultModel = server.models[0];
  if (server.active) servers.forEach((s) => (s.active = false));
  servers.push(server);
  persist();
  return { ...server, apiKey: server.apiKey ? '••••••••' : '' };
}

export function updateServer(id, changes = {}) {
  const server = getServerById(id);
  if (!server) throw new Error('AI server not found');

  const next = normalize({ ...server, ...changes, id: server.id, createdAt: server.createdAt });
  if (!next.name) throw new Error('Server name is required');
  if (!next.baseUrl) throw new Error('Base URL is required');
  if (servers.some((s) => s.id !== id && s.name.toLowerCase() === next.name.toLowerCase())) {
    throw new Error('A server with that name already exists');
  }
  if (!Object.hasOwn(changes, 'apiKey') || changes.apiKey === '' || changes.apiKey === '••••••••') {
    next.apiKey = next.baseUrl === server.baseUrl ? server.apiKey : '';
  }

  Object.assign(server, next);
  if (next.active) servers.forEach((s) => (s.active = s.id === id));
  persist();
  return { ...server, apiKey: server.apiKey ? '••••••••' : '' };
}

export function deleteServer(id) {
  const server = getServerById(id);
  if (!server) throw new Error('AI server not found');
  const wasActive = server.active;
  servers = servers.filter((s) => s.id !== id);
  if (wasActive && servers.length) servers[0].active = true;
  persist();
}

export function activateServer(id) {
  const server = getServerById(id);
  if (!server) throw new Error('AI server not found');
  servers.forEach((s) => (s.active = s.id === id));
  persist();
  return { ...server, apiKey: server.apiKey ? '••••••••' : '' };
}

/** Return the configured User-Agent for a stored server that owns this endpoint. */
export function resolveUserAgentForBaseUrl(baseUrl = '') {
  const target = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!target) return '';
  const server = servers.find((s) => String(s.baseUrl || '').trim().replace(/\/+$/, '') === target);
  return server?.userAgent || '';
}

/** Pick the server that hosts a model, falling back to the active server. */
export function resolveForModel(model) {
  const server =
    servers.find((s) => model && (s.defaultModel === model || (s.models || []).includes(model))) ||
    getActiveServer();
  if (!server) return {};
  return {
    provider: server.provider || 'custom',
    apiMode: server.apiMode || '',
    baseUrl: server.baseUrl,
    apiKey: server.apiKey || '',
    userAgent: server.userAgent || '',
    serverName: server.name,
    serverId: server.id,
    defaultModel: server.defaultModel || '',
    models: Array.isArray(server.models) ? [...server.models] : [],
  };
}

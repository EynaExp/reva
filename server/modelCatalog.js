import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { listServers } from './aiServers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// A single, admin-managed catalogue of models. Entries point at an AI server
// (which owns the credentials and transport), while the catalogue owns the
// friendly name and enabled state shown across REVA's UI.
const FILE = path.join(process.env.REVA_DATA_DIR || path.resolve(__dirname, '..', 'data'), 'models.json');

function normalize(input = {}) {
  return {
    id: String(input.id || randomUUID()),
    model: String(input.model || '').trim().slice(0, 200),
    name: String(input.name || '').trim().slice(0, 120),
    serverId: String(input.serverId || ''),
    enabled: input.enabled !== false,
    createdAt: input.createdAt || new Date().toISOString(),
  };
}

let entries = [];
let seeded = false;
try {
  const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (Array.isArray(parsed)) {
    entries = parsed.map(normalize);
    seeded = true; // legacy format: never re-import behind the user's back
  } else if (Array.isArray(parsed?.models)) {
    entries = parsed.models.map(normalize);
    seeded = parsed.seeded === true;
  }
} catch {
  // A new install starts empty and imports configured models on first use.
}

function persist() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ models: entries, seeded: true }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

/** First use: import models already configured on AI servers so the admin sees
 *  all of them in one place. Runs after servers have been seeded/loaded. */
function ensureSeeded() {
  if (seeded) return;
  seeded = true;
  try {
    const imported = listServers().flatMap((server) => [
      ...new Set([...(server.models || []), server.defaultModel].filter(Boolean)),
    ].map((model) => normalize({ model, serverId: server.id })));
    const known = new Set(entries.map((entry) => `${entry.serverId}\u0000${entry.model}`));
    for (const entry of imported) {
      const key = `${entry.serverId}\u0000${entry.model}`;
      if (!known.has(key)) {
        entries.push(entry);
        known.add(key);
      }
    }
  } catch {
    // An empty catalogue is still valid; the admin can add models manually.
  }
  persist();
}

export function listCatalog() {
  ensureSeeded();
  return entries.map((entry) => ({ ...entry }));
}

export function getCatalogEntry(id) {
  ensureSeeded();
  const entry = entries.find((item) => item.id === id);
  return entry ? { ...entry } : null;
}

export function validateCatalogInput(input = {}) {
  const model = String(input.model || '').trim();
  const name = String(input.name || '').trim();
  if (!model) throw new Error('Enter the exact model ID.');
  if (model.length > 200) throw new Error('The model ID is too long.');
  if (name.length > 120) throw new Error('The display name is too long.');
  return { model, name };
}

export function addCatalog(input = {}) {
  ensureSeeded();
  const { model, name } = validateCatalogInput(input);
  const entry = normalize({ ...input, model, name });
  entries.push(entry);
  persist();
  return { ...entry };
}

export function updateCatalog(id, changes = {}) {
  ensureSeeded();
  const index = entries.findIndex((entry) => entry.id === id);
  if (index < 0) throw new Error('Model not found.');
  const { model, name } = validateCatalogInput({ ...entries[index], ...changes });
  const entry = normalize({ ...entries[index], ...changes, model, name, id });
  entries[index] = entry;
  persist();
  return { ...entry };
}

export function deleteCatalog(id) {
  ensureSeeded();
  const entry = getCatalogEntry(id);
  if (!entry) throw new Error('Model not found.');
  entries = entries.filter((item) => item.id !== id);
  persist();
  return entry;
}

/** Drop entries when their AI server is deleted. */
export function removeCatalogForServer(serverId) {
  ensureSeeded();
  entries = entries.filter((entry) => entry.serverId !== serverId);
  persist();
}

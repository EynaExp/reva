import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function opencodeConfigPaths() {
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return [
    process.env.OPENCODE_CONFIG,
    path.join(xdg, 'opencode', 'opencode.json'),
    path.join(xdg, 'opencode', 'opencode.jsonc'),
    path.join(os.homedir(), '.opencode.json'),
  ].filter(Boolean);
}

function pickModel(models, preferredPatterns) {
  for (const pattern of preferredPatterns) {
    const hit = models.find((m) => pattern.test(m));
    if (hit) return hit;
  }
  return models[0] || '';
}

/**
 * Reuse the user's existing OpenCode provider config (e.g. 9router) instead of
 * duplicating credentials in this project. Returns an OpenAI-compatible endpoint.
 */
export function loadOpencodeLlm() {
  for (const file of opencodeConfigPaths()) {
    const cfg = readJson(file);
    if (!cfg?.provider || typeof cfg.provider !== 'object') continue;

    const entries = Object.entries(cfg.provider);
    const match =
      entries.find(([id]) => id.toLowerCase() === '9router') ||
      entries.find(([, p]) => typeof p?.options?.baseURL === 'string' && /localhost|127\.0\.0\.1/.test(p.options.baseURL));

    if (!match) continue;

    const [provider, config] = match;
    let baseUrl = config?.options?.baseURL;
    if (!baseUrl) continue;

    // Inside Docker, "localhost" is the app container, not the host gateway.
    if (process.env.REVA_IN_DOCKER) {
      baseUrl = baseUrl.replace(/^(https?:\/\/)(localhost|127\.0\.0\.1)(?=[: /]|$)/, '$1host.docker.internal');
    }

    const models = Object.keys(config.models || {});
    const model = pickModel(models, [
      /gemini-3\.8.*high/i,
      /gemini-3\.8/i,
      /gemini-4-hydrogen/i,
      /gemini/i,
    ]);

    return {
      provider,
      baseUrl,
      apiKey: config?.options?.apiKey || '',
      model,
      source: file,
    };
  }

  return null;
}

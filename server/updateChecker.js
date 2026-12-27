import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = process.env.REVA_REPO || 'EynaExp/reva';
const STATE_FILE = path.join(process.env.REVA_DATA_DIR || path.resolve(__dirname, '..', 'data'), 'update_state.json');
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
}

function resolveToken() {
  if (process.env.GITHUB_TOKEN || process.env.GH_TOKEN) {
    return process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  }

  // Host-side GitHub CLI (local deployments).
  try {
    const token = execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim();
    if (token) return token;
  } catch {
    // not available
  }

  // Fallback: older gh CLI configs stored the token in hosts.yml.
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const hosts = path.join(configHome, 'gh', 'hosts.yml');
  try {
    const text = fs.readFileSync(hosts, 'utf8');
    const match = text.match(/oauth_token:\s*([^\s#]+)/);
    if (match) return match[1];
  } catch {
    // no config
  }

  return '';
}

function publicState(state) {
  return {
    available: Boolean(state.available),
    latestSha: state.latestSha || '',
    latestDate: state.latestDate || '',
    htmlUrl: state.htmlUrl || `https://github.com/${REPO}/commits/master`,
    message: state.message || '',
    checkedAt: state.checkedAt || '',
    error: state.error || '',
  };
}

/** Check the repo's default branch for a new commit; notify only when the SHA changes. */
export async function checkForAppUpdate({ force = false } = {}) {
  const state = readState();
  const now = Date.now();

  if (!force && state.checkedAt && now - new Date(state.checkedAt).getTime() < CHECK_INTERVAL_MS) {
    return publicState(state);
  }

  const token = resolveToken();
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'reva-update-checker',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  try {
    const resp = await fetch(`https://api.github.com/repos/${REPO}/commits?per_page=1`, {
      headers,
      signal: AbortSignal.timeout(8000),
    });

    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      const next = { ...state, checkedAt: new Date().toISOString(), error: `GitHub returned ${resp.status}: ${detail.slice(0, 160)}` };
      writeState(next);
      return publicState(next);
    }

    const commits = await resp.json();
    const latest = Array.isArray(commits) ? commits[0] : null;
    if (!latest?.sha) {
      throw new Error('No commit data returned');
    }

    const previousSha = state.latestSha;
    const available = Boolean(previousSha && previousSha !== latest.sha);
    const next = {
      available,
      latestSha: latest.sha,
      latestDate: latest.commit?.committer?.date || '',
      htmlUrl: latest.html_url || `https://github.com/${REPO}/commits/master`,
      message: available ? 'A newer REVA version is available on GitHub.' : '',
      checkedAt: new Date().toISOString(),
      error: '',
    };
    writeState(next);
    return publicState(next);
  } catch (err) {
    const next = { ...state, checkedAt: new Date().toISOString(), error: err.message || 'Update check failed' };
    writeState(next);
    return publicState(next);
  }
}

export function getUpdateStatus() {
  return publicState(readState());
}

export function startUpdateScheduler() {
  setTimeout(() => {
    checkForAppUpdate().catch(() => {});
  }, 15_000).unref?.();

  setInterval(() => {
    checkForAppUpdate().catch(() => {});
  }, CHECK_INTERVAL_MS).unref?.();
}

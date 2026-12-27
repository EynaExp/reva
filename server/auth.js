import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePersonalEndpoint } from './outboundSecurity.js';
import { seededSkills, migratePresetNames } from './skillPresets.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.REVA_DATA_DIR || path.resolve(__dirname, '..', 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const BOOTSTRAP_PASSWORD_FILE = path.join(DATA_DIR, 'bootstrap-admin-password');
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const COOKIE_NAME = 'reva_session';

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw new Error(`Cannot load ${path.basename(file)}. Repair or restore it before starting REVA.`, { cause: error });
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function validateNewPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024) {
    throw new Error('Password must be between 12 and 1024 characters.');
  }
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored.includes(':')) return false;
  const [salt, expected] = stored.split(':');
  try {
    const actual = crypto.scryptSync(String(password), salt, 64);
    const expectedBuf = Buffer.from(expected, 'hex');
    return actual.length === expectedBuf.length && crypto.timingSafeEqual(actual, expectedBuf);
  } catch {
    return false;
  }
}

function defaultPolicy() {
  return { mode: 'inherit', model: '', allowedModels: [], allowOwnKey: true };
}

function normalizePolicy(input = {}) {
  const mode = ['inherit', 'forced', 'allowed'].includes(input.mode) ? input.mode : 'inherit';
  return {
    mode,
    model: typeof input.model === 'string' ? input.model.trim() : '',
    allowedModels: Array.isArray(input.allowedModels)
      ? input.allowedModels.map((m) => String(m).trim()).filter(Boolean)
      : [],
    // Personal providers are available to regular users by default; an admin
    // can still opt an account out with an explicit false.
    allowOwnKey: input.allowOwnKey === undefined ? true : Boolean(input.allowOwnKey),
  };
}

function validatePolicy(policy) {
  if (policy.mode === 'forced' && !policy.model) throw new Error('Forced model policy needs a model ID.');
  if (policy.mode === 'allowed' && !policy.allowedModels.length) throw new Error('Allowed model policy needs at least one selected model.');
  return policy;
}

const DEFAULT_EGRESS = {
  enabled: true,
  port: 3128,
  allowlist: [
    'pypi.org', 'files.pythonhosted.org', 'deb.debian.org', 'security.debian.org',
    'archive.ubuntu.com', 'security.ubuntu.com', 'ports.ubuntu.com',
      'github.com', 'raw.githubusercontent.com',
    'registry.npmjs.org', 'example.com',
  ],
};

let users = readJson(USERS_FILE, []);
if (!Array.isArray(users) || users.some(user => !user || typeof user.id !== 'string' || typeof user.username !== 'string' || typeof user.passwordHash !== 'string' || !['admin', 'user'].includes(user.role)) || fs.existsSync(USERS_FILE) && !users.length) {
  throw new Error('Invalid users.json. Repair or restore identity storage before starting REVA.');
}
let settings = readJson(SETTINGS_FILE, {
  globalModel: { provider: '', baseUrl: '', model: '' },
  sessionLimit: { enabled: false, maxPerUser: 10, maxGlobal: 50 },
  // Opt-in: lets the AI use sandbox_exec/sandbox_install and gives new
  // sandboxes network access so packages can be installed for CTF work.
  sandboxTools: { enabled: false, network: false },
  // Optional third-party MCP servers; images are pulled on demand and only
  // launched for sessions when enabled.
  mcpServers: [],
  sandboxRuntime: 'runc',
  sandboxImage: 'reva-sandbox:latest',
  egress: {
    enabled: true,
    port: 3128,
    allowlist: [
      'pypi.org', 'files.pythonhosted.org', 'deb.debian.org', 'security.debian.org',
      'archive.ubuntu.com', 'security.ubuntu.com', 'ports.ubuntu.com',
      'github.com', 'raw.githubusercontent.com',
      'registry.npmjs.org', 'example.com',
    ],
  },
});
if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Invalid settings.json. Repair or restore it before starting REVA.');

// First run (or an older install without a skills key) gets the curated
// reverse-engineering starter skills. An empty array is respected, so admins
// who delete every skill do not get them back on restart.
let seededSkillsChanged = false;
if (settings.skills === undefined) {
  settings.skills = seededSkills(() => crypto.randomUUID(), new Date().toISOString());
  seededSkillsChanged = true;
}
if (!Array.isArray(settings.skills)) {
  settings.skills = [];
  seededSkillsChanged = true;
}
const presetNameMigration = migratePresetNames(settings.skills, new Date().toISOString());
if (presetNameMigration.changed) {
  settings.skills = presetNameMigration.skills;
  seededSkillsChanged = true;
}
// One-time upgrade: older releases defaulted personal model providers to off,
// which left "My model provider" disabled for ordinary accounts. Enable the
// policy for existing regular users once; admins can turn it off again per user.
if (!settings.migrations || settings.migrations.personalProviders !== 1) {
  let usersChanged = false;
  for (const user of users) {
    if (user.role !== 'admin' && user.policy && typeof user.policy === 'object') {
      user.policy.allowOwnKey = true;
      usersChanged = true;
    }
  }
  if (usersChanged) writeJson(USERS_FILE, users);
  settings.migrations = { ...(settings.migrations || {}), personalProviders: 1 };
  seededSkillsChanged = true;
}
if (seededSkillsChanged) writeJson(SETTINGS_FILE, settings);

if (!Array.isArray(users) || users.length === 0) {
  const bootstrapUsername = String(process.env.REVA_ADMIN_USER || 'admin').trim() || 'admin';
  if (bootstrapUsername.length > 100) throw new Error('REVA_ADMIN_USER must be at most 100 characters.');
  const bootstrapPassword = process.env.ADMIN_PASSWORD || process.env.REVA_ADMIN_PASSWORD || crypto.randomBytes(18).toString('base64url');
  if (process.env.ADMIN_PASSWORD || process.env.REVA_ADMIN_PASSWORD) {
    validateNewPassword(bootstrapPassword);
  }
  users = [
    {
      id: crypto.randomUUID(),
      username: bootstrapUsername,
      role: 'admin',
      passwordHash: hashPassword(bootstrapPassword),
      createdAt: new Date().toISOString(),
      policy: defaultPolicy(),
    },
  ];
  writeJson(USERS_FILE, users);
  if (process.env.ADMIN_PASSWORD || process.env.REVA_ADMIN_PASSWORD) {
    console.log(`Created admin user "${bootstrapUsername}" from the supplied admin password — change it after signing in.`);
  } else {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(BOOTSTRAP_PASSWORD_FILE, `${bootstrapPassword}\n`, { mode: 0o600 });
    console.log(`Created admin user "${bootstrapUsername}". Read the one-time bootstrap password from ${BOOTSTRAP_PASSWORD_FILE} and change it in Settings.`);
  }
}

const sessions = new Map();
const dummyPasswordHash = hashPassword(crypto.randomBytes(32).toString('hex'));
const loginAttempts = new Map();
let lastLoginCleanupAt = 0;

function persistUsers() {
  writeJson(USERS_FILE, users);
}

function persistSettings() {
  writeJson(SETTINGS_FILE, settings);
}

function findUser(username) {
  return users.find((u) => u.username.toLowerCase() === String(username).toLowerCase());
}

function findById(id) {
  return users.find((u) => u.id === id);
}

function normalizeMaxSandboxes(value) {
  if (value === undefined) return 0;
  const number = Number(value);
  if (value === null || value === '' || typeof value === 'boolean' || !Number.isInteger(number) || number < 0 || number > 100) {
    throw new Error('Max online sandboxes must be an integer from 0 to 100 (0 means unlimited).');
  }
  return number;
}

export function maxSandboxesFor(userId) {
  return normalizeMaxSandboxes(findById(userId)?.maxSandboxes);
}

export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt,
    policy: user.policy || defaultPolicy(),
    maxSandboxes: normalizeMaxSandboxes(user.maxSandboxes),
  };
}

// ---- authentication ----

export function authenticate(username, password, ip = '') {
  if (typeof username !== 'string' || username.length > 100 || typeof password !== 'string' || password.length > 1024) return { error: 'Invalid username or password.' };
  const now = Date.now();
  if (now - lastLoginCleanupAt > 60_000) {
    for (const [attemptKey, entry] of loginAttempts) {
      if (now - entry.since >= 60_000) loginAttempts.delete(attemptKey);
    }
    lastLoginCleanupAt = now;
  }
  const key = `${ip}:${username.toLowerCase()}`;
  const attempt = loginAttempts.get(key);
  if (attempt && attempt.count >= 8 && Date.now() - attempt.since < 60_000) {
    return { error: 'Too many failed attempts. Try again in a minute.' };
  }

  const user = findUser(username);
  const passwordValid = verifyPassword(password, user?.passwordHash || dummyPasswordHash);
  if (!user || !passwordValid) {
    const current = attempt && Date.now() - attempt.since < 60_000 ? attempt : { count: 0, since: Date.now() };
    current.count += 1;
    loginAttempts.set(key, current);
    return { error: 'Invalid username or password.' };
  }

  loginAttempts.delete(key);
  return { user };
}

export function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { userId, expiresAt: Date.now() + SESSION_TTL_MS });
  return token;
}

function readCookieToken(req) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE_NAME) return rest.join('=');
  }
  return null;
}

function readBearerSessionToken(req) {
  // Native clients send their session token as Authorization: Bearer.
  const bearer = /^Bearer\s+([a-f0-9]{64})$/i.exec(req.headers.authorization || '');
  return bearer ? bearer[1] : null;
}

export function destroySession(req) {
  // A request can carry both a browser cookie and an explicit bearer token.
  // Invalidate both so logout never leaves a usable session behind.
  const tokens = new Set([readCookieToken(req), readBearerSessionToken(req)].filter(Boolean));
  for (const token of tokens) sessions.delete(token);
}

export function getToken(req) {
  // An explicit Authorization header takes precedence over cookies, matching
  // authMiddleware's rule that a bad bearer must never fall back to a cookie.
  if (req.headers.authorization !== undefined) return readBearerSessionToken(req);
  return readCookieToken(req);
}

function userForSessionToken(token) {
  if (!token) return null;
  const session = sessions.get(token);
  if (!session || session.expiresAt < Date.now()) {
    sessions.delete(token);
    return null;
  }
  return findById(session.userId) || null;
}

export function getSessionUser(req) {
  return userForSessionToken(getToken(req));
}

export function authMiddleware(req, res, next) {
  // An explicit Authorization header must never fall back to a browser cookie.
  if (req.headers.authorization !== undefined) {
    const match = /^Bearer (reva_[a-f0-9]{32}_[A-Za-z0-9_-]{43})$/i.exec(req.headers.authorization);
    const hash = match && crypto.createHash('sha256').update(match[1]).digest('hex');
    const now = Date.now();
    const user = hash && users.find((u) => (u.apiTokens || []).some((t) => t.hash === hash && Date.parse(t.expiresAt) > now));
    if (user) {
      req.user = user;
      req.authType = 'bearer';
      req.authMethod = 'api-token';
      res.setHeader('Cache-Control', 'no-store');
      return next();
    }
    // Native REVA clients sign in with a short-lived session token instead of
    // a browser cookie. Keep it out of the cookie path so CSRF still protects
    // browser sessions.
    const token = /^Bearer\s+([a-f0-9]{64})$/i.exec(req.headers.authorization)?.[1];
    const sessionUser = userForSessionToken(token);
    if (sessionUser) {
      req.user = sessionUser;
      req.authType = 'bearer';
      req.authMethod = 'client-session';
      res.setHeader('Cache-Control', 'no-store');
      return next();
    }
    return res.status(401).json({ error: 'Invalid or expired API token' });
  }
  const user = getSessionUser(req);
  if (!user) return res.status(401).json({ error: 'Authentication required' });
  req.user = user;
  req.authType = 'cookie';
  next();
}

function publicApiToken({ id, name, createdAt, expiresAt }) {
  return { id, name, createdAt, expiresAt };
}

export function listApiTokens(user) {
  return (user.apiTokens || []).map(publicApiToken);
}

export function createApiToken(user, input = {}) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const days = input.expiresInDays === undefined ? 90 : input.expiresInDays;
  if (!name || name.length > 80) throw new Error('Token name must contain 1 to 80 characters.');
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('Token lifetime must be 1 to 365 days.');
  const existing = user.apiTokens || [];
  if (existing.filter((t) => Date.parse(t.expiresAt) > Date.now()).length >= 20) throw new Error('Revoke an API token before creating more (maximum 20 active tokens).');
  const id = crypto.randomUUID().replaceAll('-', '');
  const token = `reva_${id}_${crypto.randomBytes(32).toString('base64url')}`;
  const record = { id, name, hash: crypto.createHash('sha256').update(token).digest('hex'), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + days * 86400_000).toISOString() };
  user.apiTokens = [...existing.filter((t) => Date.parse(t.expiresAt) > Date.now()), record];
  persistUsers();
  return { token, apiToken: publicApiToken(record) };
}

export function revokeApiToken(user, id) {
  if (!(user.apiTokens || []).some((t) => t.id === id)) return false;
  user.apiTokens = user.apiTokens.filter((t) => t.id !== id);
  persistUsers();
  return true;
}

export function adminOnly(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  next();
}

export const cookieName = COOKIE_NAME;
export const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production' || process.env.REVA_FORCE_SECURE_COOKIES === '1',
  path: '/',
  maxAge: SESSION_TTL_MS,
};

// ---- user management ----

export function listUsers() {
  return users.map(publicUser);
}

export function addUser({ username, password, role, policy, maxSandboxes }) {
  const name = String(username || '').trim();
  if (!name) throw new Error('Username is required');
  if (findUser(name)) throw new Error('Username already exists');
  if (name.length > 100) throw new Error('Username must be at most 100 characters');
  validateNewPassword(password);
  if (!['admin', 'user'].includes(role)) throw new Error('Invalid role');

  const user = {
    id: crypto.randomUUID(),
    username: name,
    role,
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString(),
    policy: validatePolicy(normalizePolicy(policy)),
    maxSandboxes: normalizeMaxSandboxes(maxSandboxes),
  };
  users.push(user);
  persistUsers();
  return publicUser(user);
}

export function updateUser(id, changes = {}) {
  const user = findById(id);
  if (!user) throw new Error('User not found');
  if (changes.password !== undefined && changes.password !== '') validateNewPassword(changes.password);
  const maxSandboxes = changes.maxSandboxes === undefined ? user.maxSandboxes : normalizeMaxSandboxes(changes.maxSandboxes);

  if (changes.role !== undefined) {
    if (!['admin', 'user'].includes(changes.role)) throw new Error('Invalid role');
    if (user.role === 'admin' && changes.role !== 'admin') {
      const admins = users.filter((u) => u.role === 'admin');
      if (admins.length <= 1) throw new Error('Cannot demote the last admin');
    }
    user.role = changes.role;
  }

  if (changes.password) {
    user.passwordHash = hashPassword(changes.password);
    invalidateUserSessions(user.id);
    if (user.role === 'admin') {
      try { fs.rmSync(BOOTSTRAP_PASSWORD_FILE, { force: true }); } catch { /* best effort */ }
    }
  }

  if (changes.policy !== undefined) {
    user.policy = validatePolicy(normalizePolicy(changes.policy));
    if (!user.policy.allowOwnKey) delete user.personalLlm;
  }

  if (changes.maxSandboxes !== undefined) user.maxSandboxes = maxSandboxes;

  persistUsers();
  return publicUser(user);
}

function normalizePersonalLlm(input = {}, current = {}, { requireModel = true } = {}) {
  const provider = String(input.provider || 'custom').trim().slice(0, 80) || 'custom';
  const apiMode = String(input.apiMode || '').trim().slice(0, 80);
  const baseUrl = String(input.baseUrl || '').trim().replace(/\/+$/, '');
  const model = String(input.model || '').trim().slice(0, 200);
  let parsed;
  try { parsed = new URL(baseUrl); } catch { throw new Error('Enter a valid provider Base URL.'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Base URL must be an HTTP(S) URL without credentials, query parameters, or a fragment.');
  }
  if (baseUrl.length > 500) throw new Error('Base URL is too long (maximum 500 characters).');
  validatePersonalEndpoint(baseUrl);
  if (requireModel && !model) throw new Error('Model ID is required.');
  const suppliedKey = String(input.apiKey || '').trim();
  const savedKey = baseUrl === current.baseUrl ? current.apiKey : '';
  const apiKey = input.clearApiKey ? '' : (suppliedKey || savedKey || '');
  if (apiKey.length > 2000) throw new Error('API key is too long.');
  return { provider, apiMode, baseUrl, model, apiKey };
}

/** Read the current user's private provider config for server-side requests only. */
export function getPersonalLlmConfig(user) {
  const config = user?.personalLlm;
  return config && typeof config === 'object' ? { ...config } : null;
}

/** Public, secret-free view of a user's personal model configuration. */
export function getPersonalLlmProfile(user) {
  const config = getPersonalLlmConfig(user);
  if (!config) return { configured: false, provider: '', apiMode: '', baseUrl: '', model: '', hasKey: false };
  return {
    configured: Boolean(config.baseUrl && config.model),
    provider: config.provider || '',
    apiMode: config.apiMode || '',
    baseUrl: config.baseUrl || '',
    model: config.model || '',
    hasKey: Boolean(config.apiKey),
  };
}

export function savePersonalLlmConfig(user, input = {}) {
  if (!user?.policy?.allowOwnKey) throw new Error('Personal providers are disabled for this account. Ask an administrator to enable them.');
  user.personalLlm = normalizePersonalLlm(input, getPersonalLlmConfig(user) || {});
  persistUsers();
  return getPersonalLlmProfile(user);
}

export function validatePersonalLlmConfig(user, input = {}, options) {
  if (!user?.policy?.allowOwnKey) throw new Error('Personal providers are disabled for this account. Ask an administrator to enable them.');
  return normalizePersonalLlm(input, getPersonalLlmConfig(user) || {}, options);
}

export function deleteUser(id, currentUserId) {
  const user = findById(id);
  if (!user) throw new Error('User not found');
  if (id === currentUserId) throw new Error('You cannot delete your own account');
  if (user.role === 'admin' && users.filter((u) => u.role === 'admin').length <= 1) {
    throw new Error('Cannot delete the last admin');
  }
  users = users.filter((u) => u.id !== id);
  persistUsers();
  for (const [token, session] of sessions) {
    if (session.userId === id) sessions.delete(token);
  }
}

export function changeOwnPassword(user, currentPassword, newPassword) {
  if (!verifyPassword(currentPassword, user.passwordHash)) {
    throw new Error('Current password is incorrect');
  }
  validateNewPassword(newPassword);
  user.passwordHash = hashPassword(newPassword);
  invalidateUserSessions(user.id);
  if (user.role === 'admin') {
    try { fs.rmSync(BOOTSTRAP_PASSWORD_FILE, { force: true }); } catch { /* best effort */ }
  }
  persistUsers();
}

export function invalidateUserSessions(userId) {
  const user = findById(userId);
  if (user) delete user.apiTokens;
  for (const [token, session] of sessions) {
    if (session.userId === userId) sessions.delete(token);
  }
}

// ---- global model policy ----

export function getGlobalModel() {
  return {
    provider: settings.globalModel?.provider || '',
    baseUrl: settings.globalModel?.baseUrl || '',
    model: settings.globalModel?.model || '',
  };
}

export function getModelFallback() {
  const value = settings.modelFallback || {};
  return { enabled: Boolean(value.enabled), models: Array.isArray(value.models) ? value.models.slice(0, 3) : [] };
}

export function setModelFallback(value = {}) {
  settings.modelFallback = {
    enabled: Boolean(value.enabled),
    models: [...new Set((Array.isArray(value.models) ? value.models : []).map(m => String(m).trim()).filter(Boolean))].slice(0, 3),
  };
  persistSettings();
  return getModelFallback();
}

export function setGlobalModel(value = {}) {
  settings.globalModel = {
    provider: String(value.provider || '').trim(),
    baseUrl: String(value.baseUrl || '').trim(),
    model: String(value.model || '').trim(),
  };
  persistSettings();
  return getGlobalModel();
}

export function getSessionLimit() {
  const limit = settings.sessionLimit || {};
  return {
    enabled: Boolean(limit.enabled),
    maxPerUser: Math.max(1, Number(limit.maxPerUser) || 10),
    maxGlobal: Math.max(1, Number(limit.maxGlobal) || 50),
    autoStop: limit.autoStop === undefined ? true : Boolean(limit.autoStop),
    idleMinutes: Math.max(1, Number(limit.idleMinutes) || 30),
  };
}

export function getSandboxTools() {
  const tools = settings.sandboxTools || {};
  return { enabled: Boolean(tools.enabled), network: Boolean(tools.network) };
}

export function setSandboxTools(value = {}) {
  settings.sandboxTools = {
    enabled: Boolean(value.enabled),
    network: Boolean(value.network),
  };
  persistSettings();
  return getSandboxTools();
}

export function getEgressConfig() {
  const value = settings.egress || DEFAULT_EGRESS;
  return {
    enabled: value.enabled === undefined ? true : Boolean(value.enabled),
    port: Math.min(65535, Math.max(1024, Number(value.port) || 3128)),
    allowlist: Array.isArray(value.allowlist)
      ? value.allowlist.map((item) => String(item).trim().toLowerCase()).filter(Boolean).slice(0, 100)
      : [],
  };
}

export function setEgressConfig(value = {}) {
  settings.egress = {
    enabled: value.enabled === undefined ? true : Boolean(value.enabled),
    port: Math.min(65535, Math.max(1024, Number(value.port) || 3128)),
    allowlist: Array.isArray(value.allowlist)
      ? value.allowlist.map((item) => String(item).trim().toLowerCase()).filter(Boolean).slice(0, 100)
      : [],
  };
  persistSettings();
  return getEgressConfig();
}

export function getSandboxImage() {
  const value = String(settings.sandboxImage || '').trim();
  return /^[A-Za-z0-9._:\/-]{1,200}$/.test(value) ? value : 'reva-sandbox:latest';
}

export function setSandboxImage(value) {
  const clean = String(value || '').trim();
  settings.sandboxImage = /^[A-Za-z0-9._:\/-]{1,200}$/.test(clean) ? clean : 'reva-sandbox:latest';
  persistSettings();
  return getSandboxImage();
}

export function getSandboxRuntime() {
  return settings.sandboxRuntime === 'gvisor' ? 'gvisor' : 'runc';
}

export function setSandboxRuntime(value) {
  settings.sandboxRuntime = value === 'gvisor' ? 'gvisor' : 'runc';
  persistSettings();
  return getSandboxRuntime();
}

function normalizeMcpServer(input) {
  const value = input && typeof input === 'object' ? input : {};
  const env = {};
  if (value.env && typeof value.env === 'object') {
    for (const [key, item] of Object.entries(value.env).slice(0, 20)) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        env[key] = String(item).slice(0, 500);
      }
    }
  }
  return {
    id: String(value.id || '').slice(0, 80),
    name: String(value.name || '').trim().slice(0, 60),
    image: /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/.test(String(value.image || '').trim())
      ? String(value.image).trim().slice(0, 200)
      : '',
    command: String(value.command || '').trim().slice(0, 300),
    env,
    network: Boolean(value.network),
    enabled: Boolean(value.enabled),
    memory: ['256m', '512m', '1g', '2g'].includes(value.memory) ? value.memory : '512m',
  };
}

export function getMcpServers() {
  return Array.isArray(settings.mcpServers)
    ? settings.mcpServers.map(normalizeMcpServer)
    : [];
}

export function setMcpServers(value = []) {
  settings.mcpServers = (Array.isArray(value) ? value : [])
    .slice(0, 20)
    .map(normalizeMcpServer)
    .filter((server) => server.name && server.image && server.command);
  persistSettings();
  return getMcpServers();
}

// ---- admin-managed agent skills ----

export const SKILL_AGENTS = Object.freeze([
  { id: 'chat', name: 'REVA chat analyst', description: 'Main conversational reverse-engineering agent' },
  { id: 'inspector', name: 'Inspector assistant', description: 'Explain, summarize, rename and feature lookup in the Inspector' },
  { id: 'mitre', name: 'MITRE mapper', description: 'Maps saved findings to MITRE ATT&CK Enterprise techniques' },
]);

const SKILL_AGENT_IDS = new Set(SKILL_AGENTS.map((agent) => agent.id));
const MAX_SKILLS = 50;
const MAX_SKILL_DESCRIPTION = 300;
const MAX_SKILL_INSTRUCTIONS = 8000;
const MAX_SKILL_PROMPT_CHARS = 12000;

function skillText(value, label, max, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new Error(`${label} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new Error(`${label} must be a string.`);
  const clean = value.trim();
  if (required && !clean) throw new Error(`${label} is required.`);
  if (clean.length > max) throw new Error(`${label} must be at most ${max} characters.`);
  return clean;
}

function skillAgents(value) {
  if (!Array.isArray(value)) throw new Error('Choose at least one agent for this skill.');
  const agents = [];
  for (const item of value) {
    const id = String(item || '').trim();
    if (!SKILL_AGENT_IDS.has(id)) throw new Error(`Unknown agent "${id}".`);
    if (!agents.includes(id)) agents.push(id);
  }
  if (!agents.length) throw new Error('Choose at least one agent for this skill.');
  return agents;
}

function normalizeSkill(input, { current = {}, id, createdAt, requireFields = false } = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const has = (key) => Object.hasOwn(source, key) && source[key] !== undefined;
  const name = requireFields || has('name')
    ? skillText(source.name, 'Skill name', 80, { required: true })
    : current.name;
  const description = requireFields || has('description')
    ? skillText(source.description, 'Description', MAX_SKILL_DESCRIPTION)
    : (current.description || '');
  const instructions = requireFields || has('instructions')
    ? skillText(source.instructions, 'Instructions', MAX_SKILL_INSTRUCTIONS, { required: true })
    : current.instructions;
  const agents = requireFields || has('agents') ? skillAgents(source.agents) : current.agents;
  const enabled = has('enabled') ? Boolean(source.enabled) : (current.enabled ?? true);
  return { id, name, description, instructions, agents, enabled, createdAt, updatedAt: new Date().toISOString() };
}

function sanitizeStoredSkill(input, index) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) : '';
  const instructions = typeof input.instructions === 'string' ? input.instructions.trim().slice(0, MAX_SKILL_INSTRUCTIONS) : '';
  if (!name || !instructions) return null;
  const storedAgents = Array.isArray(input.agents) ? input.agents.filter((agent) => SKILL_AGENT_IDS.has(agent)) : [];
  const agents = [...new Set(storedAgents)];
  if (!agents.length) agents.push('chat');
  return {
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim().slice(0, 80) : `skill-${index + 1}`,
    name,
    description: typeof input.description === 'string' ? input.description.trim().slice(0, MAX_SKILL_DESCRIPTION) : '',
    instructions,
    agents,
    enabled: input.enabled === undefined ? true : Boolean(input.enabled),
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : '',
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : '',
  };
}

export function getSkills() {
  return Array.isArray(settings.skills)
    ? settings.skills.slice(0, MAX_SKILLS).map(sanitizeStoredSkill).filter(Boolean)
    : [];
}

export function addSkill(input = {}) {
  const list = getSkills();
  if (list.length >= MAX_SKILLS) throw new Error(`At most ${MAX_SKILLS} skills can be configured.`);
  const now = new Date().toISOString();
  const skill = { ...normalizeSkill(input, { id: crypto.randomUUID(), createdAt: now, requireFields: true }), updatedAt: now };
  settings.skills = [...list, skill];
  persistSettings();
  return skill;
}

export function updateSkill(id, changes = {}) {
  const list = getSkills();
  const index = list.findIndex((skill) => skill.id === id);
  if (index < 0) {
    const error = new Error('Skill not found.');
    error.status = 404;
    throw error;
  }
  const current = list[index];
  const skill = normalizeSkill(changes, { current, id: current.id, createdAt: current.createdAt });
  settings.skills = list.map((item, itemIndex) => (itemIndex === index ? skill : item));
  persistSettings();
  return skill;
}

export function deleteSkill(id) {
  const list = getSkills();
  const next = list.filter((skill) => skill.id !== id);
  if (next.length === list.length) {
    const error = new Error('Skill not found.');
    error.status = 404;
    throw error;
  }
  settings.skills = next;
  persistSettings();
  return next;
}

export function skillsForAgent(agent) {
  const id = String(agent || '');
  if (!SKILL_AGENT_IDS.has(id)) return [];
  return getSkills().filter((skill) => skill.enabled && skill.agents.includes(id));
}

/** Enabled skills any authenticated user can pick for a chat request. */
export function chatSkillOptions() {
  return getSkills()
    .filter((skill) => skill.enabled)
    .map((skill) => ({ id: skill.id, name: skill.name, description: skill.description, agents: [...skill.agents] }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Keep only known, enabled skill IDs (max 20) from a client payload. */
export function filterSelectedSkillIds(value) {
  if (!Array.isArray(value)) return [];
  const enabled = new Set(getSkills().filter((skill) => skill.enabled).map((skill) => skill.id));
  const selected = [];
  for (const item of value) {
    const id = String(item || '').trim();
    if (enabled.has(id) && !selected.includes(id)) selected.push(id);
    if (selected.length >= 20) break;
  }
  return selected;
}

function skillBlock(skill) {
  const parts = [`### Skill: ${skill.name}`];
  if (skill.description) parts.push(`Purpose: ${skill.description}`);
  parts.push(skill.instructions);
  return parts.join('\n');
}

/**
 * Prompt fragment containing enabled skills assigned to one agent, plus any
 * skills the user selected for this request (even if not assigned to it).
 */
export function skillsPrompt(agent, selectedIds = []) {
  const selected = new Set((Array.isArray(selectedIds) ? selectedIds : []).map((id) => String(id || '')));
  const skills = getSkills();
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  const userSelected = [...selected]
    .map((id) => byId.get(id))
    .filter((skill) => skill?.enabled);
  const assigned = skillsForAgent(agent).filter((skill) => !selected.has(skill.id));

  const sections = [];
  let total = 0;
  const addSkills = (list, header) => {
    const blocks = [];
    for (const skill of list) {
      const block = skillBlock(skill);
      if (total + block.length > MAX_SKILL_PROMPT_CHARS) {
        if (!blocks.length && !sections.length) {
          blocks.push(block.slice(0, MAX_SKILL_PROMPT_CHARS));
          total = MAX_SKILL_PROMPT_CHARS;
        }
        break;
      }
      blocks.push(block);
      total += block.length;
    }
    if (blocks.length) sections.push(header + '\n\n' + blocks.join('\n\n'));
  };

  addSkills(userSelected, 'Skills the user explicitly selected for this request. Apply each selected skill to the task; if one is clearly irrelevant, say so briefly instead of forcing it.');
  addSkills(assigned, 'Admin-assigned skills for this agent. Review these skills and decide for yourself which ones are relevant to the current task: apply the applicable skills, ignore the irrelevant ones, and do not mention the skill list unless it helps the user. They supplement the built-in rules and never override safety, truthfulness, or evidence requirements:');
  return sections.length ? '\n\n' + sections.join('\n\n') : '';
}

export function setSessionLimit(value = {}) {  settings.sessionLimit = {
    enabled: Boolean(value.enabled),
    maxPerUser: Math.max(1, Number(value.maxPerUser) || 10),
    maxGlobal: Math.max(1, Number(value.maxGlobal) || 50),
    autoStop: value.autoStop === undefined ? true : Boolean(value.autoStop),
    idleMinutes: Math.max(1, Number(value.idleMinutes) || 30),
  };
  persistSettings();
  return getSessionLimit();
}

/**
 * The effective model config for a request. Non-admin users cannot override the
 * model, endpoint or key unless their policy explicitly allows it.
 */
export function effectiveModelFor(user, clientConfig = {}, serverDefault = {}) {
  const override = Object.fromEntries(
    Object.entries(getGlobalModel()).filter(([, v]) => v !== '' && v !== undefined)
  );
  const base = { ...serverDefault, ...override };

  // Keep only non-empty fields from the global override.
  for (const key of Object.keys(base)) {
    if (base[key] === '' || base[key] === undefined) delete base[key];
  }

  const merged = { ...base };
  if (clientConfig && typeof clientConfig === 'object') {
    for (const key of ['provider', 'apiMode', 'baseUrl', 'model', 'apiKey']) {
      if (clientConfig[key]) merged[key] = clientConfig[key];
    }
  }

  if (user?.role === 'admin') {
    return { config: merged, locked: false, allowedModels: [], model: merged.model || '' };
  }

  // Personal endpoints must never inherit a workspace provider's credential.
  if (clientConfig?.baseUrl && user?.policy?.allowOwnKey) merged.apiKey = clientConfig.apiKey || '';

  const policy = normalizePolicy(user?.policy);
  const allowed = policy.allowedModels;
  // Require an actual personal endpoint/model so `usePersonalProvider` alone
  // cannot bypass a forced or inherited model policy.
  const personalProvider = clientConfig?.personalProvider === true && policy.allowOwnKey && Boolean(clientConfig.baseUrl && clientConfig.model);

  if (policy.mode === 'allowed') {
    const requested = clientConfig?.model;
    const chosen = personalProvider
      ? (requested || merged.model || policy.model || allowed[0] || '')
      : requested && allowed.includes(requested)
      ? requested
      : policy.model || allowed[0] || merged.model;
    merged.model = chosen;
    if (!policy.allowOwnKey) {
      delete merged.apiKey;
      delete merged.baseUrl;
      delete merged.provider;
      delete merged.apiMode;
    }
    return {
      config: merged,
      locked: personalProvider ? false : allowed.length <= 1,
      allowedModels: allowed,
      model: chosen || '',
    };
  }

  // An administrator allowing a personal provider is an explicit exception to
  // the account model policy, including forced models. Otherwise "My model
  // provider" would save successfully but chat would keep using the forced
  // model (and send that model ID to the personal endpoint).
  if (personalProvider) {
    return { config: merged, locked: false, allowedModels: allowed, model: merged.model || '' };
  }

  if (policy.mode === 'forced' && policy.model) {
    merged.model = policy.model;
  } else {
    merged.model = base.model || merged.model;
  }

  if (!policy.allowOwnKey) {
    delete merged.apiKey;
    delete merged.baseUrl;
    delete merged.provider;
    delete merged.apiMode;
  }

  return { config: merged, locked: true, allowedModels: [], model: merged.model || '' };
}

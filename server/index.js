import express from 'express';
import cors from 'cors';
import multer from 'multer';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { changeGoal } from './taskGoals.js';
import { execFile } from 'node:child_process';
import { v4 as uuidv4 } from 'uuid';
import { createSandbox, appendFilesToSandbox, removeFileFromSandbox, removeSandbox, removeSessionContainers, startSandbox, stopSandbox, recreateMcpContainer, ensureImages, sandboxStatus, cleanupOrphanContainers, availableRuntimes } from './container.js';
import { startMcpAndAnalyze, connectMcp } from './analyzer.js';
import { inspectSession } from './inspector.js';
import { assistInspector } from './inspectAssist.js';
import { startEnabledMcps, stopEnabledMcps, ensureMcpImage, testMcpServer } from './mcpRegistry.js';
import { MCP_PRESETS } from './mcpPresets.js';
import { SKILL_PRESETS } from './skillPresets.js';
import { runLeanreaTool, isLocalTool, safeInputTarget } from './leanreaTools.js';
import { answerQuestion, listModels, testConnection, setServerLlmDefaults, getServerLlmDefaults } from './qa.js';
import { loadOpencodeLlm } from './modelConfig.js';
import { listRecords, saveRecord, removeRecord, workspaceFor, saveWorkspace } from './sessionStore.js';
import { validWorkspace } from './workspace.js';
import { checkForAppUpdate, getUpdateStatus, startUpdateScheduler } from './updateChecker.js';
import { generateCaptcha, verifyCaptcha, captchaEnabled } from './captcha.js';
import { sanitizeFilename, sanitizeRelativePath, uniqueRelativePath, formatBytes } from './fileUtils.js';
import { csrfMiddleware, originMiddleware, rateLimitMiddleware, newCsrfToken, csrfTokenForRequest, CSRF_COOKIE } from './security.js';
import { audit, readAudit } from './audit.js';
import { startEgressProxy, stopEgressProxy, readEgressLog } from './egressProxy.js';
import { createJobManager, jobPayload } from './askJobs.js';
import { findEvidence, selectAnswerVersion } from './analysisRecords.js';
import { buildFindingsReport, normalizeFindingMetadata } from './findingsReport.js';
import { mapFinding, mapSessionFindings, mapChatRequest } from './mitre.js';
import { preserveSessionFiles, loadPreservedSessionFiles, removePreservedSessionFiles, removeSessionFile } from './sessionFiles.js';
import { expandArchiveEntries } from './archiveExtract.js';
import { createSandboxQuota } from './sandboxQuota.js';
import {
  listServers, addServer, updateServer, deleteServer, activateServer,
  getServerById, getActiveServer, resolveForModel, resolveUserAgentForBaseUrl,
} from './aiServers.js';
import { listCatalog, getCatalogEntry, addCatalog, updateCatalog, deleteCatalog, removeCatalogForServer } from './modelCatalog.js';
import {
  authenticate, createSession, destroySession, authMiddleware, adminOnly,
  publicUser, listUsers, addUser, updateUser, deleteUser, changeOwnPassword,
  maxSandboxesFor, listApiTokens, createApiToken, revokeApiToken,
  getGlobalModel, setGlobalModel, getSessionLimit, setSessionLimit,
  getSandboxTools, setSandboxTools, getMcpServers, setMcpServers,
  getSandboxRuntime, setSandboxRuntime, getSandboxImage, setSandboxImage,
  getEgressConfig, setEgressConfig, getModelFallback, setModelFallback,
  getSkills, addSkill, updateSkill, deleteSkill, SKILL_AGENTS, chatSkillOptions, filterSelectedSkillIds,
  getPersonalLlmConfig, getPersonalLlmProfile, savePersonalLlmConfig, validatePersonalLlmConfig,
  effectiveModelFor,
  cookieName, cookieOptions,
} from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const SESSIONS_ROOT = '/tmp/reva-sessions';
const MAX_SESSION_BYTES = 2 * 1024 * 1024 * 1024;
// A dropped folder is a whole package: allow up to 1000 files (2 GB total),
// matching the client-side folder reader and archive extractor.
const MAX_UPLOAD_FILES = Number(process.env.REVA_MAX_UPLOAD_FILES) || 1000;
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const MODE = process.env.REVA_MODE === 'server' ? 'server' : 'web';
const APP_VERSION = JSON.parse(readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')).version;

function loadLocalConfig() {
  try {
    return JSON.parse(readFileSync(path.resolve(__dirname, '..', 'config.local.json'), 'utf8'));
  } catch {
    return {};
  }
}

function withoutEmpty(obj = {}) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== ''));
}

// Endpoint/key defaults: env → config.local.json → OpenCode config → admin global setting.
const localConfig = loadLocalConfig();
const opencodeLlm = loadOpencodeLlm();
const envLlm = {
  provider: process.env.LLM_PROVIDER,
  apiMode: process.env.LLM_API_MODE,
  baseUrl: process.env.LLM_BASE_URL,
  apiKey: process.env.LLM_API_KEY,
  model: process.env.LLM_MODEL,
};

function applyModelDefaults() {
  const active = getActiveServer();
  const base = {
    ...(opencodeLlm || {}),
    ...withoutEmpty(localConfig.llm),
    ...withoutEmpty(envLlm),
    ...(active
      ? {
          provider: active.provider,
          apiMode: active.apiMode,
          baseUrl: active.baseUrl,
          apiKey: active.apiKey,
          model: active.defaultModel || active.models?.[0] || '',
        }
      : {}),
    ...withoutEmpty(getGlobalModel()),
  };
  setServerLlmDefaults(base);
  return base;
}

const initialDefaults = applyModelDefaults();
if (initialDefaults.model) {
  console.log(
    `Default model: ${initialDefaults.model} @ ${initialDefaults.baseUrl} ` +
      `(${initialDefaults.source || 'admin setting'}, key ${initialDefaults.apiKey ? 'present' : 'missing'})`
  );
}

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (_req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  if (_req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.use(rateLimitMiddleware);
app.use(originMiddleware);
app.use(express.json({ limit: '10mb' }));
app.use(express.static(PUBLIC_DIR, {
  setHeaders: (res, filePath) => {
    if (/\.(html|js|css)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-store');
    }
  },
}));

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      import('node:fs').then(({ mkdirSync }) => {
        mkdirSync(SESSIONS_ROOT, { recursive: true });
        cb(null, SESSIONS_ROOT);
      }).catch(cb);
    },
    filename: (_req, file, cb) => {
      cb(null, `${uuidv4()}${path.extname(file.originalname || '')}`);
    },
  }),
  limits: { fileSize: 200 * 1024 * 1024, files: MAX_UPLOAD_FILES, fields: 8, fieldSize: 1024 * 1024, parts: MAX_UPLOAD_FILES + 8 },
});

// Accept both the legacy single `file` field and the multi-file `files` field.
const uploadFields = upload.fields([
  { name: 'file', maxCount: 1 },
  { name: 'files', maxCount: MAX_UPLOAD_FILES },
]);

/** Flatten multer's field map into upload entries with requested package paths. */
function uploadedEntries(req) {
  const single = req.files?.file || [];
  const multi = req.files?.files || [];
  const all = [...single, ...multi];
  let paths = [];
  try {
    paths = JSON.parse(req.body?.paths || '[]');
  } catch {
    paths = [];
  }
  if (!Array.isArray(paths)) paths = [];

  return all.map((file, index) => ({
    hostFilePath: file.path,
    size: Number(file.size) || 0,
    requestedPath: index < single.length
      ? file.originalname
      : (paths[index - single.length] || file.originalname),
  }));
}

function prepareEntries(rawEntries, existingFiles = []) {
  const taken = new Set((existingFiles || []).map((file) => file.relPath).filter(Boolean));
  return rawEntries.map((entry) => {
    const relPath = uniqueRelativePath(
      sanitizeRelativePath(entry.requestedPath, 'sample.bin'),
      taken
    );
    return { hostFilePath: entry.hostFilePath, relPath };
  });
}

async function cleanupUploads(rawEntries) {
  await Promise.all(rawEntries.map((entry) =>
    fs.rm(entry.hostFilePath, { force: true }).catch(() => {})
  ));
}

function uploadBytes(rawEntries) {
  return rawEntries.reduce((sum, entry) => sum + (Number(entry.size) || 0), 0);
}

const sessions = new Map();
const sandboxQuota = createSandboxQuota(sessions, maxSandboxesFor);
const resuming = new Map();
// A chat request can ask for MITRE mapping in natural language. Finish the
// answer first (so its evidence and technique rows exist), persist whatever
// mapping it produced, then announce "Answer ready" last.
const answerWithMitreMapping = async (session, question, config, emit, signal, options) => {
  let answerReady = false;
  const forward = event => {
    if (event?.type === 'status' && /^Answer ready\.?$/i.test(String(event.text || '').trim())) {
      answerReady = true;
      return;
    }
    emit(event);
  };
  const result = await answerQuestion(session, question, config, forward, signal, options);
  try {
    if (!signal?.aborted) {
      const mapping = await mapChatRequest(session, question, result, config, {
        signal,
        onStatus: event => { if (!signal?.aborted) emit(event); },
      });
      if (mapping) {
        result.mitreMapping = { mapped: mapping.mapped, added: mapping.added, pending: mapping.pending, error: mapping.error };
        if (mapping.changed) saveRecord(session);
      }
    }
  } catch (err) {
    console.error(`Chat MITRE mapping failed: ${err.message}`);
  }
  if (answerReady && !signal?.aborted) emit({ type: 'status', text: 'Answer ready' });
  return result;
};
const jobManager = createJobManager({
  answer: answerWithMitreMapping,
  save: saveRecord,
  isLive: session => !session.deleted && sessions.get(session.id) === session,
  audit: (user, event, session) => {
    if (user) audit(user, 'agent_tool', session.id, 200,
      `${event.tool || '?'} ${JSON.stringify(event.args || {}).slice(0, 180)}`);
  },
});
const askJobs = jobManager.jobs;
const startAskJob = (session, question, config, options = {}) => {
  const { fallbackConfigs, ...primary } = config;
  return jobManager.start(session, question, primary, {
    ...options,
    fallbackConfigs,
    model: options.model || primary.model,
    provider: options.provider || primary.provider,
  });
};

function filesFor(s) {
  if (Array.isArray(s.files) && s.files.length) return s.files;
  if (!s.filename) return [];
  return [{
    name: s.filename,
    relPath: s.filename,
    path: s.container?.targetPath || `/workspace/input/${s.filename}`,
    size: s.size || 0,
  }];
}

function serializeSession(s) {
  const files = filesFor(s);
  return {
    id: s.id,
    filename: s.filename,
    size: s.size,
    createdAt: s.createdAt,
    ownerId: s.ownerId,
    container: s.container,
    availableTools: s.availableTools,
    analysis: s.analysis ? { ...s.analysis, files } : s.analysis,
    files,
    fileCount: files.length,
    artifacts: Array.isArray(s.artifacts) ? s.artifacts : [],
    chatHistory: s.chatHistory,
    findings: s.findings || [],
    goals: s.goals || [],
    busy: Boolean(s.busy),
    activeJobId: s.activeJobId || null,
    latestJob: s.jobs?.length ? jobPayload(jobManager.get(s, s.jobs.at(-1).id)) : null,
    updatedAt: s.updatedAt || s.createdAt,
  };
}

function getOwnedSession(req, res) {
  const session = sessions.get(req.params.id);
  if (!session || session.deleted) {
    res.status(404).json({ error: 'Session not found' });
    return null;
  }
  if (req.user.role !== 'admin' && session.ownerId !== req.user.id) {
    res.status(403).json({ error: 'This sandbox belongs to another user' });
    return null;
  }
  return session;
}

function modelInfoFor(user, clientConfig = {}) {
  if (user?.role !== 'admin' && clientConfig?.usePersonalProvider === true && user?.policy?.allowOwnKey) {
    const personal = getPersonalLlmConfig(user);
    if (personal?.baseUrl && personal?.model) {
      const info = effectiveModelFor(user, { ...personal, personalProvider: true }, getServerLlmDefaults());
      return { ...info, config: { ...info.config, apiKey: personal.apiKey, apiMode: personal.apiMode, restrictPersonalEndpoint: true } };
    }
  }
  const info = effectiveModelFor(user, clientConfig, getServerLlmDefaults());
  if (user?.role !== 'admin' && user?.policy?.allowOwnKey && clientConfig?.baseUrl) info.config.restrictPersonalEndpoint = true;
  return info;
}

function touch(session) {
  session.lastActiveAt = new Date().toISOString();
}

async function resumeSession(session) {
  if (resuming.has(session.id)) return resuming.get(session.id);
  const release = sandboxQuota.reserve(session.ownerId, session.id);
  const work = (async () => {
    try {
      return await resumeSandbox(session);
    } catch (err) {
      await suspendSession(session).catch(() => {});
      throw err;
    } finally {
      release();
      resuming.delete(session.id);
    }
  })();
  resuming.set(session.id, work);
  return work;
}

async function resumeSandbox(session) {
  let status;
  try {
    status = await startSandbox(session.container);
  } catch (err) {
    if (!['SESSION_VOLUME_MISSING', 'SESSION_FILES_MISSING'].includes(err.code)) throw err;
    const recoveryFiles = await loadPreservedSessionFiles(session.id, session.recoveryFiles || []);
    if (!recoveryFiles.length) {
      throw new Error(`The Docker sandbox files for this session are missing, and this older session has no recovery copy. Restore a data backup or re-upload the original file to create a new session. (${err.message})`);
    }
    session.mcp?.close();
    session.mcp = null;
    await removeSessionContainers(session.container);
    const restoredContainer = await createSandbox({
      sessionId: session.id,
      files: recoveryFiles,
      network: Boolean(session.container?.network),
    });
    const restored = await startMcpAndAnalyze(
      restoredContainer.mcp,
      restoredContainer.filename,
      restoredContainer.targetPath,
      restoredContainer.files,
    );
    session.container = restoredContainer;
    // Keep the user-visible session title; the container metadata still holds the real file name.
    if (!session.filename) session.filename = restoredContainer.filename;
    session.size = restoredContainer.sizeInSandbox;
    session.files = restoredContainer.files;
    session.mcp = restored.mcp;
    session.availableTools = restored.availableTools;
    session.analysis = {
      ...restored.analysis,
      files: restoredContainer.files,
      fileCount: restoredContainer.fileCount,
    };
    session.stopped = false;
    touch(session);
    saveRecord(session);
    return session;
  }
  if (status.recreated?.mcp && session.mcp) {
    session.mcp.close();
    session.mcp = null;
  }
  if (session.mcp) {
    if (!session.extraMcps?.length && getMcpServers().some((server) => server.enabled)) {
      session.extraMcps = await startEnabledMcps(session);
    }
    touch(session);
    return session;
  }
  await new Promise((resolve) => setTimeout(resolve, 700));
  const restored = await connectMcp(session.container.mcp, session.container.targetPath);
  session.mcp = restored.mcp;
  session.availableTools = restored.availableTools;
  session.extraMcps = await startEnabledMcps(session);
  session.stopped = false;
  touch(session);
  saveRecord(session);
  return session;
}

async function suspendSession(session) {
  session.stopping = true;
  if (session.mcp) {
    try {
      session.mcp.close();
    } catch {
      // the MCP transport may already be gone
    }
    session.mcp = null;
  }
  session.stopped = true;
  await stopEnabledMcps(session);
  await stopSandbox(session.container);
  session.stopping = false;
  saveRecord(session);
}

// ---------- Public ----------

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, activeSessions: sessions.size, version: APP_VERSION, mode: MODE });
});

app.get('/api/server/info', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    name: 'REVA',
    version: APP_VERSION,
    mode: MODE,
    web: true,
    clientLogin: true,
    captcha: captchaEnabled(),
  });
});

app.get('/api/update/status', (_req, res) => {
  res.json({ update: getUpdateStatus() });
});

app.get('/api/auth/captcha', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!captchaEnabled()) return res.json({ id: '', svg: '', disabled: true });
  res.json({ ...generateCaptcha(), disabled: false });
});

app.get('/api/auth/csrf', (req, res) => {
  const token = csrfTokenForRequest(req);
  res.setHeader('Cache-Control', 'no-store');
  res.cookie(CSRF_COOKIE, token, { httpOnly: false, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' || process.env.REVA_FORCE_SECURE_COOKIES === '1', path: '/' });
  res.json({ token });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password, captchaId, captcha } = req.body || {};
  if (captchaEnabled() && !verifyCaptcha(captchaId, captcha)) {
    audit(username || 'anonymous', 'captcha_denied', '/api/auth/login', 401);
    return res.status(401).json({ error: 'Captcha is incorrect or expired.' });
  }
  const result = authenticate(username, password, req.ip || req.socket.remoteAddress || '');
  if (result.error) {
    audit(username || 'anonymous', 'login_failed', '/api/auth/login', 401);
    return res.status(401).json({ error: result.error });
  }

  const token = createSession(result.user.id);
  const csrfToken = newCsrfToken();
  res.cookie(cookieName, token, cookieOptions);
  res.cookie(CSRF_COOKIE, csrfToken, { httpOnly: false, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' || process.env.REVA_FORCE_SECURE_COOKIES === '1', path: '/' });
  audit(result.user.username, 'login', '/api/auth/login', 200);
  res.json({ user: publicUser(result.user), csrfToken });
});

// Native clients authenticate directly with username/password and receive a
// session token they send as Authorization: Bearer. No browser cookie is
// issued. The browser sign-in route above keeps its interactive captcha; the
// desktop client skips that captcha by design and stays protected by the
// per-account attempt throttle and request rate limits.
app.post('/api/auth/client/login', (req, res) => {
  const { username, password } = req.body || {};
  const result = authenticate(username, password, req.ip || req.socket.remoteAddress || '');
  if (result.error) {
    audit(username || 'anonymous', 'client_login_failed', '/api/auth/client/login', 401);
    return res.status(401).json({ error: result.error });
  }
  const token = createSession(result.user.id);
  audit(result.user.username, 'client_login', '/api/auth/client/login', 200);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ token, user: publicUser(result.user) });
});

// All remaining /api routes require a logged-in user.
app.use('/api', authMiddleware);
app.use('/api', csrfMiddleware);
app.use('/api', (req, res, next) => {
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) {
    res.on('finish', () => {
      audit(req.user?.username, req.method.toLowerCase(), req.path, res.statusCode);
    });
  }
  next();
});

// ---------- Auth / account ----------

app.get('/api/docs', (_req, res) => {
  res.type('text/markdown').sendFile(path.resolve(__dirname, '..', 'docs', 'API.md'));
});

app.get('/api/account/tokens', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ tokens: listApiTokens(req.user) });
});

app.post('/api/account/tokens', (req, res) => {
  // Creating credentials requires a logged-in browser and its CSRF token.
  if (req.authType !== 'cookie') return res.status(403).json({ error: 'Sign in through the web app to create API tokens.' });
  res.setHeader('Cache-Control', 'no-store');
  try {
    res.status(201).json(createApiToken(req.user, req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/account/tokens/:tokenId', (req, res) => {
  if (!revokeApiToken(req.user, req.params.tokenId)) return res.status(404).json({ error: 'API token not found' });
  res.json({ revoked: true });
});

app.get('/api/auth/me', (req, res) => {
  const info = modelInfoFor(req.user);
  res.json({
    user: publicUser(req.user),
    model: {
      model: info.model,
      locked: info.locked,
      allowedModels: info.allowedModels,
      mode: req.user.role === 'admin' ? 'admin' : (req.user.policy?.mode || 'inherit'),
    },
  });
});

app.get('/api/account/llm', (req, res) => {
  const allowed = req.user.role !== 'admin' && Boolean(req.user.policy?.allowOwnKey);
  res.json({ allowed, profile: allowed ? getPersonalLlmProfile(req.user) : null });
});

app.put('/api/account/llm', (req, res) => {
  try {
    const profile = savePersonalLlmConfig(req.user, req.body || {});
    res.json({ profile });
  } catch (err) {
    res.status(403).json({ error: err.message });
  }
});

app.post('/api/account/llm/models', async (req, res) => {
  try {
    const config = validatePersonalLlmConfig(req.user, req.body || {}, { requireModel: false });
    res.json(await listModels({ ...config, restrictPersonalEndpoint: true }));
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not list provider models' });
  }
});

app.post('/api/account/llm/test', async (req, res) => {
  try {
    const config = validatePersonalLlmConfig(req.user, req.body || {});
    res.json(await testConnection({ ...config, restrictPersonalEndpoint: true }));
  } catch (err) {
    res.status(400).json({ error: err.message || 'Provider connection test failed' });
  }
});

app.get('/api/skills', (_req, res) => {
  res.json({ skills: chatSkillOptions() });
});

app.post('/api/auth/logout', (req, res) => {
  destroySession(req);
  res.clearCookie(cookieName, { path: '/' });
  res.json({ ok: true });
});

app.post('/api/auth/change-password', (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  try {
    changeOwnPassword(req.user, currentPassword, newPassword);
    // Password changes invalidate every previous token. Issue one fresh token
    // so the account owner is not stranded with a stale credential.
    if (req.authType === 'bearer') {
      if (req.authMethod === 'client-session') {
        const token = createSession(req.user.id);
        return res.json({ ok: true, token });
      }
      return res.json({ ok: true });
    }
    const token = createSession(req.user.id);
    const csrfToken = newCsrfToken();
    res.cookie(cookieName, token, cookieOptions);
    res.cookie(CSRF_COOKIE, csrfToken, { httpOnly: false, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' || process.env.REVA_FORCE_SECURE_COOKIES === '1', path: '/' });
    res.json({ ok: true, csrfToken });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---------- Admin ----------

app.post('/api/update/check', adminOnly, async (_req, res) => {
  try {
    res.json({ update: await checkForAppUpdate({ force: true }) });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Update check failed' });
  }
});

app.get('/api/admin/users', adminOnly, (_req, res) => {
  res.json({ users: listUsers() });
});

app.post('/api/admin/users', adminOnly, (req, res) => {
  try {
    const user = addUser(req.body || {});
    res.status(201).json({ user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/admin/users/:id', adminOnly, (req, res) => {
  try {
    res.json({ user: updateUser(req.params.id, req.body || {}) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/users/:id', adminOnly, (req, res) => {
  try {
    deleteUser(req.params.id, req.user.id);
    res.json({ deleted: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/admin/settings', adminOnly, (_req, res) => {
  res.json({
    globalModel: getGlobalModel(),
    sessionLimit: getSessionLimit(),
    sandboxTools: getSandboxTools(),
    sandboxRuntime: getSandboxRuntime(),
    sandboxImage: getSandboxImage(),
    egress: getEgressConfig(),
    mcpServers: getMcpServers(),
    modelFallback: getModelFallback(),
  });
});

app.patch('/api/admin/settings', adminOnly, (req, res) => {
  const globalModel = req.body?.globalModel
    ? setGlobalModel(req.body.globalModel)
    : getGlobalModel();
  const sessionLimit = req.body?.sessionLimit
    ? setSessionLimit(req.body.sessionLimit)
    : getSessionLimit();
  const sandboxTools = req.body?.sandboxTools
    ? setSandboxTools(req.body.sandboxTools)
    : getSandboxTools();
  const sandboxRuntime = req.body?.sandboxRuntime
    ? setSandboxRuntime(req.body.sandboxRuntime)
    : getSandboxRuntime();
  const sandboxImage = req.body?.sandboxImage ? setSandboxImage(req.body.sandboxImage) : getSandboxImage();
  const egress = req.body?.egress ? setEgressConfig(req.body.egress) : getEgressConfig();
  const modelFallback = req.body?.modelFallback ? setModelFallback(req.body.modelFallback) : getModelFallback();
  const defaults = applyModelDefaults();
  const safeDefaults = { ...defaults };
  delete safeDefaults.apiKey;
  res.json({ globalModel, sessionLimit, sandboxTools, sandboxRuntime, sandboxImage, egress, modelFallback, defaults: safeDefaults });
});

// ---------- Admin: agent skills ----------

app.get('/api/admin/skills', adminOnly, (_req, res) => {
  res.json({ skills: getSkills(), agents: SKILL_AGENTS.map((agent) => ({ ...agent })) });
});

app.get('/api/admin/skill-presets', adminOnly, (_req, res) => {
  res.json({ presets: SKILL_PRESETS.map((preset) => ({ ...preset, agents: [...preset.agents] })) });
});

app.post('/api/admin/skills', adminOnly, (req, res) => {
  try {
    res.status(201).json({ skill: addSkill(req.body || {}) });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.patch('/api/admin/skills/:id', adminOnly, (req, res) => {
  try {
    res.json({ skill: updateSkill(req.params.id, req.body || {}) });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.delete('/api/admin/skills/:id', adminOnly, (req, res) => {
  try {
    res.json({ skills: deleteSkill(req.params.id) });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// ---------- Admin: optional MCP servers ----------

app.get('/api/admin/sandbox-runtime', adminOnly, async (_req, res) => {
  const runtimes = await availableRuntimes();
  res.json({ enabled: getSandboxRuntime() === 'gvisor', available: runtimes.includes('runsc'), runtimes });
});

app.get('/api/admin/mcp-servers', adminOnly, (_req, res) => {
  res.json({ servers: getMcpServers() });
});

app.get('/api/admin/egress', adminOnly, (_req, res) => {
  res.json({ config: getEgressConfig() });
});

app.get('/api/admin/egress/log', adminOnly, (req, res) => {
  res.json({ entries: readEgressLog(Number(req.query.limit) || 100) });
});

app.get('/api/admin/mcp-presets', adminOnly, (_req, res) => {
  res.json({ presets: MCP_PRESETS });
});

app.post('/api/admin/mcp-servers', adminOnly, (req, res) => {
  const input = req.body || {};
  const name = String(input.name || '').trim();
  const image = String(input.image || '').trim();
  const command = String(input.command || '').trim();
  if (!name || !image || !command) {
    return res.status(400).json({ error: 'Name, Docker image and command are required.' });
  }
  const list = getMcpServers();
  const server = {
    id: uuidv4(), name, image, command,
    env: input.env && typeof input.env === 'object' ? input.env : {},
    network: Boolean(input.network),
    enabled: false,
    memory: ['256m', '512m', '1g', '2g'].includes(input.memory) ? input.memory : '512m',
  };
  list.push(server);
  res.status(201).json({ servers: setMcpServers(list), server });
});

app.patch('/api/admin/mcp-servers/:id', adminOnly, (req, res) => {
  const list = getMcpServers();
  const index = list.findIndex((server) => server.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: 'MCP server not found' });
  list[index] = { ...list[index], ...(req.body || {}), id: list[index].id };
  res.json({ servers: setMcpServers(list), server: getMcpServers()[index] });
});

app.delete('/api/admin/mcp-servers/:id', adminOnly, (req, res) => {
  const list = getMcpServers().filter((server) => server.id !== req.params.id);
  res.json({ servers: setMcpServers(list) });
});

app.post('/api/admin/mcp-servers/:id/pull', adminOnly, async (req, res) => {
  const server = getMcpServers().find((item) => item.id === req.params.id);
  if (!server) return res.status(404).json({ error: 'MCP server not found' });
  const result = await ensureMcpImage(server.image);
  if (!result.ok) return res.status(500).json({ error: result.error });
  res.json({ ok: true, cached: result.cached, image: server.image });
});

app.post('/api/admin/mcp-servers/:id/test', adminOnly, async (req, res) => {
  const server = getMcpServers().find((item) => item.id === req.params.id);
  if (!server) return res.status(404).json({ error: 'MCP server not found' });
  try {
    const result = await testMcpServer(server);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Could not connect to the MCP server' });
  }
});

// ---------- Admin: stored AI servers ----------

app.get('/api/admin/audit', adminOnly, (req, res) => {
  res.json({ entries: readAudit(Number(req.query.limit) || 200) });
});

app.get('/api/admin/ai-servers', adminOnly, (_req, res) => {
  res.json({ servers: listServers() });
});

function addCatalogModelsForServer(serverId, models = []) {
  const known = new Set(listCatalog().filter((entry) => entry.serverId === serverId).map((entry) => entry.model));
  let added = 0;
  for (const raw of models) {
    const model = String(raw || '').trim();
    if (!model || known.has(model)) continue;
    addCatalog({ model, serverId });
    known.add(model);
    added++;
  }
  return added;
}
function removeCatalogModelsForServer(serverId, models = []) {
  const remove = new Set(models.map((model) => String(model || '').trim()).filter(Boolean));
  if (!remove.size) return;
  for (const entry of listCatalog()) {
    if (entry.serverId === serverId && remove.has(entry.model)) deleteCatalog(entry.id);
  }
}
function serverModelSet(server) {
  return [...new Set([...(server?.models || []), server?.defaultModel].filter(Boolean))];
}

app.post('/api/admin/ai-servers', adminOnly, (req, res) => {
  try {
    const server = addServer(req.body || {});
    addCatalogModelsForServer(server.id, serverModelSet(server));
    applyModelDefaults();
    res.status(201).json({ server });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/admin/ai-servers/:id', adminOnly, (req, res) => {
  try {
    const previous = getServerById(req.params.id);
    const server = updateServer(req.params.id, req.body || {});
    const previousModels = new Set(serverModelSet(previous));
    const nextModels = serverModelSet(server);
    const nextSet = new Set(nextModels);
    const removed = [...previousModels].filter((model) => !nextSet.has(model));
    if (removed.length) removeCatalogModelsForServer(server.id, removed);
    addCatalogModelsForServer(server.id, nextModels);
    applyModelDefaults();
    res.json({ server });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/ai-servers/:id', adminOnly, (req, res) => {
  try {
    removeCatalogForServer(req.params.id);
    deleteServer(req.params.id);
    applyModelDefaults();
    res.json({ deleted: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/ai-servers/:id/activate', adminOnly, (req, res) => {
  try {
    const server = activateServer(req.params.id);
    applyModelDefaults();
    res.json({ server });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post('/api/admin/ai-servers/:id/detect-models', adminOnly, async (req, res) => {
  try {
    const server = getServerById(req.params.id);
    if (!server) return res.status(404).json({ error: 'AI server not found' });
    const result = await listModels({
      provider: server.provider,
      apiMode: server.apiMode,
      baseUrl: server.baseUrl,
      apiKey: server.apiKey,
      userAgent: server.userAgent || '',
      model: server.defaultModel || server.models?.[0] || '',
    });
    const models = Array.isArray(result.models) ? result.models : [];
    const added = addCatalogModelsForServer(server.id, models);
    const current = getServerById(server.id);
    const catalogModels = listCatalog().filter((entry) => entry.serverId === server.id).map((entry) => entry.model);
    const merged = [...new Set([...(current.models || []), ...catalogModels, ...models])];
    const changes = {};
    let changed = false;
    if (merged.length !== (current.models || []).length || merged.some((model, index) => model !== (current.models || [])[index])) {
      changes.models = merged;
      changed = true;
    }
    // Repair a default model the provider no longer reports (renamed or
    // retired). Otherwise chat keeps sending the removed model ID and fails
    // even after a successful Detect models.
    if (!current.defaultModel || (models.length && !models.includes(current.defaultModel))) {
      const replacement = models[0] || merged.find((model) => model !== current.defaultModel) || '';
      if (replacement && replacement !== current.defaultModel) {
        changes.defaultModel = replacement;
        changed = true;
      }
    }
    if (changed) updateServer(server.id, changes);
    if (added || changed) applyModelDefaults();
    res.json({ models, added, server: listServers().find((item) => item.id === server.id) });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to detect models' });
  }
});

function syncCatalogToServer(entry, previous = null) {
  if (previous && previous.serverId !== entry.serverId) {
    const old = getServerById(previous.serverId);
    if (old) {
      const oldModels = (old.models || []).filter((model) => model !== previous.model);
      const changes = { models: oldModels };
      if (old.defaultModel === previous.model) changes.defaultModel = oldModels[0] || '';
      updateServer(old.id, changes);
    }
  }
  const server = getServerById(entry.serverId);
  if (!server) return;
  const models = [...(server.models || [])];
  if (previous && previous.model !== entry.model) {
    const index = models.indexOf(previous.model);
    if (index >= 0) models.splice(index, 1);
  }
  if (!models.includes(entry.model)) models.push(entry.model);
  const changes = { models };
  if (!server.defaultModel || (previous && server.defaultModel === previous.model)) changes.defaultModel = entry.model;
  updateServer(server.id, changes);
}

function unsyncCatalogFromServer(entry) {
  if (listCatalog().some((item) => item.id !== entry.id && item.serverId === entry.serverId && item.model === entry.model)) return;
  const server = getServerById(entry.serverId);
  if (!server) return;
  const models = (server.models || []).filter((model) => model !== entry.model);
  const changes = { models };
  if (server.defaultModel === entry.model) changes.defaultModel = models[0] || '';
  updateServer(server.id, changes);
}

app.get('/api/admin/models', adminOnly, (_req, res) => {
  res.json({ models: listCatalog() });
});

app.post('/api/admin/models', adminOnly, (req, res) => {
  try {
    const body = req.body || {};
    if (!getServerById(body.serverId)) return res.status(400).json({ error: 'Choose an AI server for this model.' });
    const entry = addCatalog(body);
    syncCatalogToServer(entry);
    applyModelDefaults();
    res.status(201).json({ model: entry });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/admin/models/:id', adminOnly, (req, res) => {
  try {
    const previous = getCatalogEntry(req.params.id);
    if (!previous) return res.status(404).json({ error: 'Model not found.' });
    const body = req.body || {};
    const serverId = body.serverId ?? previous.serverId;
    if (!getServerById(serverId)) return res.status(400).json({ error: 'Choose an AI server for this model.' });
    const entry = updateCatalog(previous.id, { ...body, serverId });
    if (entry.model !== previous.model || entry.serverId !== previous.serverId) syncCatalogToServer(entry, previous);
    applyModelDefaults();
    res.json({ model: entry });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/models/:id', adminOnly, (req, res) => {
  try {
    const entry = deleteCatalog(req.params.id);
    unsyncCatalogFromServer(entry);
    applyModelDefaults();
    res.json({ deleted: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---------- Model helpers ----------

app.get('/api/llm/config', (req, res) => {
  const info = modelInfoFor(req.user);
  res.json({
    provider: info.config.provider || '',
    apiMode: info.config.apiMode || '',
    baseUrl: info.config.baseUrl || '',
    model: info.model || '',
    hasKey: Boolean(info.config.apiKey),
    locked: info.locked,
    allowedModels: info.allowedModels,
    mode: req.user.role === 'admin' ? 'admin' : (req.user.policy?.mode || 'inherit'),
    canUseOwnKey: req.user.role !== 'admin' && Boolean(req.user.policy?.allowOwnKey),
    hasPersonalProvider: req.user.role !== 'admin' && Boolean(getPersonalLlmProfile(req.user).configured),
    catalogModels: req.user.role === 'admin'
      ? listCatalog().filter((entry) => entry.enabled).map((entry) => ({
        id: entry.id, model: entry.model, name: entry.name, serverId: entry.serverId,
        serverName: getServerById(entry.serverId)?.name || '',
      }))
      : [],
  });
});

function llmConfigFromBody(user, body = {}) {
  if (body.serverId) {
    const server = getServerById(body.serverId);
    if (!server) throw new Error('AI server not found');
    const baseUrl = String(body.baseUrl || server.baseUrl || '').trim().replace(/\/+$/, '');
    return {
      provider: String(body.provider || server.provider || 'custom').trim() || 'custom',
      apiMode: String(body.apiMode ?? server.apiMode ?? '').trim(),
      baseUrl,
      apiKey: body.apiKey ? String(body.apiKey).trim() : server.apiKey,
      userAgent: server.userAgent || '',
      model: body.model || server.defaultModel || server.models?.[0] || '',
    };
  }
  if (user?.role === 'admin' && body.baseUrl) {
    const baseUrl = String(body.baseUrl).trim().replace(/\/+$/, '');
    const resolved = resolveAskModel(user, body).config;
    return {
      provider: String(body.provider || resolved.provider || 'custom').trim() || 'custom',
      apiMode: String(body.apiMode ?? resolved.apiMode ?? '').trim(),
      baseUrl,
      apiKey: body.apiKey ? String(body.apiKey).trim() : '',
      userAgent: resolveUserAgentForBaseUrl(baseUrl),
      model: body.model || resolved.model || '',
    };
  }
  return resolveAskModel(user, body).config;
}

app.post('/api/llm/models', adminOnly, async (req, res) => {
  try {
    const result = await listModels(llmConfigFromBody(req.user, req.body || {}));
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to list models' });
  }
});

app.post('/api/llm/test', adminOnly, async (req, res) => {
  try {
    const result = await testConnection(llmConfigFromBody(req.user, req.body || {}));
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Connection test failed' });
  }
});

// ---------- Sandbox sessions ----------

app.get('/api/sessions', async (req, res) => {
  const mine = Array.from(sessions.values())
    .filter((s) => req.user.role === 'admin' || s.ownerId === req.user.id);
  const list = await Promise.all(mine.map(async (s) => ({
    id: s.id,
    filename: s.filename,
    size: s.size,
    fileCount: Array.isArray(s.files) && s.files.length ? s.files.length : 1,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt || s.createdAt,
    ownerId: s.ownerId,
    busy: Boolean(s.busy),
    sandbox: s.container?.sandbox,
    mcpContainer: s.container?.mcp,
    status: await sandboxStatus(s.container),
  })));
  res.json({ sessions: list, limit: getSessionLimit(), sandboxQuota: sandboxQuota.usage(req.user.id), used: {
    total: sessions.size,
    mine: Array.from(sessions.values()).filter((s) => s.ownerId === req.user.id).length,
  } });
});

app.post('/api/sessions', uploadFields, async (req, res) => {
  const rawEntries = uploadedEntries(req);

  if (!rawEntries.length) {
    return res.status(400).json({ error: 'No files uploaded. Send multipart fields "file" or "files".' });
  }

  let expandedUpload;
  try {
    expandedUpload = await expandArchiveEntries(rawEntries);
  } catch (err) {
    await cleanupUploads(rawEntries);
    return res.status(400).json({ error: err.message });
  }
  const uploadEntries = expandedUpload.entries;

  if (uploadBytes(uploadEntries) > MAX_SESSION_BYTES) {
    await cleanupUploads(rawEntries);
    await cleanupUploads(uploadEntries);
    await expandedUpload.cleanup();
    return res.status(413).json({ error: 'A session package can hold at most 2 GB.' });
  }

  const limit = getSessionLimit();
  if (limit.enabled) {
    const mine = Array.from(sessions.values()).filter((s) => s.ownerId === req.user.id).length;
    if (mine >= limit.maxPerUser) {
      await cleanupUploads([...rawEntries, ...uploadEntries]);
      await expandedUpload.cleanup();
      return res.status(409).json({
        error: `Session limit reached (${mine}/${limit.maxPerUser} for your account). Delete an older session or ask an admin to raise the limit.`,
      });
    }
    if (sessions.size >= limit.maxGlobal) {
      await cleanupUploads([...rawEntries, ...uploadEntries]);
      await expandedUpload.cleanup();
      return res.status(409).json({
        error: `Workspace session limit reached (${sessions.size}/${limit.maxGlobal}). Ask an admin to free or raise the limit.`,
      });
    }
  }

  const sessionId = uuidv4();
   const entries = prepareEntries(uploadEntries);
  let release;
  try {
    release = sandboxQuota.reserve(req.user.id, sessionId);
  } catch (err) {
    await cleanupUploads([...rawEntries, ...uploadEntries]);
    await expandedUpload.cleanup();
    return res.status(err.status || 500).json({ error: err.message, code: err.code });
  }
  let containerInfo = null;
  let mcp = null;
  let extraMcps = [];
  let recoveryFiles = [];

  try {
    await Promise.all(rawEntries.map((entry) => fs.chmod(entry.hostFilePath, 0o644).catch(() => {})));

    recoveryFiles = await preserveSessionFiles(sessionId, entries);

    const sandboxTools = getSandboxTools();
    containerInfo = await createSandbox({
      sessionId,
      files: entries,
      network: sandboxTools.enabled && sandboxTools.network,
    });
     await cleanupUploads([...rawEntries, ...uploadEntries]);
     await expandedUpload.cleanup();

    const result = await startMcpAndAnalyze(
      containerInfo.mcp,
      containerInfo.filename,
      containerInfo.targetPath,
      containerInfo.files
    );
    mcp = result.mcp;
    extraMcps = await startEnabledMcps({ id: sessionId, container: containerInfo });

    const session = {
      id: sessionId,
      filename: containerInfo.filename,
      size: containerInfo.sizeInSandbox,
      files: containerInfo.files,
      recoveryFiles,
      createdAt: new Date().toISOString(),
      ownerId: req.user.id,
      container: containerInfo,
      mcp,
      extraMcps,
      availableTools: result.availableTools,
      analysis: {
        ...result.analysis,
        files: containerInfo.files,
        fileCount: containerInfo.fileCount,
      },
      chatHistory: [],
      updatedAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
    };

    sessions.set(sessionId, session);
    saveRecord(session);
    res.status(201).json(serializeSession(session));
  } catch (err) {
    if (mcp) mcp.close();
    await stopEnabledMcps({ extraMcps });
    if (containerInfo) await removeSandbox(containerInfo);
    await removePreservedSessionFiles(sessionId).catch(() => {});
     await cleanupUploads([...rawEntries, ...uploadEntries]);
     await expandedUpload.cleanup();
    res.status(500).json({ error: err.message || 'Failed to analyze file in container' });
  } finally {
    release();
  }
});

app.post('/api/sessions/:id/files', (req, res, next) => {
  if (getOwnedSession(req, res)) next();
}, uploadFields, async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;

  const rawEntries = uploadedEntries(req);
  if (!rawEntries.length) {
    return res.status(400).json({ error: 'No files uploaded. Send multipart fields "file" or "files".' });
  }

  if (session.busy) {
    await cleanupUploads(rawEntries);
    return res.status(409).json({ error: 'Wait until the current answer finishes before adding files.' });
  }

  const existing = filesFor(session);
  const existingBytes = existing.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
  let expandedUpload;
  try {
    expandedUpload = await expandArchiveEntries(rawEntries, {
      existingFiles: existing.length,
      existingBytes,
    });
  } catch (err) {
    await cleanupUploads(rawEntries);
    return res.status(400).json({ error: err.message });
  }
  const uploadEntries = expandedUpload.entries;
  if (existing.length + uploadEntries.length > MAX_UPLOAD_FILES) {
    await cleanupUploads([...rawEntries, ...uploadEntries]);
    await expandedUpload.cleanup();
    return res.status(400).json({ error: `A session can contain at most ${MAX_UPLOAD_FILES} files.` });
  }
  if (existingBytes + uploadBytes(uploadEntries) > MAX_SESSION_BYTES) {
    await cleanupUploads([...rawEntries, ...uploadEntries]);
    await expandedUpload.cleanup();
    return res.status(413).json({ error: 'A session package can hold at most 2 GB.' });
  }

  const entries = prepareEntries(uploadEntries, existing);

  try {
    await Promise.all(uploadEntries.map((entry) => fs.chmod(entry.hostFilePath, 0o644).catch(() => {})));
    const addedRecoveryFiles = await preserveSessionFiles(session.id, entries);
    const added = await appendFilesToSandbox(session.container, entries);
    await cleanupUploads([...rawEntries, ...uploadEntries]);
    await expandedUpload.cleanup();

    session.files = [...existing, ...added];
    session.recoveryFiles = [...(session.recoveryFiles || []), ...addedRecoveryFiles];
    session.size = session.files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
    if (session.container) {
      session.container.files = session.files;
      session.container.fileCount = session.files.length;
      session.container.sizeInSandbox = session.size;
    }
    session.analysis = {
      ...(session.analysis || {}),
      files: session.files,
      fileCount: session.files.length,
    };
    session.updatedAt = new Date().toISOString();
    touch(session);
    saveRecord(session);

    res.json({ ...serializeSession(session), status: await sandboxStatus(session.container) });
  } catch (err) {
    for (const entry of entries) await removeSessionFile(session.id, entry.relPath).catch(() => {});
    await cleanupUploads([...rawEntries, ...uploadEntries]);
    await expandedUpload.cleanup();
    res.status(500).json({ error: err.message || 'Failed to add files to the sandbox' });
  }
});

app.delete('/api/sessions/:id/files', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;

  if (session.busy) {
    return res.status(409).json({ error: 'Wait until the current answer finishes before removing files.' });
  }

  const requested = String(req.body?.relPath || req.body?.path || req.query?.relPath || '').trim();
  const existing = filesFor(session);
  const removed = existing.find((file) =>
    file.relPath === requested ||
    file.path === requested ||
    file.name === requested
  );

  if (!removed) return res.status(404).json({ error: 'File not found in this session.' });
  if (existing.length <= 1) {
    return res.status(400).json({ error: 'A session must keep at least one file. Delete the whole session instead.' });
  }

  try {
    await removeFileFromSandbox(session.container, removed.relPath);

    const remaining = existing.filter((file) => file.relPath !== removed.relPath);
    await removeSessionFile(session.id, removed.relPath);
    session.files = remaining;
    session.recoveryFiles = (session.recoveryFiles || []).filter(file => file.relPath !== removed.relPath);
    session.size = remaining.reduce((sum, file) => sum + (Number(file.size) || 0), 0);

    const currentPrimary = session.container?.targetPath
      || session.analysis?.targetPath
      || `/workspace/input/${session.filename}`;
    const wasPrimary = removed.path === currentPrimary || removed.relPath === session.filename;

    if (wasPrimary) {
      const primary = remaining[0];
      session.filename = primary.name;
      if (session.container) {
        session.container.filename = primary.name;
        session.container.targetPath = primary.path;
      }
      session.activeTarget = primary.path;
      session.analysis = {
        filename: primary.name,
        targetPath: primary.path,
        activeTarget: primary.path,
        files: remaining,
        fileCount: remaining.length,
        stale: true,
      };

      // Rebuild the initial analysis for the new primary if the session is live.
      if (session.mcp) {
        session.mcp.close();
        session.mcp = null;
        try {
          const refreshed = await startMcpAndAnalyze(
            session.container.mcp,
            primary.name,
            primary.path,
            remaining
          );
          session.mcp = refreshed.mcp;
          session.availableTools = refreshed.availableTools;
          session.analysis = {
            ...refreshed.analysis,
            files: remaining,
            fileCount: remaining.length,
          };
        } catch {
          session.stopped = true;
        }
      }
    } else if (session.analysis) {
      session.analysis.files = remaining;
      session.analysis.fileCount = remaining.length;
      if (session.analysis.activeTarget === removed.path) {
        session.analysis.activeTarget = currentPrimary;
      }
    }

    if (session.activeTarget === removed.path) session.activeTarget = currentPrimary;
    if (session.container) {
      session.container.files = remaining;
      session.container.fileCount = remaining.length;
      session.container.sizeInSandbox = session.size;
    }

    session.updatedAt = new Date().toISOString();
    touch(session);
    saveRecord(session);
    res.json({ ...serializeSession(session), status: await sandboxStatus(session.container) });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to remove file from the sandbox' });
  }
});

app.patch('/api/sessions/:id/goals', (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  if (session.busy) return res.status(409).json({ error: 'Wait until the current answer finishes before changing goals.' });
  try {
    session.goals = changeGoal(session.goals, req.body);
    saveRecord(session);
    res.json({ goals: session.goals });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.patch('/api/sessions/:id', (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  const filename = String(req.body?.filename || '').trim();
  if (!filename) return res.status(400).json({ error: 'Filename is required' });
  session.filename = sanitizeFilename(filename);
  session.updatedAt = new Date().toISOString();
  saveRecord(session);
  res.json({ ok: true, filename: session.filename });
});

app.get('/api/sessions/:id', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  const status = await sandboxStatus(session.container);
  res.json({ ...serializeSession(session), status, workspace: workspaceFor(session.id, req.user.id) });
});

app.put('/api/sessions/:id/workspace', (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  const { state, revision } = req.body || {};
  if (!Number.isSafeInteger(revision) || revision < 0 || !validWorkspace(state, filesFor(session))) {
    return res.status(400).json({ error: 'Invalid workspace data.' });
  }
  const json = JSON.stringify(state);
  if (Buffer.byteLength(json) > 1024 * 1024) return res.status(413).json({ error: 'Workspace exceeds 1 MiB.' });
  if (!saveWorkspace(session.id, req.user.id, revision, json)) {
    return res.status(409).json({ error: 'Workspace changed on another device. Reload to use the saved version.' });
  }
  res.json({ revision: revision + 1 });
});

app.get('/api/sessions/:id/sandbox', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  res.json(await sandboxStatus(session.container));
});

app.post('/api/sessions/:id/resume', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  try {
    await resumeSession(session);
    res.json({ ...serializeSession(session), status: await sandboxStatus(session.container) });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Failed to resume sandbox', code: err.code });
  }
});

app.post('/api/sessions/:id/upgrade', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;

  if (session.busy) {
    return res.status(409).json({ error: 'Wait until the current answer finishes.' });
  }

  let release;
  try {
    release = sandboxQuota.reserve(session.ownerId, session.id);
    session.mcp?.close();
    session.mcp = null;
    session.container = await recreateMcpContainer(session.container);
    const restored = await connectMcp(session.container.mcp, session.container.targetPath);
    session.mcp = restored.mcp;
    session.availableTools = restored.availableTools;
    session.updatedAt = new Date().toISOString();
    saveRecord(session);
    res.json({ ...serializeSession(session), status: await sandboxStatus(session.container) });
  } catch (err) {
    if (release) await suspendSession(session).catch(() => {});
    res.status(err.status || 500).json({ error: err.message || 'Failed to upgrade sandbox', code: err.code });
  } finally {
    release?.();
  }
});

app.post('/api/sessions/:id/stop', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  if (session.busy) return res.status(409).json({ error: 'Stop the current analysis before stopping its sandbox.' });
  if (sandboxQuota.isPending(session.id) || session.stopping) return res.status(409).json({ error: 'A sandbox operation is already in progress.' });
  await suspendSession(session);
  res.json({ stopped: true, status: await sandboxStatus(session.container) });
});

app.post('/api/sessions/:id/ask/async', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;

  if (session.busy) {
    return res.status(409).json({ error: 'A question is already being processed for this session.' });
  }

  if (!session.mcp) {
    try {
      await resumeSession(session);
    } catch (err) {
      return res.status(409).json({ error: `Could not restart sandbox: ${err.message}` });
    }
  }
  // resumeSession yields to the event loop and another request may have
  // claimed the session while the sandbox was being restored.
  if (session.busy) return res.status(409).json({ error: 'A question is already being processed for this session.' });

  const { question, llmConfig } = req.body || {};
  const decisionMode = req.body?.decisionMode === true;
  if (!question || typeof question !== 'string' || !question.trim()) {
    return res.status(400).json({ error: 'Missing "question" string' });
  }

  touch(session);
  if (session.busy) return res.status(409).json({ error: 'A question is already being processed for this session.' });
  const job = startAskJob(session, question, buildAskConfig(req.user, llmConfig || {}), {
    auditUser: req.user.username, decisionMode,
    selectedSkills: filterSelectedSkillIds(req.body?.selectedSkills),
  });
  res.status(202).json({ jobId: job.id, sessionId: session.id });
});

app.get('/api/sessions/:id/jobs/:jobId', (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  const job = jobManager.get(session, req.params.jobId);
  if (!job || job.sessionId !== session.id) {
    return res.status(404).json({ error: 'Job not found' });
  }
  res.json(jobPayload(job));
});

app.get('/api/sessions/:id/jobs/:jobId/stream', (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  const job = jobManager.get(session, req.params.jobId);
  if (!job || job.sessionId !== session.id) {
    return res.status(404).json({ error: 'Job not found' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 1500\n\n');

  const send = (name, data) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);

  // Subscribe before sending the snapshot so a job that finishes between the
  // two cannot leave the stream hanging without a final event.
  if (!job.listeners) job.listeners = new Set();
  let ping;
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    clearInterval(ping);
    job.listeners.delete(listener);
  };
  const listener = (message) => {
    if (done) return;
    if (message.type === 'log') {
      send('log', message.event);
    } else if (message.type === 'final') {
      send('final', jobPayload(message.job));
      cleanup();
      res.end();
    }
  };
  job.listeners.add(listener);

  send('snapshot', { events: job.events || [], status: job.status });
  if (job.status !== 'running') {
    send('final', jobPayload(job));
    cleanup();
    return res.end();
  }

  ping = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', cleanup);
});

app.post('/api/sessions/:id/jobs/:jobId/stop', (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  const job = jobManager.get(session, req.params.jobId);
  if (!job || job.sessionId !== session.id) {
    return res.status(404).json({ error: 'Job not found' });
  }
  if (job.status !== 'running' || !job.controller) {
    return res.status(409).json({ error: 'This question is no longer running' });
  }
  job.controller.abort();
  res.json({ stopped: true });
});

app.post('/api/sessions/:id/edit-question/async', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  if (session.busy) return res.status(409).json({ error: 'A question is already being processed for this session.' });

  const history = session.chatHistory || [];
  const messageIndex = Number(req.body?.messageIndex);
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  if (!Number.isInteger(messageIndex) || history[messageIndex]?.role !== 'user') {
    return res.status(400).json({ error: 'Choose a user message to edit.' });
  }
  if (!question) return res.status(400).json({ error: 'The edited question cannot be empty.' });
  if (question.length > 20000) return res.status(400).json({ error: 'The edited question is too long.' });

  if (!session.mcp) {
    try {
      await resumeSession(session);
    } catch (err) {
      return res.status(409).json({ error: `Could not restart sandbox: ${err.message}` });
    }
  }
  if (session.busy) return res.status(409).json({ error: 'A question is already being processed for this session.' });

  const restoreChatHistory = history.map((message) => ({ ...message }));
  session.chatHistory = history.slice(0, messageIndex);
  touch(session);
  let job;
  try {
    job = startAskJob(
      session,
      question,
      buildAskConfig(req.user, req.body?.llmConfig || {}),
      { restoreChatHistory, decisionMode: req.body?.decisionMode === true, auditUser: req.user.username,
        selectedSkills: filterSelectedSkillIds(req.body?.selectedSkills) },
    );
  } catch (err) {
    session.chatHistory = restoreChatHistory;
    touch(session);
    return res.status(409).json({ error: err.message || 'Could not start the analysis.' });
  }
  res.status(202).json({ jobId: job.id, sessionId: session.id, question });
});

app.post('/api/sessions/:id/regenerate', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  if (session.busy) {
    return res.status(409).json({ error: 'A question is already being processed for this session.' });
  }

  const history = session.chatHistory || [];
  const replaceIndex = req.body?.messageIndex ?? history.length - 1;
  if (!Number.isInteger(replaceIndex) || history[replaceIndex]?.role !== 'assistant') {
    return res.status(400).json({ error: 'Choose an assistant answer to regenerate.' });
  }
  const lastUser = history.slice(0, replaceIndex).reverse().find((m) => m.role === 'user');
  if (!lastUser) return res.status(400).json({ error: 'There is no question to regenerate.' });

  if (!session.mcp) {
    try {
      await resumeSession(session);
    } catch (err) {
      return res.status(409).json({ error: `Could not restart sandbox: ${err.message}` });
    }
  }

  touch(session);
  const job = startAskJob(
    session,
    lastUser.content,
    buildAskConfig(req.user, req.body?.llmConfig || {}),
    { appendUser: false, replaceIndex, decisionMode: history[replaceIndex].decisionMode === true, auditUser: req.user.username,
      selectedSkills: filterSelectedSkillIds(lastUser.selectedSkills) },
  );
  res.status(202).json({ jobId: job.id, sessionId: session.id, question: lastUser.content });
});

app.get('/api/search', (req, res) => {
  const query = String(req.query.q || '').trim().toLowerCase();
  if (!query) return res.json({ results: [] });

  const results = [];
  for (const session of sessions.values()) {
    if (req.user.role !== 'admin' && session.ownerId !== req.user.id) continue;
    const messages = Array.isArray(session.chatHistory) ? session.chatHistory : [];
    const hit = messages.find((m) => String(m.content || '').toLowerCase().includes(query));
    const inName = String(session.filename || '').toLowerCase().includes(query);
    if (!hit && !inName) continue;
    const content = String(hit?.content || '');
    const at = hit ? content.toLowerCase().indexOf(query) : -1;
    results.push({
      id: session.id,
      filename: session.filename,
      createdAt: session.createdAt,
      role: hit?.role || '',
      snippet: hit ? content.slice(Math.max(0, at - 60), at + 140) : '',
    });
    if (results.length >= 50) break;
  }
  res.json({ results });
});

app.get('/api/sessions/:id/evidence/:evidenceId', (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  const evidence = findEvidence(session, req.params.evidenceId);
  if (!evidence) return res.status(404).json({ error: 'Evidence not found' });
  res.json(evidence);
});

app.patch('/api/sessions/:id/answers/:index/version', (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  if (session.busy) return res.status(409).json({ error: 'Wait for the current analysis to finish.' });
  const index = Number(req.params.index);
  if (!Number.isInteger(index) || session.chatHistory?.[index]?.role !== 'assistant') {
    return res.status(400).json({ error: 'Answer not found' });
  }
  try {
    session.chatHistory[index] = selectAnswerVersion(session.chatHistory[index], req.body?.version);
    saveRecord(session);
    res.json(serializeSession(session));
  } catch (err) { res.status(400).json({ error: err.message }); }
});

app.post('/api/sessions/:id/findings', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  const text = String(req.body?.text || '').trim();
  const evidenceId = String(req.body?.evidenceId || '');
  if (!text || text.length > 2000) return res.status(400).json({ error: 'A finding must contain 1–2000 characters.' });
  if (evidenceId && !findEvidence(session, evidenceId)) return res.status(400).json({ error: 'Evidence not found' });
  if ((session.findings?.length || 0) >= 100) return res.status(400).json({ error: 'This session already has 100 saved findings.' });
  let metadata;
  try {
    metadata = normalizeFindingMetadata(req.body || {});
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const finding = { id: uuidv4(), text, evidenceId, status: req.body?.status === 'verified' && evidenceId ? 'verified' : 'hypothesis', createdAt: new Date().toISOString(), ...metadata };
  // Automatic ATT&CK mapping: the model tags each new finding on save.
  // Technique IDs already written in the finding text are trusted as-is.
  if (!finding.techniques?.length) {
    try {
      const { config } = resolveAskModel(req.user, req.body?.llmConfig || {});
      const techniques = await mapFinding(session, finding, config);
      if (techniques.length) finding.techniques = techniques;
    } catch { /* Mapping is best-effort; a provider problem must not block the save. */ }
  }
  (session.findings ||= []).push(finding);
  saveRecord(session);
  res.status(201).json({ finding, findings: session.findings });
});

app.post('/api/sessions/:id/findings/map', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  if (!(session.findings || []).some(finding => !(finding.techniques?.length))) {
    return res.json({ findings: session.findings || [], mapped: 0, pending: 0, error: null });
  }
  let config;
  try {
    config = resolveAskModel(req.user, req.body?.llmConfig || {}).config;
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const result = await mapSessionFindings(session, config);
  saveRecord(session);
  res.json({ findings: session.findings, ...result });
});

app.get('/api/sessions/:id/findings/export', (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  const requested = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : (req.query.format ? '' : 'json');
  const format = requested === 'md' ? 'markdown' : requested;
  if (!['json', 'markdown', 'sarif'].includes(format)) {
    return res.status(400).json({ error: 'Unsupported findings export format. Choose json, markdown, or sarif.' });
  }
  const report = buildFindingsReport(session, format);
  const safeSessionId = session.id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'session';
  res.setHeader('Content-Type', report.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="reva-${safeSessionId}-findings.${report.extension}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(typeof report.body === 'string' ? report.body : JSON.stringify(report.body, null, 2));
});

app.delete('/api/sessions/:id/findings/:findingId', (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  session.findings = (session.findings || []).filter(f => f.id !== req.params.findingId);
  saveRecord(session);
  res.json({ findings: session.findings });
});

app.post('/api/sessions/:id/ask', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  if (session.busy) return res.status(409).json({ error: 'A question is already being processed for this session.' });

  if (!session.mcp) {
    try {
      await resumeSession(session);
    } catch (err) {
      return res.status(409).json({ error: `Could not restart sandbox: ${err.message}` });
    }
  }
  if (session.busy) return res.status(409).json({ error: 'A question is already being processed for this session.' });

  const { question, llmConfig } = req.body || {};
  const decisionMode = req.body?.decisionMode === true;
  if (!question || typeof question !== 'string' || !question.trim()) {
    return res.status(400).json({ error: 'Missing "question" string' });
  }

  touch(session);
  const config = buildAskConfig(req.user, llmConfig || {});
  audit(req.user.username, 'ask', session.id, 200, question.slice(0, 180));

  try {
    const job = startAskJob(session, question, config, { auditUser: req.user.username, decisionMode,
      selectedSkills: filterSelectedSkillIds(req.body?.selectedSkills) });
    await job.done;
    if (job.status !== 'done') return res.status(job.status === 'cancelled' ? 409 : 500).json({ error: job.error });
    res.json(job.result);
  } catch (err) {
    const status = err.status === 401 || err.status === 403 ? 400 : 500;
    res.status(status).json({ error: err.message || 'Failed to answer question' });
  }
});

app.patch('/api/sessions/:id/messages', (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  if (session.busy) {
    return res.status(409).json({ error: 'Wait until the current answer finishes before editing.' });
  }

  const history = req.body?.chatHistory;
  if (!Array.isArray(history) || history.some((m) => !m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string')) {
    return res.status(400).json({ error: 'Invalid chat history' });
  }

  if (history.length !== session.chatHistory.length || history.some((m, i) => m.role !== session.chatHistory[i].role)) {
    return res.status(400).json({ error: 'Editing cannot add, remove, or reorder messages.' });
  }
  session.chatHistory = history.map((m, i) => {
    const previous = session.chatHistory[i];
    if (m.content === previous.content) return previous;
    const { model, provider, evidence, toolCalls, usage, thinking, events, diagnostics, ...kept } = previous;
    // Edited prose is user supplied; retain original evidence in its answer version.
    if (m.role === 'assistant') {
      const versions = previous.versions?.length ? [...previous.versions] : [{ ...previous }];
      const edited = { id: uuidv4(), role: 'assistant', content: m.content, mode: 'user-edit', createdAt: new Date().toISOString() };
      versions.push(edited);
      return { ...edited, id: previous.id || edited.id, versions, selectedVersion: versions.length - 1 };
    }
    return { ...kept, content: m.content };
  });
  session.updatedAt = new Date().toISOString();
  saveRecord(session);
  res.json({ ok: true, chatHistory: session.chatHistory });
});

app.post('/api/sessions/:id/inspect', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  touch(session);
  return inspectSession(session, filesFor(session), req, res);
});

app.post('/api/sessions/:id/inspect/assist', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  touch(session);
  return assistInspector(session, filesFor(session), req, res, () => resolveAskModel(req.user, req.body.llmConfig || {}).config);
});

app.post('/api/sessions/:id/tool', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  if (session.busy) return res.status(409).json({ error: 'Wait for the current analysis before running a manual tool.' });

  if (!session.mcp) {
    try {
      await resumeSession(session);
    } catch (err) {
      return res.status(409).json({ error: `Could not restart sandbox: ${err.message}` });
    }
  }
  touch(session);

  const { tool, args } = req.body || {};
  if (!tool || typeof tool !== 'string') {
    return res.status(400).json({ error: 'Missing "tool" name' });
  }

  const owners = new Map();
  for (const item of session.availableTools || []) owners.set(item.name, session.mcp);
  for (const extra of session.extraMcps || []) {
    for (const item of extra.tools || []) {
      if (!owners.has(item.name)) owners.set(item.name, extra.client);
    }
  }

  try {
    const result = isLocalTool(tool)
      ? await runLeanreaTool(session, tool, args || {})
      : await (owners.get(tool) || session.mcp).callTool(tool, args || {});
    audit(req.user.username, 'tool_call', session.id, result?.ok === false ? 500 : 200,
      `${tool} ${JSON.stringify(args || {}).slice(0, 180)}`);

      if (tool === 'open_binary' && !result?.isError) {
        const requested = typeof args?.path === 'string' ? args.path : '';
        const safeTarget = safeInputTarget(requested);
        if (safeTarget) {
          session.activeTarget = safeTarget;
          if (session.analysis) session.analysis.activeTarget = safeTarget;
          saveRecord(session);
        }
    }

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Tool execution failed' });
  }
});

const ARTIFACT_ROOTS = { input: '/workspace/input', work: '/workspace/work' };

function artifactPath(artifact) {
  const root = ARTIFACT_ROOTS[artifact?.root];
  const rel = String(artifact?.relPath || '');
  if (!root || !/^[A-Za-z0-9._@+/-]+$/.test(rel) || rel.startsWith('/') || rel.includes('..')) return null;
  const target = path.posix.normalize(`${root}/${rel}`);
  return target.startsWith(`${root}/`) ? target : null;
}

function contentTypeFor(name = '') {
  const ext = String(name).toLowerCase().split('.').pop();
  const types = {
    txt: 'text/plain; charset=utf-8',
    md: 'text/markdown; charset=utf-8',
    json: 'application/json; charset=utf-8',
    py: 'text/plain; charset=utf-8',
    js: 'text/plain; charset=utf-8',
    c: 'text/plain; charset=utf-8',
    h: 'text/plain; charset=utf-8',
    log: 'text/plain; charset=utf-8',
    patch: 'text/plain; charset=utf-8',
    diff: 'text/plain; charset=utf-8',
    sh: 'text/plain; charset=utf-8',
    html: 'text/html; charset=utf-8',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
  };
  return types[ext] || 'application/octet-stream';
}

app.get('/api/sessions/:id/artifacts/:artifactId', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  const artifact = (session.artifacts || []).find((a) => a.id === req.params.artifactId);
  if (!artifact) return res.status(404).json({ error: 'Shared file not found' });
  const sandbox = session.container?.sandbox;
  if (!sandbox) return res.status(409).json({ error: 'Sandbox is not available' });

  const target = artifactPath(artifact);
  if (!target) return res.status(404).json({ error: 'Shared file path is invalid' });
  execFile('docker', ['exec', sandbox, 'cat', target], {
    maxBuffer: 128 * 1024 * 1024, encoding: 'buffer',
  }, (err, stdout) => {
    if (err) {
      return res.status(404).json({ error: 'File is no longer present in the sandbox' });
    }
    const safeName = String(artifact.name || 'artifact.bin').replace(/[^A-Za-z0-9._-]+/g, '_');
    const inline = req.query.inline === '1';
    const requestedType = contentTypeFor(safeName);
    const inlineType = /^image\/(png|jpeg|gif|webp)$/.test(requestedType) ? requestedType : 'text/plain; charset=utf-8';
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox;");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', inline ? inlineType : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`);
    res.setHeader('Content-Length', String(stdout.length));
    res.send(stdout);
  });
});

app.delete('/api/sessions/:id/artifacts/:artifactId', (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  const before = Array.isArray(session.artifacts) ? session.artifacts.length : 0;
  session.artifacts = (session.artifacts || []).filter((a) => a.id !== req.params.artifactId);
  if (session.artifacts.length === before) {
    return res.status(404).json({ error: 'Shared file not found' });
  }
  session.updatedAt = new Date().toISOString();
  saveRecord(session);
  res.json({ ok: true, artifacts: session.artifacts });
});

app.get('/api/sessions/:id/artifacts.zip', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  const sandbox = session.container?.sandbox;
  if (!sandbox) return res.status(409).json({ error: 'Sandbox is not available' });
  const artifacts = Array.isArray(session.artifacts) ? session.artifacts : [];
  if (!artifacts.length) return res.status(404).json({ error: 'No shared files yet' });

  const zipScript = [
    'import sys, zipfile',
    "z = zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED)",
    'for i in range(2, len(sys.argv), 2):',
    '    z.write(sys.argv[i], sys.argv[i + 1])',
    'z.close()',
  ].join('\n');

  const dest = `/workspace/work/exports/artifacts-${session.id.slice(0, 8)}.zip`;
  const argv = ['exec', '-w', '/workspace/work', sandbox, 'sh', '-c', 'mkdir -p /workspace/work/exports'];
  try {
    await new Promise((resolve, reject) => execFile('docker', argv, (err) => (err ? reject(err) : resolve())));
    const zipArgs = ['exec', '-w', '/workspace/work', sandbox, 'python3', '-c', zipScript, dest];
    const used = new Set();
    for (const artifact of artifacts) {
      let arc = String(artifact.name || 'artifact.bin').replace(/[^A-Za-z0-9._-]+/g, '_');
      if (used.has(arc)) arc = `${used.size}-${arc}`;
      used.add(arc);
       const target = artifactPath(artifact);
       if (!target) throw new Error('Stored artifact path is invalid');
       zipArgs.push(target, arc);
    }
    await new Promise((resolve, reject) => execFile('docker', zipArgs, (err) => (err ? reject(err) : resolve())));
    const buf = await new Promise((resolve, reject) => {
      execFile('docker', ['exec', sandbox, 'cat', dest], { maxBuffer: 512 * 1024 * 1024, encoding: 'buffer' }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
    });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="reva-${session.id.slice(0, 8)}-artifacts.zip"`);
    res.setHeader('Content-Length', String(buf.length));
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: `Could not build the archive: ${err.message}` });
  }
});

app.get('/api/sessions/:id/export.md', (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  const files = filesFor(session);
  const lines = [
    `# REVA session — ${session.filename || 'analysis'}`,
    '',
    `- Session: \`${session.id}\``,
    `- Created: ${session.createdAt}`,
    `- Files: ${files.length}`,
    ...files.slice(0, 50).map((f) => `  - \`${f.path || f.relPath}\` (${formatBytes(f.size || 0)})`),
    '',
    '## Conversation',
    '',
  ];
  for (const message of session.chatHistory || []) {
    lines.push(message.role === 'user' ? '### User' : '### REVA', '', message.content, '');
    if (message.role === 'assistant') {
      if (message.model) lines.push(`Model: ${message.model}; tokens: ${message.usage?.total_tokens ?? 'unknown'}`, '');
      if (message.versions?.length) lines.push(`Selected answer version: ${(message.selectedVersion ?? 0) + 1} of ${message.versions.length}`, '');
      for (const evidence of message.evidence || []) {
        const fence = '`'.repeat(Math.max(3, ...[...evidence.text.matchAll(/`+/g)].map(m => m[0].length + 1)));
        lines.push(`#### Evidence ${evidence.id} — ${evidence.tool} (${evidence.ok ? 'ok' : 'error'})`, '',
          JSON.stringify(evidence.args), '', `${fence}text`, evidence.text, fence, '');
      }
    }
  }
  if (session.findings?.length) {
    lines.push('## Saved findings', '');
    for (const finding of session.findings) lines.push(`- ${finding.status === 'verified' ? 'User-verified' : 'Hypothesis'}: ${finding.text} (${finding.evidenceId || 'no evidence'})`);
    lines.push('');
  }
  if (Array.isArray(session.artifacts) && session.artifacts.length) {
    lines.push('## Shared files', '');
    for (const a of session.artifacts) {
      lines.push(`- \`${a.name}\` (${formatBytes(a.size || 0)}, sha256 \`${a.sha256 || ''}\`) — ${a.description || ''}`);
    }
    lines.push('');
  }
  const name = `${String(session.filename || 'reva').replace(/[^A-Za-z0-9._-]+/g, '_')}-${session.id.slice(0, 8)}.md`;
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(lines.join('\n'));
});

app.delete('/api/sessions/:id', async (req, res) => {
  const session = getOwnedSession(req, res);
  if (!session) return;
  if (sandboxQuota.isPending(session.id) || session.stopping) return res.status(409).json({ error: 'A sandbox operation is already in progress.' });

  jobManager.cancelSession(session);
  session.stopping = true;
  session.mcp?.close();
  await stopEnabledMcps(session);
  await removeSandbox(session.container);
  await removePreservedSessionFiles(session.id);
  sessions.delete(req.params.id);
  removeRecord(req.params.id);
  res.json({ deleted: true, id: req.params.id });
});

// Multer and other unhandled request errors return JSON instead of an HTML stack.
app.use((err, _req, res, next) => {
  if (!err) return next();
  if (res.headersSent) return next(err);
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON request body' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large' });
  if (err.type === 'encoding.unsupported' || err.type === 'charset.unsupported') return res.status(415).json({ error: 'Unsupported request encoding' });
  if (err instanceof URIError) return res.status(400).json({ error: 'Invalid request path' });
  if (err instanceof multer.MulterError) {
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'A file exceeds the 200 MB limit.'
      : err.code === 'LIMIT_FILE_COUNT'
        ? 'Too many files in one upload (max 200).'
        : err.message;
    return res.status(400).json({ error: message });
  }
  console.error('Unhandled request error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

export function resolveAskModel(user, clientConfig) {
  const effective = modelInfoFor(user, clientConfig);
  const canUseOwnEndpoint = user.role === 'admin' || Boolean(user.policy?.allowOwnKey);
  const usingPersonalProvider = user.role !== 'admin' && clientConfig?.usePersonalProvider === true && canUseOwnEndpoint && Boolean(getPersonalLlmConfig(user)?.baseUrl);
  const config = { ...effective.config };

  if (
    !usingPersonalProvider &&
    !(canUseOwnEndpoint && (clientConfig.baseUrl || clientConfig.apiKey)) &&
    effective.model
  ) {
    const resolved = resolveForModel(effective.model);
    const { serverName, serverId, defaultModel, models, ...serverConfig } = resolved;
    Object.assign(config, serverConfig);
    // An admin's saved browser override can pin a provider model that the
    // provider has since renamed or removed. Fall back to the server's current
    // default instead of sending the dead model ID to the endpoint.
    if (
      user.role === 'admin' &&
      config.model &&
      defaultModel &&
      Array.isArray(models) &&
      models.length &&
      !models.includes(config.model)
    ) {
      config.model = defaultModel;
    }
  }

  // The UI can send its own baseUrl/apiKey (from localStorage), which skips
  // resolveForModel above. Still inherit the provider-specific User-Agent when
  // the endpoint belongs to a stored server, otherwise providers that gate on
  // the client (e.g. Xingchi) reject the request with 403.
  if (!config.userAgent) {
    config.userAgent = resolveUserAgentForBaseUrl(config.baseUrl);
  }

  return { ...effective, config, usingPersonalProvider };
}

function buildAskConfig(user, clientConfig = {}) {
  const { config, model, usingPersonalProvider } = resolveAskModel(user, clientConfig);
  const fallback = getModelFallback();
  const configuredModels = new Set(listServers().flatMap(server => [...(server.models || []), server.defaultModel].filter(Boolean)));
  config.fallbackConfigs = !usingPersonalProvider && fallback.enabled ? fallback.models.filter(candidate => candidate !== model && configuredModels.has(candidate)).filter(model => {
    if (user.role === 'admin') return true;
    const candidate = modelInfoFor(user, { model });
    return candidate.model === model;
  }).map(model => ({ ...resolveForModel(model), model })) : [];
  return config;
}

async function cleanupAll() {
  // Keep containers and volumes so saved sessions can be reopened after a restart.
  if (idleTimer) clearInterval(idleTimer);
  for (const session of sessions.values()) {
    for (const job of askJobs.values()) {
      if (job.sessionId === session.id) job.controller?.abort();
    }
    session.mcp?.close();
  }
  sessions.clear();
}

let idleTimer;

async function stopIdleSessions() {
  const limit = getSessionLimit();
  if (!limit.autoStop) return;

  const idleMs = limit.idleMinutes * 60_000;
  for (const session of sessions.values()) {
    if (!session.mcp || session.busy || sandboxQuota.isPending(session.id) || session.stopping) continue;
    const last = new Date(session.lastActiveAt || session.updatedAt || session.createdAt).getTime();
    if (Date.now() - last < idleMs) continue;

    try {
      await suspendSession(session);
      console.log(`Stopped idle sandbox ${session.container?.sandbox} (${session.filename})`);
    } catch (err) {
      console.error(`Could not stop idle sandbox ${session.container?.sandbox}:`, err.message);
    }
  }
}

async function restoreSessions() {
  const saved = listRecords();
  const keepContainers = [];
  const keepVolumes = [];

  for (const record of saved) {
    if (record.container?.sandbox) keepContainers.push(record.container.sandbox);
    if (record.container?.mcp) keepContainers.push(record.container.mcp);
    if (record.container?.zword) keepContainers.push(record.container.zword);
    if (record.container?.volume) keepVolumes.push(record.container.volume);
    if (record.container?.workVolume) {
      keepVolumes.push(record.container.workVolume);
    } else if (record.container?.sandbox) {
      // Records written before workVolume was persisted still have a
      // deterministic companion volume. Keep it during startup cleanup so a
      // restart does not silently erase the user's workspace.
      const suffix = String(record.container.sandbox).replace(/^reva-sbx-/, '');
      if (/^[A-Za-z0-9_-]+$/.test(suffix)) keepVolumes.push(`reva-work-${suffix}`);
    }
  }

  await cleanupOrphanContainers(keepContainers, keepVolumes);

  for (const record of saved) {
    const status = await sandboxStatus(record.container);
    let mcp = null;
    let availableTools = record.availableTools || [];

    if (status.running && record.container?.mcp) {
      try {
        const restored = await connectMcp(record.container.mcp, record.container.targetPath);
        mcp = restored.mcp;
        availableTools = restored.availableTools;
      } catch (err) {
        console.error(`Could not reconnect MCP for ${record.id}: ${err.message}`);
      }
    }

    const restoredSession = {
      ...record,
      busy: false,
      lastActiveAt: record.lastActiveAt || record.updatedAt || record.createdAt,
      mcp,
      availableTools,
    };
    sessions.set(record.id, restoredSession);
    jobManager.restore(restoredSession);
  }

  if (saved.length) {
    const live = Array.from(sessions.values()).filter((s) => s.mcp).length;
    console.log(`Restored ${saved.length} saved session(s) — ${live} with a live MCP connection.`);
  }
}

export { app, sessions, jobManager };

export async function startRevaServer({
  host = HOST,
  port = PORT,
  tlsCert = process.env.REVA_TLS_CERT,
  tlsKey = process.env.REVA_TLS_KEY,
} = {}) {
  const info = await ensureImages();
  console.log(`Images ready: ${info.sandboxImage} + ${info.mcpImage}`);
  await restoreSessions();
  await startEgressProxy();
  startUpdateScheduler();
  if (idleTimer) clearInterval(idleTimer);
  idleTimer = setInterval(() => {
    stopIdleSessions().catch(err => console.error('Idle sandbox cleanup failed:', err.message));
  }, 30_000);

  let server;
  let scheme = 'http';
  try {
    if (tlsCert || tlsKey) {
      if (!tlsCert || !tlsKey) throw new Error('Both --tls-cert and --tls-key are required for HTTPS.');
      scheme = 'https';
      server = https.createServer({ cert: readFileSync(tlsCert), key: readFileSync(tlsKey) }, app);
    } else {
      server = http.createServer(app);
    }

    await new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      server.once('error', onError);
      server.listen(port, host, () => {
        server.off('error', onError);
        resolve();
      });
    });
  } catch (error) {
    if (idleTimer) {
      clearInterval(idleTimer);
      idleTimer = null;
    }
    await cleanupAll();
    await stopEgressProxy();
    throw error;
  }

  const address = server.address();
  const actualPort = address && typeof address === 'object' ? address.port : port;
  let displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  if (displayHost.includes(':') && !displayHost.startsWith('[')) displayHost = `[${displayHost}]`;
  const url = `${scheme}://${displayHost}:${actualPort}`;
  console.log(`REVA ${MODE} server listening on ${url} (team server API enabled)`);
  return { server, url, host, port: actualPort, scheme, mode: MODE };
}

export async function stopRevaServer(runtime) {
  if (idleTimer) {
    clearInterval(idleTimer);
    idleTimer = null;
  }
  if (runtime?.server) {
    await new Promise((resolve) => {
      try {
        runtime.server.close(() => resolve());
        runtime.server.closeIdleConnections?.();
        runtime.server.closeAllConnections?.();
      } catch {
        resolve();
      }
    });
  }
  await cleanupAll();
  await stopEgressProxy();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let runtime;
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
    await stopRevaServer(runtime).catch(() => {});
    process.exit(0);
  });
  startRevaServer()
    .then((started) => { runtime = started; })
    .catch((err) => {
      console.error('Failed to start REVA:', err.message || err);
      process.exit(1);
    });
}

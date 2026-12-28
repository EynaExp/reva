import { eventConsumer } from './jobEvents.js';
import { renderMarkdown } from './markdown.js';
import { apiTypeOption, apiTypes } from './llmProtocols.js';
import { createChatDrafts } from './chatDrafts.js';
import { createGoalsMenu } from './goals.js';
import { createInspector } from './inspector.js';
import { collectDrop, collectFileList, MAX_UPLOAD_FILES } from './folderDrop.js';
import { activityEventsForMessage, buildActivityTrace, describeActivityLog, formatActivityDuration } from './activityTrace.js';

const chatDrafts = createChatDrafts(localStorage, sessionStorage);
function saveChatDraft() {
  chatDrafts.set(state.user?.id, state.session?.id, els.chatInput.value, inspector.getAttachment());
}

const state = {
  user: null,
  modelInfo: null,
  modelConfig: null,
  personalLlm: null,
  usePersonalProvider: false,
  session: null,
  asking: false,
  chatControl: null,
  llmConfig: loadLlmConfig(),
  chosenModel: localStorage.getItem('reva_chosen_model') || '',
  users: [],
  editingUser: null,
  aiServers: [],
  editingAiServer: null,
  storedModels: [],
  expandedAiProviders: new Set(),
  aiProvidersInitialized: false,
  editingStoredModel: null,
  skills: [],
  skillAgents: [],
  editingSkillId: null,
  availableSkills: [],
  selectedSkills: [],
  paletteIndex: -1,
  sessions: [],
  openingSessions: new Map(),
  sessionUsage: null,
  chatHistory: [],
  captchaId: '',
  viewToken: 0,
  jobWatcher: null,
  notificationsSeen: loadNotificationSeen(),
  updateInfo: null,
};
function loadNotificationSeen() {
  try {
    const raw = JSON.parse(localStorage.getItem('reva_notification_seen') || '[]');
    return new Set(Array.isArray(raw) ? raw.filter(id => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}
function saveNotificationSeen() {
  try {
    localStorage.setItem('reva_notification_seen', JSON.stringify([...state.notificationsSeen].slice(-80)));
  } catch {}
}
function loadDismissedJobNotices() {
  try {
    const raw = JSON.parse(localStorage.getItem('reva_dismissed_job_notices') || '[]');
    return new Set(Array.isArray(raw) ? raw.filter(id => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}
const dismissedJobNotices = loadDismissedJobNotices();
function saveDismissedJobNotices() {
  try {
    localStorage.setItem('reva_dismissed_job_notices', JSON.stringify([...dismissedJobNotices].slice(-80)));
  } catch {}
}
let sessionTooltipAnchor = null;

const $ = (id) => document.getElementById(id);
const els = {
  loginView: $('loginView'), loginForm: $('loginForm'), loginUsername: $('loginUsername'),
  loginPassword: $('loginPassword'), loginError: $('loginError'), loginBtn: $('loginBtn'),
  captchaWrap: $('captchaWrap'), captchaImage: $('captchaImage'), captchaRefreshBtn: $('captchaRefreshBtn'), loginCaptcha: $('loginCaptcha'),
  appHeader: $('appHeader'), userChip: $('userChip'), userAvatar: $('userAvatar'), sessionSidebar: $('sessionSidebar'),
  appBody: $('appBody'), sessionList: $('sessionList'), sessionUsage: $('sessionUsage'),
  newSessionBtn: $('newSessionBtn'), sessionSearch: $('sessionSearch'), sidebarToggleBtn: $('sidebarToggleBtn'),
  sidebarCollapseBtn: $('sidebarCollapseBtn'),
  userMenuBtn: $('userMenuBtn'), userMenu: $('userMenu'),
  menuAdminBtn: $('menuAdminBtn'), menuPersonalModelBtn: $('menuPersonalModelBtn'),
  menuPasswordBtn: $('menuPasswordBtn'), menuLogoutBtn: $('menuLogoutBtn'),
  menuApiTokensBtn: $('menuApiTokensBtn'), apiTokensModal: $('apiTokensModal'),
  apiTokensClose: $('apiTokensClose'), apiTokenForm: $('apiTokenForm'), apiTokenName: $('apiTokenName'),
  apiTokenDays: $('apiTokenDays'), apiTokenCreate: $('apiTokenCreate'), apiTokenSecret: $('apiTokenSecret'),
  apiTokenValue: $('apiTokenValue'), apiTokenCopy: $('apiTokenCopy'), apiTokenError: $('apiTokenError'), apiTokenList: $('apiTokenList'),
  menuUpdateBtn: $('menuUpdateBtn'), menuUpgradeBtn: $('menuUpgradeBtn'),
  notifBtn: $('notifBtn'), notifBadge: $('notifBadge'), notifPanel: $('notifPanel'),
  notifList: $('notifList'), notifEmpty: $('notifEmpty'), notifDismissAll: $('notifDismissAll'),
  modelPill: $('modelPill'), resetBtn: $('resetBtn'), stopBtn: $('stopBtn'),
  uploadView: $('uploadView'), dropZone: $('dropZone'), fileInput: $('fileInput'),
  folderInput: $('folderInput'), folderPickBtn: $('folderPickBtn'), filePickBtn: $('filePickBtn'),
  uploadStatus: $('uploadStatus'), uploadStatusText: $('uploadStatusText'), uploadError: $('uploadError'),
  uploadPercent: $('uploadPercent'), uploadProgress: $('uploadProgress'), uploadProgressFill: $('uploadProgressFill'),
  fileUploadStatus: $('fileUploadStatus'), fileUploadText: $('fileUploadText'), fileUploadPercent: $('fileUploadPercent'),
  fileUploadProgress: $('fileUploadProgress'), fileUploadFill: $('fileUploadFill'),
  workbenchView: $('workbenchView'),
  addFileInput: $('addFileInput'), addFolderInput: $('addFolderInput'), filePanel: $('filePanel'),
  filePanelList: $('filePanelList'), filePanelCount: $('filePanelCount'),
  filePanelAddBtn: $('filePanelAddBtn'), filePanelFolderBtn: $('filePanelFolderBtn'), filePanelToggleBtn: $('filePanelToggleBtn'),
  chatMessages: $('chatMessages'), chatForm: $('chatForm'), chatInput: $('chatInput'), chatSendBtn: $('chatSendBtn'), chatAttachBtn: $('chatAttachBtn'), chatActionSlot: $('chatActionSlot'),
  chatSkillsBtn: $('chatSkillsBtn'), chatSkillsCount: $('chatSkillsCount'), skillsMenu: $('skillsMenu'),
  skillsSearch: $('skillsSearch'), skillsList: $('skillsList'), skillsEmpty: $('skillsEmpty'), skillsMenuClear: $('skillsMenuClear'), skillsMenuSelectAll: $('skillsMenuSelectAll'), skillTooltip: $('skillTooltip'),
  chatModelBtn: $('chatModelBtn'), chatModelLabel: $('chatModelLabel'),
  chatIndex: $('chatIndex'), chatIndexMarkers: $('chatIndexMarkers'), chatIndexPreview: $('chatIndexPreview'), chatLibraryBtn: $('chatLibraryBtn'),
  chatLibraryModal: $('chatLibraryModal'), chatLibrarySearch: $('chatLibrarySearch'), chatLibraryResults: $('chatLibraryResults'), chatLibraryCount: $('chatLibraryCount'), chatLibraryClose: $('chatLibraryClose'),
  quickPrompts: $('quickPrompts'), decisionHelpBtn: $('decisionHelpBtn'), themeToggleBtn: $('themeToggleBtn'),
  adminModal: $('adminModal'), adminCloseBtn: $('adminCloseBtn'), adminError: $('adminError'),
  usersBody: $('usersBody'), usersEmpty: $('usersEmpty'), userSearch: $('userSearch'),
  openAddUserBtn: $('openAddUserBtn'), addUserModal: $('addUserModal'), addUserCancel: $('addUserCancel'),
  editUserModal: $('editUserModal'), editUserTitle: $('editUserTitle'), editUserForm: $('editUserForm'),
  editRole: $('editRole'), editPolicyMode: $('editPolicyMode'), editModel: $('editModel'),
  editMaxSandboxes: $('editMaxSandboxes'), newMaxSandboxes: $('newMaxSandboxes'),
  editAllowedList: $('editAllowedList'), editAllowedSearch: $('editAllowedSearch'), editAllowedCount: $('editAllowedCount'), editOwnKey: $('editOwnKey'), editPassword: $('editPassword'),
  editUserCancel: $('editUserCancel'), editUserError: $('editUserError'),
  aiServerError: $('aiServerError'), openAddAiBtn: $('openAddAiBtn'),
  aiProvidersList: $('aiProvidersList'), aiProvidersEmpty: $('aiProvidersEmpty'),
  aiServerModal: $('aiServerModal'), aiServerForm: $('aiServerForm'), aiServerTitle: $('aiServerTitle'),
  aiName: $('aiName'), aiProvider: $('aiProvider'), aiApiMode: $('aiApiMode'), aiBaseUrl: $('aiBaseUrl'), aiApiKey: $('aiApiKey'),
  aiModels: $('aiModels'), aiDefaultModel: $('aiDefaultModel'), aiActive: $('aiActive'),
  aiDetectModelsBtn: $('aiDetectModelsBtn'), aiDetectStatus: $('aiDetectStatus'),
  aiServerCancel: $('aiServerCancel'), aiServerFormError: $('aiServerFormError'),
  openAddModelBtn: $('openAddModelBtn'),
  modelStorageModal: $('modelStorageModal'), modelStorageForm: $('modelStorageForm'),
  modelStorageTitle: $('modelStorageTitle'), modelStorageCancel: $('modelStorageCancel'),
  modelStorageFormError: $('modelStorageFormError'), storageModel: $('storageModel'),
  storageName: $('storageName'), storageServer: $('storageServer'), storageEnabled: $('storageEnabled'),
  limitEnabled: $('limitEnabled'), limitPerUser: $('limitPerUser'), limitGlobal: $('limitGlobal'),
  auditLog: $('auditLog'),
  autoStopEnabled: $('autoStopEnabled'), idleMinutes: $('idleMinutes'),
  sandboxToolsEnabled: $('sandboxToolsEnabled'), sandboxNetworkEnabled: $('sandboxNetworkEnabled'),
  sandboxRuntimeEnabled: $('sandboxRuntimeEnabled'), sandboxRuntimeStatus: $('sandboxRuntimeStatus'),
  egressEnabled: $('egressEnabled'), egressAllowlist: $('egressAllowlist'),
  sandboxImage: $('sandboxImage'),
  adminSkillsError: $('adminSkillsError'), adminSkillsList: $('adminSkillsList'), adminSkillsEmpty: $('adminSkillsEmpty'),
  adminSkillsCount: $('adminSkillsCount'), adminSkillForm: $('adminSkillForm'), skillName: $('skillName'),
  skillDescription: $('skillDescription'), skillInstructions: $('skillInstructions'), skillEnabled: $('skillEnabled'),
  skillAgentChecks: $('skillAgentChecks'), skillSubmitBtn: $('skillSubmitBtn'), skillCancelEditBtn: $('skillCancelEditBtn'),
  skillPresets: $('skillPresets'), skillSearch: $('skillSearch'), openAddSkillBtn: $('openAddSkillBtn'),
  skillModal: $('skillModal'), skillModalTitle: $('skillModalTitle'), skillModalClose: $('skillModalClose'), skillFormError: $('skillFormError'),
  newUsername: $('newUsername'), newPassword: $('newPassword'), newRole: $('newRole'),
  addUserForm: $('addUserForm'),
  addUserError: $('addUserError'),
  newPolicyMode: $('newPolicyMode'), newModel: $('newModel'), newAllowedList: $('newAllowedList'), newAllowedSearch: $('newAllowedSearch'), newAllowedCount: $('newAllowedCount'), newOwnKey: $('newOwnKey'),
  globalModelForm: $('globalModelForm'), globalProvider: $('globalProvider'),
  globalBaseUrl: $('globalBaseUrl'), globalModelName: $('globalModelName'),
  modelModal: $('modelModal'), modelOptions: $('modelOptions'), modelSearch: $('modelSearch'), modelModalClose: $('modelModalClose'),
  modelClearBtn: $('modelClearBtn'), modelSettingsBtn: $('modelSettingsBtn'),
  personalModelModal: $('personalModelModal'), personalModelForm: $('personalModelForm'), personalModelClose: $('personalModelClose'),
  personalModelPermission: $('personalModelPermission'), personalProvider: $('personalProvider'), personalApiMode: $('personalApiMode'),
  personalBaseUrl: $('personalBaseUrl'), personalApiKey: $('personalApiKey'), personalKeyHint: $('personalKeyHint'), personalClearKey: $('personalClearKey'),
  personalModel: $('personalModel'), personalModelChoices: $('personalModelChoices'), personalModelStatus: $('personalModelStatus'),
  personalModelError: $('personalModelError'), personalLoadModels: $('personalLoadModels'), personalTestModel: $('personalTestModel'),
  passwordModal: $('passwordModal'), passwordForm: $('passwordForm'), currentPassword: $('currentPassword'),
  newPasswordSelf: $('newPasswordSelf'), passwordError: $('passwordError'), passwordCancel: $('passwordCancel'),
  artifactModal: $('artifactModal'), artifactModalTitle: $('artifactModalTitle'),
  artifactModalDownload: $('artifactModalDownload'), artifactModalClose: $('artifactModalClose'),
  artifactPreviewBody: $('artifactPreviewBody'),
  commandPalette: $('commandPalette'), paletteInput: $('paletteInput'), paletteResults: $('paletteResults'),
  toast: $('toast'),
};

function updateProviderPlaceholder(select, input, defaultPlaceholder) {
  const api = apiTypes[select.value];
  input.placeholder = api?.baseUrl || api?.example || defaultPlaceholder;
}

for (const [select, input, defaultPlaceholder] of [
  [els.aiApiMode, els.aiBaseUrl, 'https://provider.example/v1'],
  [els.personalApiMode, els.personalBaseUrl, 'https://provider.example/v1'],
]) {
  select.add(new Option('Automatic (OpenAI-compatible)', ''));
  for (const [value, api] of Object.entries(apiTypes)) select.add(new Option(api.label, value));
  select.addEventListener('change', () => updateProviderPlaceholder(select, input, defaultPlaceholder));
}

function providerBaseUrl(input, select) {
  return input.value.trim() || apiTypes[select.value]?.baseUrl || '';
}

function loadLlmConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem('reva_llm_config') || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

/** Drop the client-side model override so the server's active model shows. */
function clearLocalModelOverride() {
  state.llmConfig = {};
  localStorage.removeItem('reva_llm_config');
  state.chosenModel = '';
  localStorage.removeItem('reva_chosen_model');
}

function escapeHtml(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => els.toast.classList.add('hidden'), 3200);
}

function llmPayload() {
  if (state.llmConfig.workspaceModel) return { model: state.llmConfig.workspaceModel };
  return {
    provider: state.llmConfig.provider || state.modelConfig?.provider || '',
    apiMode: state.llmConfig.apiMode || state.modelConfig?.apiMode || '',
    baseUrl: state.llmConfig.baseUrl || '',
    apiKey: state.llmConfig.apiKey || '',
    model: state.llmConfig.model || '',
  };
}

function personalProviderStorageKey() {
  return `reva_use_personal_provider_${state.user?.id || 'anonymous'}`;
}

function getCookie(name) {
  for (const part of String(document.cookie || '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return '';
}

let csrfRefresh;
async function refreshCsrfToken() {
  if (!csrfRefresh) {
    csrfRefresh = (async () => {
      const response = await fetch('/api/auth/csrf', { credentials: 'same-origin', cache: 'no-store' });
      const data = await response.json();
      if (!response.ok || !data.token) throw new Error('Could not refresh the security token. Reload the page and try again.');
      return data.token;
    })().finally(() => { csrfRefresh = null; });
  }
  return csrfRefresh;
}

async function api(url, options = {}, csrfRetried = false) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = {
    ...(options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers || {}),
  };
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) {
    headers['x-csrf-token'] = getCookie('reva_csrf');
  }
  const resp = await fetch(url, { ...options, headers });
  let data = {};
  try { data = await resp.json(); } catch { data = {}; }
  if (resp.status === 403 && !csrfRetried && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)
      && (data.code === 'CSRF_INVALID' || data.error === 'CSRF token missing or invalid')) {
    await refreshCsrfToken();
    return api(url, options, true);
  }
  if (resp.status === 401 && !url.includes('/auth/login') && !options.silentAuth) {
    showLogin();
    throw new Error(data.error || 'Session expired');
  }
  if (!resp.ok) throw new Error(data.error || `Request failed (${resp.status})`);
  return data;
}

// ---------- auth ----------

async function checkAppUpdate() {
  try {
    const data = await api('/api/update/status');
    state.updateInfo = data.update || {};
  } catch {
    state.updateInfo = null;
  }
  renderNotifications();
}

async function init() {
  try {
    const me = await api('/api/auth/me', { silentAuth: true });
    state.user = me.user;
    state.modelInfo = me.model;
    await showApp();
    await loadModelConfig();
    await loadPersonalLlm();
    await loadModelConfig();
    const savedSession = localStorage.getItem(`reva_active_session_${state.user.id}`);
    if (savedSession && state.sessions.some(s => s.id === savedSession)) await selectSession(savedSession);
    await checkAppUpdate();
  } catch {
    showLogin();
    checkAppUpdate();
  }
}

async function refreshCaptcha(attempt = 0) {
  if (!els.captchaImage) return;
  if (attempt === 0) {
    els.captchaImage.innerHTML = '<span class="text-xs text-zinc-500">Loading code…</span>';
  }
  try {
    const data = await api('/api/auth/captcha', { cache: 'no-store' });
    if (data.disabled) {
      els.captchaWrap.classList.add('hidden');
      state.captchaId = '';
      return;
    }
    state.captchaId = data.id;
    els.captchaImage.innerHTML = data.svg;
    els.loginCaptcha.value = '';
    els.captchaWrap.classList.remove('hidden');
  } catch {
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return refreshCaptcha(attempt + 1);
    }
    els.captchaImage.innerHTML = '<span class="text-xs text-red-400">Failed to load code — click ↻</span>';
  }
}

function showLogin() {
  saveChatDraft();
  inspector.reset();
  els.chatInput.value = '';
  state.jobWatcher?.abort();
  state.viewToken++;
  resetChatAction();
  document.body.appendChild(els.themeToggleBtn);
  els.loginView.classList.remove('hidden');
  const loginPanel = els.loginView.querySelector('.login-panel');
  if (loginPanel) {
    loginPanel.classList.remove('is-entering');
    void loginPanel.offsetWidth;
    loginPanel.classList.add('is-entering');
  }
  els.appHeader.classList.add('hidden');
  els.appBody.classList.add('hidden');
  els.uploadView.classList.add('hidden');
  els.workbenchView.classList.add('hidden');
  closeNotifications();
  els.loginError.classList.add('hidden');
  els.loginPassword.value = '';
  els.loginCaptcha.value = '';
  state.session = null;
  state.user = null;
  state.personalLlm = null;
  state.usePersonalProvider = false;
  refreshCaptcha();
}

async function showApp() {
  els.userMenu.appendChild(els.themeToggleBtn);
  els.loginView.classList.add('hidden');
  els.appHeader.classList.remove('hidden');
  els.appBody.classList.remove('hidden');
  els.uploadView.classList.remove('hidden');
  els.workbenchView.classList.add('hidden');
  els.resetBtn.classList.add('hidden');
  els.stopBtn.classList.add('hidden');

  const isAdmin = state.user.role === 'admin';
  els.userChip.textContent = `${state.user.username} · ${state.user.role}`;
  els.userAvatar.textContent = state.user.username.slice(0, 1);
  els.menuAdminBtn.classList.toggle('hidden', !isAdmin);
  els.menuPersonalModelBtn.classList.toggle('hidden', isAdmin);
  els.menuUpdateBtn.classList.toggle('hidden', !isAdmin);
  els.menuUpgradeBtn.classList.add('hidden');
  els.userMenu.classList.add('hidden');
  await loadSessions();
}

async function loadModelConfig() {
  // One-time reset of old client-side LLM overrides: they used to pin the
  // browser to a stale model and hid the server's active AI server.
  if (state.user?.role === 'admin' && localStorage.getItem('reva_llm_config_version') !== '1') {
    clearLocalModelOverride();
    localStorage.setItem('reva_llm_config_version', '1');
  }
  try {
    state.modelConfig = await api('/api/llm/config');
  } catch {
    state.modelConfig = null;
  }
  // The header must reflect the model actually used for questions: an admin's
  // saved Settings override or a user's picked model takes precedence over the
  // server default.
  const chosen = state.usePersonalProvider && state.personalLlm?.configured
    ? state.personalLlm.model
    : state.user?.role === 'admin'
      ? state.llmConfig.workspaceModel || state.llmConfig.model
      : state.chosenModel;
  const name = chosen || state.modelConfig?.model || state.modelInfo?.model || 'no model';
  els.modelPill.textContent = name;
  els.chatModelLabel.textContent = name;
  els.chatModelBtn.setAttribute('aria-label', `Change model, current model: ${name}`);
  els.chatModelBtn.title = `Change model · ${name}`;
  if (state.usePersonalProvider && state.personalLlm?.configured) {
    els.modelPill.title = `Personal provider: ${state.personalLlm.provider || 'custom'}`;
  } else if (state.modelConfig?.locked) {
    els.modelPill.title = 'Model set by administrator';
  } else {
    els.modelPill.title = state.user?.role === 'admin' ? 'Choose a model / manage AI models' : 'Choose an allowed model';
  }
}

async function loadPersonalLlm() {
  if (!state.user || state.user.role === 'admin') return;
  try {
    const data = await api('/api/account/llm');
    state.personalLlm = { ...(data.profile || {}), allowed: Boolean(data.allowed) };
    state.usePersonalProvider = Boolean(
      data.allowed && data.profile?.configured && localStorage.getItem(personalProviderStorageKey()) === '1'
    );
    if (!state.usePersonalProvider) localStorage.removeItem(personalProviderStorageKey());
  } catch {
    state.personalLlm = null;
    state.usePersonalProvider = false;
  }
}

// ---------- saved sessions sidebar ----------

async function loadSessions() {
  const retryBtn = $('sessionRetryBtn');
  const retryHadFocus = document.activeElement === retryBtn;
  retryBtn.disabled = true;
  try {
    const data = await api('/api/sessions');
    state.sessions = data.sessions || [];
    state.sessionUsage = { limit: data.limit, used: data.used, sandboxQuota: data.sandboxQuota };
    renderSessions();
    if (document.activeElement === retryBtn) els.sessionSearch.focus();
    $('sessionLoadError').classList.add('hidden');
  } catch {
    $('sessionLoadError').querySelector('[role="status"]').textContent = state.sessions.length
      ? 'Could not refresh saved analyses. Showing the last loaded list.'
      : 'Could not load saved analyses. Please try again.';
    $('sessionLoadError').classList.remove('hidden');
  } finally {
    retryBtn.disabled = false;
    if (retryHadFocus && document.activeElement === document.body) {
      ($('sessionLoadError').classList.contains('hidden') ? els.sessionSearch : retryBtn).focus();
    }
  }
}

$('sessionRetryBtn').addEventListener('click', () => void loadSessions());

function timeLabel(value) {
  const diff = Date.now() - new Date(value).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function hideSessionTooltip() {
  $('sessionTooltip').classList.add('hidden');
  sessionTooltipAnchor?.removeAttribute('aria-describedby');
  sessionTooltipAnchor = null;
}

function showSessionTooltip(button) {
  if (!els.sessionSidebar.classList.contains('is-collapsed')) return;
  const id = button.closest('.session-row')?.dataset.id;
  const session = state.sessions.find(s => s.id === id);
  if (!session) return;
  hideSessionTooltip();
  const tooltip = $('sessionTooltip');
  tooltip.textContent = session.filename;
  tooltip.classList.remove('hidden');
  sessionTooltipAnchor = button;
  button.setAttribute('aria-describedby', 'sessionTooltip');
  const rect = button.getBoundingClientRect();
  tooltip.style.left = `${Math.max(8, Math.min(els.sessionSidebar.getBoundingClientRect().right + 8, innerWidth - tooltip.offsetWidth - 8))}px`;
  tooltip.style.top = `${Math.max(8, Math.min(rect.top + (rect.height - tooltip.offsetHeight) / 2, innerHeight - tooltip.offsetHeight - 8))}px`;
}

function renderSessions() {
  hideSessionTooltip();
  const focusedButton = els.sessionList.contains(document.activeElement) ? document.activeElement.closest('button') : null;
  const focusedSessionId = focusedButton?.closest('.session-row')?.dataset.id;
  const focusedAction = focusedButton?.classList[0];
  const activeId = state.session?.id;
  const minimized = els.sessionSidebar.classList.contains('is-collapsed');
  const query = (els.sessionSearch?.value || '').trim().toLowerCase();
  const items = (state.sessions || []).filter((s) =>
    minimized ? s.status?.running === true || state.openingSessions.has(s.id) :
    [s.filename, s.ownerId || '', s.status?.running === false ? 'stopped' : 'running', s.fileCount > 1 ? `${s.fileCount} files` : '']
      .join(' ').toLowerCase().includes(query)
  );
  els.sessionList.innerHTML = items.map((s) => `
    <div class="session-row group flex items-center gap-1 rounded-md border ${s.id === activeId ? 'border-zinc-600 bg-zinc-800/70' : 'border-transparent hover:bg-zinc-900'} cursor-pointer" data-id="${escapeHtml(s.id)}">
      <button type="button" class="session-open min-w-0 flex-1 flex items-center gap-1 py-1.5 text-left cursor-pointer" aria-label="Open ${escapeHtml(s.filename)} (${s.status?.running === false ? 'stopped' : 'running'})" ${s.id === activeId ? 'aria-current="true"' : ''} ${state.openingSessions.has(s.id) ? 'aria-disabled="true" aria-busy="true"' : ''}>
        <span aria-hidden="true" class="session-indicator ${state.openingSessions.has(s.id) ? 'spinner session-launch-spinner' : `w-1.5 h-1.5 rounded-full shrink-0 ${s.status?.running === false ? 'bg-zinc-600' : 'bg-emerald-500'}`}"></span>
        <span class="session-rail-label" aria-hidden="true">${escapeHtml((s.filename || '?').trim().slice(0, 2).toUpperCase())}</span>
        <span class="session-summary min-w-0 flex-1">
          <span class="block text-xs text-zinc-200 truncate">${escapeHtml(s.filename)}</span>
          <span class="session-open-status block text-[10px] text-zinc-500 truncate" role="status">${state.openingSessions.get(s.id) || `${s.fileCount > 1 ? `${s.fileCount} files · ` : ''}${timeLabel(s.updatedAt || s.createdAt)}${state.user?.role === 'admin' ? ` · ${escapeHtml(s.ownerId?.slice(0, 6) || '')}` : ''}`}</span>
        </span>
      </button>
      <button type="button" class="session-export text-zinc-500 hover:text-zinc-200 text-[10px] px-1 cursor-pointer" data-id="${escapeHtml(s.id)}" title="Export chat" aria-label="Export chat for ${escapeHtml(s.filename)}">↓</button>
      <button type="button" class="session-rename text-zinc-500 hover:text-zinc-200 text-[10px] px-1 cursor-pointer" data-id="${escapeHtml(s.id)}" title="Rename" aria-label="Rename ${escapeHtml(s.filename)}">✎</button>
      <button type="button" class="session-delete opacity-0 group-hover:opacity-100 text-zinc-500 hover:text-red-400 text-xs px-1.5 cursor-pointer" data-id="${escapeHtml(s.id)}" title="Delete session" aria-label="Delete ${escapeHtml(s.filename)}">×</button>
    </div>
  `).join('') || (minimized ? '<div class="session-rail-empty" role="status" aria-label="No running sandboxes" title="No running sandboxes"><span aria-hidden="true">—</span></div>' : `<div class="text-[11px] text-zinc-600 px-2 py-3">${query ? 'No analyses match your search.' : 'No saved analyses yet.'}</div>`);

  els.sessionList.querySelectorAll('.session-open').forEach((button) => {
    button.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') showSessionTooltip(button); });
    button.addEventListener('pointerleave', () => { if (document.activeElement !== button) hideSessionTooltip(); });
    button.addEventListener('focus', () => showSessionTooltip(button));
    button.addEventListener('blur', hideSessionTooltip);
  });

  els.sessionList.querySelectorAll('.session-row').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('.session-delete') || e.target.closest('.session-rename') || e.target.closest('.session-export')) return;
      selectSession(row.dataset.id);
    });
  });
  els.sessionList.querySelectorAll('.session-delete').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await deleteSessionById(btn.dataset.id);
    });
  });

  els.sessionList.querySelectorAll('.session-rename').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const s = state.sessions.find((x) => x.id === btn.dataset.id);
      const name = prompt('Rename session', s?.filename || '');
      if (!name || !name.trim()) return;
      try {
        await api(`/api/sessions/${s.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ filename: name.trim() }),
        });
        if (state.session?.id === s.id) {
          state.session.filename = name.trim();
          renderSessionHeader();
        }
        await loadSessions();
      } catch (err) {
        showToast(err.message);
      }
    });
  });
  els.sessionList.querySelectorAll('.session-export').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.id;
      btn.disabled = true;
      let url;
      try {
        const session = id === state.session?.id ? state.session : await api(`/api/sessions/${id}`);
        const markdown = [`# ${session.filename}`, '', `Session: ${id}`, ...(session.chatHistory || []).map((m) =>
          `## ${m.role === 'user' ? 'You' : 'REVA'}\n\n${m.content}`
        )].join('\n\n');
        url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `${session.filename}.md`;
        document.body.append(a);
        try { a.click(); } finally { a.remove(); }
      } catch (err) {
        showToast(`Could not export chat: ${err.message}`);
      } finally {
        if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
        btn.disabled = false;
      }
    });
  });

  const usage = state.sessionUsage;
  const baseText = usage?.limit?.enabled
    ? `${usage.used.mine}/${usage.limit.maxPerUser} yours · ${usage.used.total}/${usage.limit.maxGlobal} total`
    : `${usage?.used?.total || 0} saved analyses`;
  const quota = usage?.sandboxQuota;
  const usageText = quota ? `${baseText}\n${quota.online}/${quota.max || '∞'} online sandboxes` : baseText;
  els.sessionUsage.textContent = usage?.limit?.autoStop
    ? `${usageText}\nauto-stop ${usage.limit.idleMinutes}m idle`
    : usageText;
  if (focusedSessionId && focusedAction) {
    const row = [...els.sessionList.querySelectorAll('.session-row')].find(row => row.dataset.id === focusedSessionId);
    row?.querySelector(`.${focusedAction}`)?.focus({ preventScroll: true });
  }
}

async function selectSession(id) {
  if (state.openingSessions.has(id)) return;
  saveChatDraft();
  closeSkillsMenu();
  state.jobWatcher?.abort();
  state.viewToken++;
  resetChatAction();
  const token = state.viewToken;
  state.openingSessions.set(id, state.sessions.find(s => s.id === id)?.status?.running === false ? 'Starting sandbox…' : 'Opening analysis…');
  renderSessions();
  try {
    let data = await api(`/api/sessions/${id}`);
    if (state.viewToken !== token) return;
    if (data.status?.running === false) {
      state.openingSessions.set(id, 'Starting sandbox…');
      renderSessions();
      await api(`/api/sessions/${id}/resume`, { method: 'POST' });
      if (state.viewToken !== token) return;
      data = await api(`/api/sessions/${id}`);
    }
    if (state.viewToken !== token) return;
    state.session = data;
    if (matchMedia('(max-width: 767px)').matches) setSidebarCollapsed(true);
    enterWorkbench(true);
    await loadSessions();
  } catch (err) {
    if (state.viewToken === token) showToast(err.message);
  } finally {
    state.openingSessions.delete(id);
    renderSessions();
  }
}

async function deleteSessionById(id) {
  if (!confirm('Delete this saved analysis and its sandbox?')) return;
  try {
    await api(`/api/sessions/${id}`, { method: 'DELETE' });
    if (state.session?.id === id) exitWorkbench();
    chatDrafts.set(state.user?.id, id, '');
    showToast('Session deleted');
    await loadSessions();
  } catch (err) {
    showToast(err.message);
  }
}

// ---------- upload / chat ----------

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function selectionItems(selection) {
  if (!selection) return collectFileList([]);
  if (selection.items && Array.isArray(selection.items)) return selection;
  return collectFileList(selection);
}

function isArchiveName(name) {
  return /\.(zip|rar)$/i.test(String(name || ''));
}

function setUploadProgress(percent, label, fill, progress) {
  const value = Math.max(0, Math.min(100, Number(percent) || 0));
  if (label) label.textContent = `${value}%`;
  if (fill) fill.style.width = `${value}%`;
  if (progress) progress.setAttribute('aria-valuenow', String(value));
}

/** POST a FormData with real upload progress. CSRF is sent as a header; the
 *  browser adds the multipart boundary for us. */
function uploadWithProgress(url, form, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.setRequestHeader('x-csrf-token', getCookie('reva_csrf'));
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || !event.total) return;
      onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      let data;
      try { data = JSON.parse(xhr.responseText); }
      catch { reject(new Error('Unexpected response from the server.')); return; }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data?.error || `Upload failed (${xhr.status}).`));
    };
    xhr.onerror = () => reject(new Error('Upload failed. Check your connection and try again.'));
    xhr.onabort = () => reject(new Error('Upload cancelled.'));
    xhr.send(form);
  });
}

function uploadSelectionError(items) {
  const hasArchive = items.some((item) => isArchiveName(item.file.name));
  return hasArchive && items.length !== 1
    ? 'Upload multiple regular files, or upload one ZIP/RAR archive by itself.'
    : '';
}

function sessionFiles(session = state.session) {
  if (!session) return [];
  if (Array.isArray(session.files) && session.files.length) return session.files;
  if (session.filename) {
    return [{
      name: session.filename,
      relPath: session.filename,
      path: session.container?.targetPath || `/workspace/input/${session.filename}`,
      size: session.size || 0,
    }];
  }
  return [];
}

function renderSessionHeader({ renderingChat = false } = {}) {
  if (!state.session) return;
  inspector.setSession(state.session, sessionFiles(), state.user.id, renderingChat);
  renderFilePanel();
  goalsMenu.render();
}

const goalsMenu = createGoalsMenu({ api, getSession: () => state.session, isBusy: () => state.asking || Boolean(state.session?.busy), onRun: question => askQuestion(question), onError: showToast });
function currentModelConfig() {
  if (state.user.role === 'admin') return llmPayload();
  if (state.usePersonalProvider) return { usePersonalProvider: true };
  if (state.chosenModel) return { model: state.chosenModel };
}
const inspector = createInspector({ api, copyText, hexdump, notify: showToast, currentModelConfig,
  addGoal: text => goalsMenu.addSelection(text),
  findings: () => state.session?.findings || [],
  applyFindings: findings => { if (state.session) state.session.findings = findings; renderFindings(); } });

function renderFilePanel() {
  const s = state.session;
  if (!els.filePanelList) return;
  const files = sessionFiles(s);
  const primary = s?.container?.targetPath || s?.analysis?.targetPath;

  els.filePanelCount.textContent = files.length ? `(${files.length})` : '';
  els.filePanelList.innerHTML = '';

  if (!files.length) {
    els.filePanelList.innerHTML = '<div class="text-[11px] text-zinc-500 px-2 py-2">No files in this session.</div>';
    return;
  }

  files.forEach((file) => {
    const isPrimary = file.path === primary || (files.length === 1 && file.relPath === s.filename);
    const row = document.createElement('div');
    row.className = 'group flex items-center gap-1.5 px-2 py-1.5 rounded-md hover:bg-zinc-800/70';
    const label = document.createElement('div');
    label.className = 'min-w-0 flex-1';
    label.innerHTML = `
      <div class="text-[11px] font-mono text-zinc-200 truncate" title="${escapeHtml(file.relPath || file.name)}">${escapeHtml(file.relPath || file.name)}</div>
      <div class="text-[10px] text-zinc-500">${formatBytes(file.size)}${isPrimary ? ' · <span class="text-emerald-400">primary</span>' : ''}</div>`;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'shrink-0 text-[11px] text-zinc-500 hover:text-red-400 focus:text-red-400 transition cursor-pointer px-1';
    del.title = 'Remove this file from the session';
    del.dataset.relPath = file.relPath || file.name;
    del.textContent = '✕';
    row.append(label, del);
    els.filePanelList.appendChild(row);
  });

  const artifacts = Array.isArray(s.artifacts) ? s.artifacts : [];
  if (artifacts.length) {
    const divider = document.createElement('div');
    divider.className = 'text-[10px] uppercase tracking-wide text-zinc-500 px-2 pt-2 pb-1 border-t border-zinc-800 mt-1';
    divider.textContent = 'Shared files';
    els.filePanelList.appendChild(divider);

    artifacts.forEach((artifact) => {
      const row = document.createElement('div');
      row.className = 'group flex items-center gap-1 px-2 py-1.5 rounded-md hover:bg-zinc-800/70';

      const preview = document.createElement('button');
      preview.type = 'button';
      preview.className = 'icon-btn shrink-0';
      preview.textContent = '◉';
      preview.title = 'Preview';
      preview.addEventListener('click', () => previewArtifact(artifact));

      const link = document.createElement('a');
      link.className = 'min-w-0 flex-1';
      link.href = `/api/sessions/${encodeURIComponent(s.id)}/artifacts/${encodeURIComponent(artifact.id)}`;
      link.download = artifact.name || 'artifact';
      link.innerHTML = `
        <div class="text-[11px] font-mono text-emerald-400 truncate" title="${escapeHtml(artifact.description || artifact.name || '')}">${escapeHtml(artifact.name || 'artifact')}</div>
        <div class="text-[10px] text-zinc-500">${formatBytes(artifact.size || 0)} · download</div>`;

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon-btn danger shrink-0';
      del.textContent = '✕';
      del.title = 'Remove the download link';
      del.addEventListener('click', () => removeArtifact(artifact));

      row.append(preview, link, del);
      els.filePanelList.appendChild(row);
    });

    const zipRow = document.createElement('a');
    zipRow.href = `/api/sessions/${encodeURIComponent(s.id)}/artifacts.zip`;
    zipRow.download = `reva-${String(s.id).slice(0, 8)}-artifacts.zip`;
    zipRow.className = 'block px-2 py-1.5 text-[11px] text-zinc-400 hover:text-zinc-100 cursor-pointer';
    zipRow.textContent = '↓ Download all (.zip)';
    els.filePanelList.appendChild(zipRow);
  }

  const exportRow = document.createElement('a');
  exportRow.href = `/api/sessions/${encodeURIComponent(s.id)}/export.md`;
  exportRow.download = '';
  exportRow.className = 'block px-2 py-1.5 text-[11px] text-zinc-500 hover:text-zinc-200 cursor-pointer border-t border-zinc-800 mt-1';
  exportRow.textContent = 'Export conversation (.md)';
  els.filePanelList.appendChild(exportRow);
}

function setSidebarCollapsed(collapsed, render = true) {
  const sidebar = $('sessionSidebar');
  if (!sidebar || !els.sidebarCollapseBtn) return;
  sidebar.classList.toggle('is-collapsed', collapsed);
  sidebar.classList.toggle('sidebar-open', !collapsed);
  state.sidebarOpen = !collapsed;
  els.sidebarCollapseBtn.textContent = collapsed ? '›' : '‹';
  for (const button of [els.sidebarCollapseBtn, els.sidebarToggleBtn]) {
    button.title = collapsed ? 'Expand sessions' : 'Minimize sessions';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-expanded', String(!collapsed));
  }
  localStorage.setItem('reva_sidebar_collapsed', collapsed ? '1' : '0');
  if (render) renderSessions();
}

const FILE_PANEL_COLLAPSED_PX = 46;

function setFilesCollapsed(collapsed, animate = true) {
  const panel = els.filePanel;
  if (!panel || !els.filePanelToggleBtn) return;

  clearTimeout(panel._collapseTimer);
  animate = animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (animate) {
    const start = panel.getBoundingClientRect().height;
    panel.classList.toggle('is-collapsed', collapsed);
    panel.style.height = '';
    const target = collapsed
      ? FILE_PANEL_COLLAPSED_PX
      : panel.getBoundingClientRect().height;
    panel.style.height = `${start}px`;
    void panel.offsetHeight;
    panel.style.height = `${Math.max(target, FILE_PANEL_COLLAPSED_PX)}px`;
    panel._collapseTimer = setTimeout(() => {
      if (!panel.classList.contains('is-collapsed')) panel.style.height = '';
    }, 340);
  } else {
    panel.classList.toggle('is-collapsed', collapsed);
    panel.style.height = collapsed ? `${FILE_PANEL_COLLAPSED_PX}px` : '';
  }

  els.filePanelToggleBtn.textContent = collapsed ? '▸' : '▾';
  els.filePanelToggleBtn.title = collapsed ? 'Expand files' : 'Collapse files';
  els.filePanelToggleBtn.setAttribute('aria-expanded', String(!collapsed));
  localStorage.setItem('reva_files_collapsed', collapsed ? '1' : '0');
}

function hexdump(buffer, offset = 0) {
  const bytes = new Uint8Array(buffer);
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const chunk = bytes.slice(i, i + 16);
    const hex = [...chunk].map((b) => b.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ');
    const ascii = [...chunk].map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
    lines.push(`${(offset + i).toString(16).padStart(8, '0')}  ${hex}  |${ascii}|`);
  }
  return lines.join('\n');
}

async function previewArtifact(artifact) {
  if (!state.session) return;
  try {
    const base = `/api/sessions/${encodeURIComponent(state.session.id)}/artifacts/${encodeURIComponent(artifact.id)}`;
    const res = await fetch(`${base}?inline=1`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buffer = await res.arrayBuffer();
    const name = artifact.name || 'artifact';
    const type = res.headers.get('content-type') || '';

    els.artifactModalTitle.textContent = `${name} · ${formatBytes(buffer.byteLength)}`;
    els.artifactModalDownload.href = base;
    els.artifactModalDownload.download = name;

    const body = els.artifactPreviewBody;
    body.innerHTML = '';
    if (type.startsWith('image/')) {
      const url = URL.createObjectURL(new Blob([buffer], { type }));
      const img = document.createElement('img');
      img.src = url;
      img.alt = name;
      img.onload = () => URL.revokeObjectURL(url);
      body.appendChild(img);
    } else if (/text|json|javascript|markdown|xml/.test(type)
      || /\.(py|js|json|md|txt|log|patch|diff|c|cpp|h|asm|sh|html|csv)$/i.test(name)) {
      const pre = document.createElement('pre');
      pre.className = 'code-block';
      const code = document.createElement('code');
      code.className = languageClass(name.split('.').pop());
      code.textContent = new TextDecoder().decode(buffer.slice(0, 300000));
      pre.appendChild(code);
      body.appendChild(pre);
      highlightWithin(body);
    } else {
      const pre = document.createElement('pre');
      pre.className = 'hexdump';
      pre.textContent = hexdump(buffer.slice(0, 2048));
      body.appendChild(pre);
    }
    els.artifactModal.showModal();
  } catch (err) {
    showToast(err.message);
  }
}

async function removeArtifact(artifact) {
  if (!state.session) return;
  if (!window.confirm(`Remove the download link for "${artifact.name}"? The file stays in the sandbox.`)) return;
  try {
    await api(`/api/sessions/${encodeURIComponent(state.session.id)}/artifacts/${encodeURIComponent(artifact.id)}`, {
      method: 'DELETE',
    });
    state.session.artifacts = (state.session.artifacts || []).filter((a) => a.id !== artifact.id);
    renderFilePanel();
    showToast('Download link removed.');
  } catch (err) {
    showToast(err.message);
  }
}

async function removeSessionFile(relPath) {
  if (!state.session || !relPath) return;
  if (state.session.busy) {
    showToast('Wait until the current answer finishes before removing files.');
    return;
  }
  if (!window.confirm(`Remove "${relPath}" from this session?\n\nThe file is deleted from the sandbox volume.`)) return;
  try {
    const data = await api(`/api/sessions/${state.session.id}/files`, {
      method: 'DELETE',
      body: JSON.stringify({ relPath }),
    });
    state.session = data;
    renderSessionHeader();
    await loadSessions();
    showToast(`Removed ${relPath}`);
  } catch (err) {
    showToast(err.message);
  }
}

async function uploadFiles(input) {
  const { items, truncated, folder } = selectionItems(input);
  if (!items.length) return;

  if (truncated || items.length > MAX_UPLOAD_FILES) {
    els.uploadError.textContent = folder
      ? `"${folder}" holds more than ${MAX_UPLOAD_FILES} files. Drop one of its subfolders, or archive it as a ZIP/RAR first.`
      : `Select at most ${MAX_UPLOAD_FILES} files per session.`;
    els.uploadError.classList.remove('hidden');
    return;
  }
  const selectionError = uploadSelectionError(items);
  if (selectionError) {
    els.uploadError.textContent = selectionError;
    els.uploadError.classList.remove('hidden');
    return;
  }

  els.uploadError.classList.add('hidden');
  els.uploadStatus.classList.remove('hidden');
  const archives = items.filter((item) => isArchiveName(item.file.name));
  const scope = folder ? `folder "${folder}"` : `${items.length} file${items.length === 1 ? '' : 's'}`;
  els.uploadStatusText.textContent = archives.length
    ? `Extracting password-free archive and creating the isolated sandbox...`
    : items.length === 1
      ? `Creating Docker sandbox & running REA MCP on "${items[0].file.name}"...`
      : `Uploading ${scope}, creating Docker sandbox & running REA MCP...`;

  const form = new FormData();
  items.forEach((item) => form.append('files', item.file, item.file.name));
  form.append('paths', JSON.stringify(items.map((item) => item.path)));
  setUploadProgress(0, els.uploadPercent, els.uploadProgressFill, els.uploadProgress);

  try {
    const data = await uploadWithProgress('/api/sessions', form, (percent) => {
      setUploadProgress(percent, els.uploadPercent, els.uploadProgressFill, els.uploadProgress);
      if (percent >= 100) els.uploadStatusText.textContent = 'Upload complete — creating sandbox & running REA MCP…';
    });
    state.session = data;
    enterWorkbench();
    await loadSessions();
  } catch (err) {
    els.uploadError.textContent = err.message;
    els.uploadError.classList.remove('hidden');
  } finally {
    els.uploadStatus.classList.add('hidden');
  }
}

async function addFilesToSession(input) {
  const { items, truncated, folder } = selectionItems(input);
  if (!items.length || !state.session) return;

  if (truncated || items.length > MAX_UPLOAD_FILES) {
    showToast(folder
      ? `"${folder}" holds more than ${MAX_UPLOAD_FILES} files. Add one of its subfolders, or archive it as a ZIP/RAR first.`
      : `Select at most ${MAX_UPLOAD_FILES} files per upload.`);
    return;
  }
  const selectionError = uploadSelectionError(items);
  if (selectionError) {
    showToast(selectionError);
    return;
  }

  const form = new FormData();
  items.forEach((item) => form.append('files', item.file, item.file.name));
  form.append('paths', JSON.stringify(items.map((item) => item.path)));

  els.fileUploadText.textContent = items.length === 1 && isArchiveName(items[0].file.name)
    ? 'Extracting archive…'
    : `Uploading ${items.length} file${items.length === 1 ? '' : 's'}${folder ? ` from “${folder}”` : ''}…`;
  els.fileUploadStatus.classList.remove('hidden');
  setUploadProgress(0, els.fileUploadPercent, els.fileUploadFill, els.fileUploadProgress);
  try {
    const data = await uploadWithProgress(`/api/sessions/${state.session.id}/files`, form, (percent) => {
      setUploadProgress(percent, els.fileUploadPercent, els.fileUploadFill, els.fileUploadProgress);
      if (percent >= 100) els.fileUploadText.textContent = 'Upload complete — processing…';
    });
    state.session = data;
    renderSessionHeader();
    await loadSessions();
    showToast(`Added ${items.length} file${items.length === 1 ? '' : 's'}`);
  } catch (err) {
    showToast(err.message);
  } finally {
    els.fileUploadStatus.classList.add('hidden');
  }
}

function playWorkspaceOpenAnimation() {
  const view = els.workbenchView;
  if (!view) return;
  view.classList.remove('is-opening');
  void view.offsetWidth;
  view.classList.add('is-opening');
  clearTimeout(playWorkspaceOpenAnimation.timer);
  playWorkspaceOpenAnimation.timer = setTimeout(() => view.classList.remove('is-opening'), 720);
}

function enterWorkbench(restore = false) {
  const s = state.session;
  closeSkillsMenu();
  els.chatInput.value = chatDrafts.get(state.user?.id, s.id);
  localStorage.setItem(`reva_active_session_${state.user.id}`, s.id);
  els.uploadView.classList.add('hidden');
  els.workbenchView.classList.remove('hidden');
  playWorkspaceOpenAnimation();
  els.resetBtn.classList.remove('hidden');
  els.stopBtn.classList.remove('hidden');
  els.menuUpgradeBtn.classList.remove('hidden');
  $('menuStopSandboxBtn').classList.remove('hidden');
  $('menuDeleteSessionBtn').classList.remove('hidden');

  renderSessionHeader({ renderingChat: true });
  inspector.setAttachment(chatDrafts.getSelection(state.user.id, s.id));
  refreshSessionSkills();

  els.chatMessages.innerHTML = '';
  state.chatHistory = Array.isArray(s.chatHistory) ? [...s.chatHistory] : [];
  if (restore && state.chatHistory.length) {
    renderChatFromHistory();
  } else {
    const files = sessionFiles(s);
    const fileList = files.slice(0, 25).map((file) =>
      `- \`${file.relPath || file.name}\` · ${formatBytes(file.size)}`
    ).join('\n');
    const more = files.length > 25 ? `\n- …and ${files.length - 25} more` : '';
    appendMessage(
      'assistant',
      files.length > 1
        ? `Uploaded **${files.length} files** into isolated sandbox **${s.container.sandbox}** ` +
          `(network: none, capabilities dropped, no host bind mount).\n\n` +
          `REA MCP is running in **${s.container.mcp}** with the package mounted at \`/workspace/input\`. ` +
          `Primary target: \`${s.container.targetPath}\`.\n\n${fileList}${more}\n\n` +
          `Ask about any file. REA can open the others by path and correlate them.`
        : `Uploaded \`${s.filename}\` into isolated sandbox **${s.container.sandbox}** ` +
          `(network: none, capabilities dropped, no host bind mount).\n\n` +
          `REA MCP is running in **${s.container.mcp}** with the sandbox volume mounted at \`${s.container.targetPath}\`. ` +
          `Using model **${state.modelConfig?.model || state.modelInfo?.model || 'default'}**.\n\n` +
          `Ask any question about the binary.`
    );
  }
  renderSessions();
  renderFindings();
  renderNotifications();
  if (s.activeJobId) void observeJob(s.id, s.activeJobId, appendPending(''));
  else resetChatAction();
}

function exitWorkbench() {
  saveChatDraft();
  inspector.reset();
  closeSkillsMenu();
  state.jobWatcher?.abort();
  state.viewToken++;
  resetChatAction();
  if (state.user) localStorage.removeItem(`reva_active_session_${state.user.id}`);
  state.session = null;
  els.chatInput.value = '';
  $('menuStopSandboxBtn').classList.add('hidden');
  $('menuDeleteSessionBtn').classList.add('hidden');
  els.workbenchView.classList.add('hidden');
  els.uploadView.classList.remove('hidden');
  els.resetBtn.classList.add('hidden');
  els.stopBtn.classList.add('hidden');
  els.menuUpgradeBtn.classList.add('hidden');
  els.fileInput.value = '';
  els.folderInput.value = '';
  els.addFileInput.value = '';
  els.addFolderInput.value = '';
}

function selectedSkillsStorageKey() {
  return `reva_selected_skills_${state.user?.id || 'anonymous'}_${state.session?.id || 'none'}`;
}

function readSelectedSkills() {
  try {
    const raw = JSON.parse(localStorage.getItem(selectedSkillsStorageKey()) || '[]');
    return Array.isArray(raw) ? raw.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeSelectedSkills() {
  try {
    localStorage.setItem(selectedSkillsStorageKey(), JSON.stringify(state.selectedSkills));
  } catch { /* storage can be unavailable; selection still works for this request */ }
}

function updateSkillsButton() {
  const count = state.selectedSkills.length;
  els.chatSkillsCount.textContent = String(count);
  els.chatSkillsCount.hidden = count === 0;
  els.chatSkillsBtn.title = count ? `${count} skill${count === 1 ? '' : 's'} selected` : 'Choose skills';
  els.chatSkillsBtn.setAttribute('aria-label', count ? `${count} skill${count === 1 ? '' : 's'} selected — choose skills` : 'Choose skills for this request');
}

function visibleChatSkills() {
  const query = els.skillsSearch.value.trim().toLowerCase();
  return state.availableSkills.filter((skill) => !query
    || skill.name.toLowerCase().includes(query)
    || (skill.description || '').toLowerCase().includes(query));
}

function syncSkillsSelectAll(skills) {
  if (!els.skillsMenuSelectAll) return;
  els.skillsMenuSelectAll.disabled = !skills.length
    || skills.every((skill) => state.selectedSkills.includes(skill.id));
}

let skillTooltipAnchor = null;
let skillPressTimer = null;
let skillPressStart = null;
let suppressSkillClick = false;

function clearSkillPress() {
  if (skillPressTimer !== null) clearTimeout(skillPressTimer);
  skillPressTimer = null;
  skillPressStart = null;
}

function hideSkillTooltip() {
  clearSkillPress();
  if (!els.skillTooltip) return;
  els.skillTooltip.classList.add('hidden');
  skillTooltipAnchor?.removeAttribute('aria-describedby');
  skillTooltipAnchor = null;
}

function positionSkillTooltip(anchor) {
  const tooltip = els.skillTooltip;
  if (!tooltip || tooltip.classList.contains('hidden')) return;
  const rect = anchor.getBoundingClientRect();
  const tip = tooltip.getBoundingClientRect();
  const margin = 8;
  const gap = 8;
  let left = rect.left + (rect.width - tip.width) / 2;
  left = Math.max(margin, Math.min(left, window.innerWidth - tip.width - margin));
  let top = rect.top - tip.height - gap;
  if (top < margin) top = Math.min(rect.bottom + gap, window.innerHeight - tip.height - margin);
  tooltip.style.left = `${Math.round(left)}px`;
  tooltip.style.top = `${Math.round(Math.max(margin, top))}px`;
}

function showSkillTooltip(anchor) {
  if (!anchor || !els.skillTooltip) return;
  const skill = state.availableSkills.find((item) => item.id === anchor.dataset.skillId);
  const description = (skill?.description || '').trim();
  if (!description) {
    hideSkillTooltip();
    return;
  }
  if (skillTooltipAnchor && skillTooltipAnchor !== anchor) skillTooltipAnchor.removeAttribute('aria-describedby');
  els.skillTooltip.textContent = description;
  els.skillTooltip.classList.remove('hidden');
  skillTooltipAnchor = anchor;
  anchor.setAttribute('aria-describedby', 'skillTooltip');
  positionSkillTooltip(anchor);
}

function renderSkillsList() {
  hideSkillTooltip();
  const skills = visibleChatSkills();
  els.skillsList.innerHTML = '';
  if (!state.availableSkills.length) {
    els.skillsEmpty.textContent = 'No skills are enabled. An administrator can add them in Admin → Skills.';
    els.skillsEmpty.classList.remove('hidden');
    syncSkillsSelectAll([]);
    positionSkillsMenu();
    return;
  }
  if (!skills.length) {
    els.skillsEmpty.textContent = 'No skills match your search.';
    els.skillsEmpty.classList.remove('hidden');
    syncSkillsSelectAll([]);
    positionSkillsMenu();
    return;
  }
  els.skillsEmpty.classList.add('hidden');
  syncSkillsSelectAll(skills);
  for (const skill of skills) {
    const selected = state.selectedSkills.includes(skill.id);
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'skill-option';
    option.dataset.skillId = skill.id;
    option.setAttribute('aria-pressed', String(selected));
    option.innerHTML = `<span class="skill-option-name">${escapeHtml(skill.name)}</span>` +
      `<span class="skill-option-check" aria-hidden="true">✓</span>` +
      (skill.description ? `<span class="sr-only">: ${escapeHtml(skill.description)}</span>` : '');
    els.skillsList.appendChild(option);
  }
  positionSkillsMenu();
}

async function loadAvailableSkills() {
  try {
    const data = await api('/api/skills');
    state.availableSkills = Array.isArray(data.skills) ? data.skills : [];
  } catch {
    state.availableSkills = [];
  }
  const enabled = new Set(state.availableSkills.map((skill) => skill.id));
  const kept = state.selectedSkills.filter((id) => enabled.has(id));
  if (kept.length !== state.selectedSkills.length) {
    state.selectedSkills = kept;
    writeSelectedSkills();
  }
  updateSkillsButton();
  renderSkillsList();
}

function refreshSessionSkills() {
  state.selectedSkills = readSelectedSkills();
  updateSkillsButton();
  void loadAvailableSkills();
}

function positionSkillsMenu() {
  if (els.skillsMenu.classList.contains('hidden')) return;
  const button = els.chatSkillsBtn.getBoundingClientRect();
  const width = Math.min(els.skillsMenu.offsetWidth || 352, window.innerWidth - 16);
  const height = els.skillsMenu.offsetHeight;
  if (!height) return;
  const margin = 8;
  let left = button.left;
  left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
  let top = button.top - height - margin;
  if (top < margin) top = Math.min(button.bottom + margin, window.innerHeight - height - margin);
  top = Math.max(margin, top);
  els.skillsMenu.style.left = `${Math.round(left)}px`;
  els.skillsMenu.style.top = `${Math.round(top)}px`;
}

function openSkillsMenu() {
  if (!state.session) return;
  hideSkillTooltip();
  els.skillsMenu.classList.remove('hidden');
  els.chatSkillsBtn.setAttribute('aria-expanded', 'true');
  els.skillsSearch.value = '';
  void loadAvailableSkills();
  els.skillsSearch.focus();
  requestAnimationFrame(positionSkillsMenu);
}

function closeSkillsMenu() {
  hideSkillTooltip();
  els.skillsMenu.classList.add('hidden');
  els.chatSkillsBtn.setAttribute('aria-expanded', 'false');
}

function toggleSelectedSkill(id) {
  if (!id) return;
  const focusInList = els.skillsList.contains(document.activeElement);
  if (state.selectedSkills.includes(id)) {
    state.selectedSkills = state.selectedSkills.filter((skillId) => skillId !== id);
  } else if (state.selectedSkills.length < 20) {
    state.selectedSkills = [...state.selectedSkills, id];
  } else {
    showToast('You can select up to 20 skills for a request.');
    return;
  }
  writeSelectedSkills();
  updateSkillsButton();
  renderSkillsList();
  if (focusInList) {
    const next = els.skillsList.querySelector(`.skill-option[data-skill-id="${CSS.escape(id)}"]`) || els.skillsSearch;
    next.focus();
  }
}

els.chatSkillsBtn.addEventListener('click', () => {
  if (els.skillsMenu.classList.contains('hidden')) openSkillsMenu();
  else closeSkillsMenu();
});
els.skillsSearch.addEventListener('input', renderSkillsList);
els.skillsMenuClear.addEventListener('click', () => {
  state.selectedSkills = [];
  writeSelectedSkills();
  updateSkillsButton();
  renderSkillsList();
});
els.skillsMenuSelectAll.addEventListener('click', () => {
  const next = new Set(state.selectedSkills);
  let capped = false;
  for (const skill of visibleChatSkills()) {
    if (next.has(skill.id)) continue;
    if (next.size >= 20) {
      capped = true;
      break;
    }
    next.add(skill.id);
  }
  state.selectedSkills = [...next];
  writeSelectedSkills();
  updateSkillsButton();
  renderSkillsList();
  if (els.skillsMenuSelectAll.disabled) els.skillsList.querySelector('.skill-option')?.focus();
  if (capped) showToast('You can select up to 20 skills for a request.');
});
els.skillsList.addEventListener('click', (event) => {
  if (suppressSkillClick) {
    suppressSkillClick = false;
    event.preventDefault();
    return;
  }
  const option = event.target.closest('.skill-option');
  if (option) toggleSelectedSkill(option.dataset.skillId);
});
els.skillsList.addEventListener('pointerover', (event) => {
  if (event.pointerType === 'touch') return;
  const option = event.target.closest('.skill-option');
  if (option && option !== skillTooltipAnchor) showSkillTooltip(option);
});
els.skillsList.addEventListener('pointerout', (event) => {
  if (event.pointerType === 'touch') return;
  const option = event.target.closest('.skill-option');
  if (option && !option.contains(event.relatedTarget)) hideSkillTooltip();
});
els.skillsList.addEventListener('pointerdown', (event) => {
  const option = event.target.closest('.skill-option');
  if (!option) return;
  suppressSkillClick = false;
  if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return;
  clearSkillPress();
  skillPressStart = { id: event.pointerId, x: event.clientX, y: event.clientY };
  skillPressTimer = setTimeout(() => {
    skillPressTimer = null;
    if (option.isConnected && !els.skillsMenu.classList.contains('hidden')) {
      suppressSkillClick = true;
      showSkillTooltip(option);
    }
  }, 450);
});
els.skillsList.addEventListener('pointermove', (event) => {
  if (!skillPressStart || event.pointerId !== skillPressStart.id) return;
  if (Math.hypot(event.clientX - skillPressStart.x, event.clientY - skillPressStart.y) > 10) clearSkillPress();
});
els.skillsList.addEventListener('pointerup', (event) => {
  if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return;
  clearSkillPress();
  hideSkillTooltip();
  setTimeout(() => { suppressSkillClick = false; }, 0);
});
els.skillsList.addEventListener('pointercancel', (event) => {
  if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return;
  clearSkillPress();
  hideSkillTooltip();
  suppressSkillClick = false;
});
els.skillsList.addEventListener('contextmenu', (event) => {
  const option = event.target.closest('.skill-option');
  if (!option) return;
  event.preventDefault();
  showSkillTooltip(option);
});
els.skillsList.addEventListener('focusin', (event) => {
  const option = event.target.closest('.skill-option');
  if (option && option.matches(':focus-visible')) showSkillTooltip(option);
});
els.skillsList.addEventListener('focusout', (event) => {
  if (event.target.closest('.skill-option')) hideSkillTooltip();
});
els.skillsList.addEventListener('scroll', hideSkillTooltip, { passive: true });
els.skillsMenu.addEventListener('keydown', (event) => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const options = [...els.skillsList.querySelectorAll('.skill-option')];
  if (!options.length) return;
  const inSearch = event.target === els.skillsSearch;
  if (inSearch && (event.key === 'Home' || event.key === 'End')) return;
  const index = options.indexOf(document.activeElement);
  event.preventDefault();
  if (event.key === 'Home') options[0].focus();
  else if (event.key === 'End') options[options.length - 1].focus();
  else if (event.key === 'ArrowDown') options[index < 0 ? 0 : Math.min(index + 1, options.length - 1)].focus();
  else if (index === 0) els.skillsSearch.focus();
  else options[index < 0 ? options.length - 1 : index - 1].focus();
});
document.addEventListener('click', (event) => {
  if (els.skillsMenu.classList.contains('hidden')) return;
  const path = event.composedPath();
  if (path.includes(els.skillsMenu) || path.includes(els.chatSkillsBtn)) return;
  closeSkillsMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !els.skillsMenu.classList.contains('hidden')) {
    closeSkillsMenu();
    els.chatSkillsBtn.focus();
  }
});
// Fixed and moved out of the composer so a scroll/stacking ancestor can never
// clip or cover it while the user is selecting skills.
document.body.appendChild(els.skillsMenu);
window.addEventListener('resize', positionSkillsMenu);
window.addEventListener('scroll', positionSkillsMenu, { capture: true, passive: true });
window.addEventListener('scroll', hideSkillTooltip, { capture: true, passive: true });
window.addEventListener('resize', hideSkillTooltip);
els.skillsMenu.addEventListener('animationend', (event) => {
  if (event.target === els.skillsMenu) positionSkillsMenu();
});

const LANGUAGE_CLASSES = {
  py: 'python', python: 'python', js: 'javascript', javascript: 'javascript', ts: 'javascript',
  sh: 'bash', shell: 'bash', bash: 'bash', c: 'c', h: 'c', cpp: 'cpp', 'c++': 'cpp',
  asm: 'nasm', nasm: 'nasm', x86asm: 'nasm', json: 'json',
};

function languageClass(lang) {
  const name = LANGUAGE_CLASSES[String(lang || '').toLowerCase()];
  return name ? `language-${name}` : '';
}

function highlightWithin(root) {
  if (!root || !window.Prism) return;
  try {
    window.Prism.highlightAllUnder(root);
  } catch {
    // a broken language definition must not break the chat
  }
}

function renderMarkdownLite(text) { return renderMarkdown(text); }

const ACTIVITY_CHECK_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.2 6.4 11l6.1-6.2"/></svg>';
const ACTIVITY_FAIL_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7"/></svg>';
const ACTIVITY_CARET_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 6.5 3.5 3.5 3.5-3.5"/></svg>';
let activityCardSeq = 0;

function activityDotsHtml(small = false) {
  return `<span class="thinking-dot${small ? ' thinking-dot--sm' : ''}" aria-hidden="true"><span></span><span></span><span></span></span>`;
}

function activityIconHtml(state, small = false) {
  if (state === 'running') return activityDotsHtml(small);
  if (state === 'failed') return `<span class="activity-glyph activity-glyph--failed" aria-hidden="true">${ACTIVITY_FAIL_ICON}</span>`;
  return `<span class="activity-glyph activity-glyph--done" aria-hidden="true">${ACTIVITY_CHECK_ICON}</span>`;
}

let activityStepSeq = 0;

function activityStepTime(at) {
  return Number.isFinite(Number(at)) ? new Date(Number(at)).toLocaleTimeString() : '';
}

function activityThinkingStepsHtml(steps = []) {
  return (Array.isArray(steps) ? steps : []).map((step) => {
    const time = activityStepTime(step?.at);
    return `<div class="activity-thinking-step" role="listitem">` +
      `<span class="activity-thinking-step-time"${time ? '' : ' hidden'}>${escapeHtml(time)}</span>` +
      `<span class="activity-thinking-step-text">${escapeHtml(String(step?.text || ''))}</span>` +
      `</div>`;
  }).join('');
}

function activityRowHtml(item, index = 0) {
  const state = item.state === 'running' ? 'running' : item.state === 'failed' ? 'failed' : 'done';
  const duration = state === 'running' ? '' : formatActivityDuration(item.durationMs);
  const detail = String(item.detail || '');
  if (item.kind === 'thinking') {
    const stepsId = `activity-thinking-${++activityStepSeq}`;
    return `<div class="activity-row activity-row--${state} activity-row--thinking" role="listitem" data-state="${state}" data-kind="thinking" style="--activity-index:${index}">` +
      `<button type="button" class="activity-thinking-toggle" aria-expanded="false" aria-controls="${stepsId}" title="Show thinking steps">` +
      `<span class="activity-row-icon" data-state="${state}">${activityIconHtml(state, true)}</span>` +
      `<span class="activity-row-copy">` +
      `<span class="activity-row-label">${escapeHtml(item.title)}</span>` +
      (detail ? `<span class="activity-row-detail" title="${escapeHtml(detail)}">${escapeHtml(detail)}</span>` : '') +
      `</span>` +
      `<span class="activity-row-time">${escapeHtml(duration)}</span>` +
      `<span class="activity-row-caret" aria-hidden="true">${ACTIVITY_CARET_ICON}</span>` +
      `</button>` +
      `<div class="activity-thinking-steps" id="${stepsId}" role="list" aria-label="AI thinking steps" hidden>${activityThinkingStepsHtml(item.steps)}</div>` +
      `</div>`;
  }
  return `<div class="activity-row activity-row--${state}" role="listitem" data-state="${state}" data-kind="tool" style="--activity-index:${index}">` +
    `<span class="activity-row-icon" data-state="${state}">${activityIconHtml(state, true)}</span>` +
    `<span class="activity-row-copy">` +
    `<span class="activity-row-label">${escapeHtml(item.title)}</span>` +
    (detail ? `<span class="activity-row-detail" title="${escapeHtml(detail)}">${escapeHtml(detail)}</span>` : '') +
    `</span>` +
    `<span class="activity-row-time">${escapeHtml(duration)}</span>` +
    `</div>`;
}

function activityLogLinesHtml(events) {
  const entries = [];
  const byProgress = new Map();
  for (const event of events || []) {
    const { text, tone } = describeActivityLog(event);
    if (!text) continue;
    if (event.progressId && byProgress.has(event.progressId)) {
      Object.assign(byProgress.get(event.progressId), { text, tone, at: event.at });
      continue;
    }
    if (entries.at(-1)?.text === text) continue;
    const entry = { text, tone, at: event.at };
    entries.push(entry);
    if (event.progressId) byProgress.set(event.progressId, entry);
  }
  return entries.map((entry) => {
    const time = Number.isFinite(Number(entry.at)) ? new Date(Number(entry.at)).toLocaleTimeString() : '';
    return `<div class="pending-line pending-line--${entry.tone}">${escapeHtml(time ? `${time}  ${entry.text}` : entry.text)}</div>`;
  }).join('');
}

function renderActivityCard(events, { thinking = null, toolCalls = [] } = {}) {
  const resolved = activityEventsForMessage({ events, thinking, toolCalls });
  if (!resolved.length) return '';
  const trace = buildActivityTrace(resolved, { live: false });
  if (!trace.items.length && trace.state !== 'failed') return '';
  const seq = ++activityCardSeq;
  const bodyId = `activity-body-${seq}`;
  const logsId = `activity-logs-${seq}`;
  const elapsed = formatActivityDuration(trace.totalMs);
  return `<section class="activity-card activity-card--saved" data-state="${trace.state}" aria-label="Analysis activity">` +
    `<button type="button" class="activity-summary thinking-summary" aria-expanded="true" aria-controls="${bodyId}" title="Minimize activity">` +
    `<span class="activity-header-icon" data-state="${trace.state}">${activityIconHtml(trace.state)}</span>` +
    `<span class="activity-elapsed pending-elapsed" aria-label="Total analysis time">${escapeHtml(elapsed)}</span>` +
    `<span class="activity-caret" aria-hidden="true">${ACTIVITY_CARET_ICON}</span>` +
    `</button>` +
    `<div class="activity-body" id="${bodyId}">` +
    `<div class="activity-stack" role="list" aria-label="Activity steps">${trace.items.map(activityRowHtml).join('')}</div>` +
    `<details class="activity-logs-details"><summary>Logs</summary>` +
    `<div class="activity-logs" id="${logsId}"><div class="activity-log-lines" role="log" aria-label="Analysis event logs">${activityLogLinesHtml(resolved)}</div></div>` +
    `</details></div>` +
    `</section>`;
}

function extractDecisionOptions(text) {
  const source = String(text || '');
  const match = source.match(/```reva-decision\s*\n?([\s\S]*?)\n?```/i);
  if (!match || match[1].length > 12000) return { markdown: source, decision: null };
  try {
    const data = JSON.parse(match[1]);
    if (!data || typeof data.question !== 'string' || !Array.isArray(data.options)
      || data.options.length < 2 || data.options.length > 5) return { markdown: source, decision: null };
    const options = data.options.map(option => ({
      label: typeof option?.label === 'string' ? option.label.trim().slice(0, 90) : '',
      description: typeof option?.description === 'string' ? option.description.trim().slice(0, 260) : '',
      reply: typeof option?.reply === 'string' ? option.reply.trim().slice(0, 600) : '',
    }));
    if (options.some(option => !option.label || !option.reply)) return { markdown: source, decision: null };
    return {
      markdown: source.slice(0, match.index) + source.slice(match.index + match[0].length),
      decision: { question: data.question.trim().slice(0, 400), options },
    };
  } catch {
    return { markdown: source, decision: null };
  }
}

function appendDecisionOptions(wrap, decision) {
  if (!decision) return;
  const panel = document.createElement('section');
  panel.className = 'decision-options';
  panel.setAttribute('aria-label', 'Decision choices');
  const prompt = document.createElement('p');
  prompt.className = 'decision-question';
  prompt.textContent = decision.question || 'Choose an option';
  const list = document.createElement('div');
  list.className = 'decision-option-list';
  for (const option of decision.options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'decision-option';
    const label = document.createElement('span');
    label.className = 'decision-option-label';
    label.textContent = option.label;
    button.append(label);
    if (option.description) {
      const description = document.createElement('span');
      description.className = 'decision-option-description';
      description.textContent = option.description;
      button.append(description);
    }
    button.addEventListener('click', () => askQuestion(option.reply));
    list.append(button);
  }
  panel.append(prompt, list);
  wrap.querySelector('.markdown-body')?.after(panel);
}

function appendSharedArtifactLinks(wrap) {
  const session = state.session;
  if (!session?.id || !Array.isArray(session.artifacts) || !session.artifacts.length) return;
  const prefix = `/api/sessions/${encodeURIComponent(session.id)}/artifacts/`;
  for (const source of wrap.querySelectorAll('.markdown-body a[href]')) {
    let url;
    try { url = new URL(source.href, window.location.href); } catch { continue; }
    if (url.origin !== window.location.origin || !url.pathname.startsWith(prefix)) continue;
    let id;
    try { id = decodeURIComponent(url.pathname.slice(prefix.length)); } catch { continue; }
    if (!id || id.includes('/')) continue;
    const artifact = session.artifacts.find(item => item.id === id);
    if (!artifact) continue;

    const fileName = artifact.name || source.textContent.trim() || 'Shared file';
    const item = document.createElement('span');
    item.className = 'shared-artifact-item';
    item.setAttribute('role', 'group');
    item.setAttribute('aria-label', `Shared file: ${fileName}`);

    const download = document.createElement('a');
    download.className = 'shared-artifact-link';
    download.href = url.pathname;
    download.download = fileName;
    download.title = `Download ${fileName}`;
    const details = document.createElement('span');
    details.className = 'shared-artifact-details';
    const title = document.createElement('span');
    title.className = 'shared-artifact-name';
    title.textContent = fileName;
    const meta = document.createElement('span');
    meta.className = 'shared-artifact-meta';
    meta.textContent = formatBytes(artifact.size || 0);
    details.append(title, meta);
    download.append(details);

    const preview = document.createElement('button');
    preview.type = 'button';
    preview.className = 'shared-artifact-preview';
    preview.textContent = 'Preview';
    preview.setAttribute('aria-label', `Preview ${fileName}`);
    preview.addEventListener('click', () => previewArtifact(artifact));
    item.append(download, preview);
    source.replaceWith(item);
  }
}

function appendMessage(role, text, toolCalls = [], model = '', thinking = null, usage = null, index = null, events = null, record = {}) {
  const wrap = document.createElement('div');
  if (index !== null) wrap.dataset.messageIndex = String(index);
  const editBtn = role === 'user' && index !== null ? `<button type="button" class="msg-edit shrink-0 text-[11px] text-zinc-400 hover:text-zinc-100 border border-zinc-700 hover:border-zinc-500 rounded-md px-2 py-0.5 self-start mt-1 cursor-pointer" data-idx="${index}" title="Edit this message and regenerate the answer from here" aria-label="Edit this message and regenerate from here">✎ Edit</button>` : '';
  if (role === 'user') {
    wrap.dataset.chatRole = 'user';
    wrap.tabIndex = -1;
    wrap.className = 'msg-enter flex flex-wrap justify-end gap-1 items-start';
    wrap.innerHTML = `<div class="max-w-[85%] bg-zinc-800 text-zinc-100 text-sm px-3.5 py-2 rounded-xl whitespace-pre-wrap msg-body">${escapeHtml(text)}</div>${editBtn}`;
  } else {
    wrap.className = 'msg-enter space-y-1 relative';
    const meta = [
      model ? escapeHtml(model) : '',
      usage?.total_tokens ? `${usage.total_tokens} tokens` : '',
    ].filter(Boolean).join(' · ');
    const metaHtml = meta ? `<div class="text-[11px] font-mono text-zinc-500">${meta}</div>` : '';
    const activityHtml = renderActivityCard(events, { thinking, toolCalls });
    const regen = index === null ? '' : `<button type="button" data-index="${index}" class="msg-regenerate text-[10px] text-zinc-500 hover:text-zinc-200 cursor-pointer" title="Regenerate this answer">↻ Regenerate</button>`;
    const evidenceItems = record.evidence || [];
    const evidence = evidenceItems.length ? `<details class="answer-evidence-group"><summary>Evidence (${evidenceItems.length})</summary><div class="answer-evidence-list">${evidenceItems.map((item, n) => {
      const evidenceId = escapeHtml(String(item.id || ''));
      return `<details class="answer-evidence" id="evidence-${evidenceId}"><summary>${n + 1} · ${escapeHtml(item.tool)} · ${item.ok ? 'ok' : 'error'}</summary><pre>${escapeHtml(JSON.stringify(item.args || {}, null, 2))}</pre><pre>${escapeHtml(item.text)}</pre><button type="button" class="pin-evidence" data-evidence="${evidenceId}">Save a finding from this evidence</button></details>`;
    }).join('')}</div></details>` : '';
    const versions = record.versions?.length > 1 ? `<label class="answer-versions">Answer version <select class="answer-version" data-index="${index}" aria-label="Answer version">${record.versions.map((v, i) => `<option value="${i}" ${i === record.selectedVersion ? 'selected' : ''}>${i + 1} · ${escapeHtml(v.model || 'local')} · ${escapeHtml(new Date(v.createdAt).toLocaleTimeString())}</option>`).join('')}</select></label>` : '';
    const diagnostics = record.diagnostics?.length ? `<details class="answer-evidence"><summary>Provider diagnostics (${record.diagnostics.length})</summary><pre>${escapeHtml(JSON.stringify(record.diagnostics, null, 2))}</pre></details>` : '';
    const { markdown, decision } = extractDecisionOptions(text);
    const answerHtml = renderMarkdown(markdown, record.evidence || []);
    wrap.innerHTML = `${metaHtml}${activityHtml}` +
      `<div class="markdown-body assistant-answer text-sm leading-relaxed px-3.5 py-2.5 msg-body">${answerHtml}</div>` +
      `${evidence}${diagnostics}<div class="answer-actions">${versions}${regen}</div>` +
      `${editBtn ? `<div class="absolute top-0 right-0">${editBtn}</div>` : ''}`;
    appendDecisionOptions(wrap, decision);
    appendSharedArtifactLinks(wrap);
  }
  els.chatMessages.appendChild(wrap);
  highlightWithin(wrap);
  if (role === 'assistant') inspector.decorate(wrap, index);
  els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
  return wrap;
}

// Index the rendered conversation so restored, edited and failed messages stay in sync.
let chatIndexEntries = [];
let chatIndexSequence = 0;
let chatIndexFrame = 0;
let chatJumpTimer;

function updateChatIndexPosition() {
  chatIndexFrame = 0;
  if (!chatIndexEntries.length) return;
  const viewport = els.chatMessages.getBoundingClientRect();
  const readingLine = viewport.top + Math.min(80, viewport.height / 4);
  let current = 0;
  chatIndexEntries.forEach((entry, index) => {
    if (entry.message.getBoundingClientRect().top <= readingLine) current = index;
  });
  const markers = els.chatIndexMarkers.children;
  chatIndexEntries.forEach((entry, index) => {
    const marker = markers[index];
    if (index === current) marker.setAttribute('aria-current', 'location');
    else marker.removeAttribute('aria-current');
  });
  if (!els.chatIndexMarkers.contains(document.activeElement)) {
    const marker = markers[current];
    if (marker.offsetTop < els.chatIndexMarkers.scrollTop) els.chatIndexMarkers.scrollTop = marker.offsetTop;
    else if (marker.offsetTop + marker.offsetHeight > els.chatIndexMarkers.scrollTop + els.chatIndexMarkers.clientHeight) {
      els.chatIndexMarkers.scrollTop = marker.offsetTop + marker.offsetHeight - els.chatIndexMarkers.clientHeight;
    }
  }
}

function scheduleChatIndexPosition() {
  if (!chatIndexFrame) chatIndexFrame = requestAnimationFrame(updateChatIndexPosition);
}

function renderChatLibrary() {
  const query = els.chatLibrarySearch.value.trim().toLocaleLowerCase();
  const matches = chatIndexEntries.filter(entry => entry.text.toLocaleLowerCase().includes(query));
  els.chatLibraryCount.textContent = `${matches.length} of ${chatIndexEntries.length} sent messages`;
  els.chatLibraryResults.replaceChildren();
  for (const entry of matches) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chat-library-result';
    button.dataset.messageId = entry.message.id;
    const number = document.createElement('span');
    number.className = 'chat-library-number';
    number.textContent = String(entry.number).padStart(2, '0');
    const text = document.createElement('span');
    text.textContent = entry.text;
    button.append(number, text);
    els.chatLibraryResults.append(button);
  }
  if (!matches.length) {
    const empty = document.createElement('p');
    empty.className = 'chat-library-empty';
    empty.textContent = query ? 'No messages match your search.' : 'Your sent messages will appear here.';
    els.chatLibraryResults.append(empty);
  }
}

function rebuildChatIndex() {
  const focusedId = els.chatIndexMarkers.contains(document.activeElement) ? document.activeElement.dataset.messageId : null;
  chatIndexEntries = [...els.chatMessages.querySelectorAll('[data-chat-role="user"]')].map((message, index) => {
    if (!message.id) message.id = `chat-message-${++chatIndexSequence}`;
    return { message, number: index + 1, text: message.querySelector('.msg-body')?.textContent || '' };
  });
  els.chatIndex.hidden = !chatIndexEntries.length;
  els.chatMessages.classList.toggle('has-chat-index', Boolean(chatIndexEntries.length));
  els.chatIndexPreview.hidden = true;
  els.chatIndexMarkers.replaceChildren();
  for (const entry of chatIndexEntries) {
    const marker = document.createElement('button');
    marker.type = 'button';
    marker.className = 'chat-index-marker';
    marker.dataset.messageId = entry.message.id;
    marker.setAttribute('aria-controls', entry.message.id);
    marker.setAttribute('aria-label', `Message ${entry.number}: ${entry.text.slice(0, 180)}`);
    marker.append(document.createElement('span'));
    els.chatIndexMarkers.append(marker);
    if (entry.message.id === focusedId) marker.focus({ preventScroll: true });
  }
  if (focusedId && !chatIndexEntries.some(entry => entry.message.id === focusedId)) els.chatInput.focus({ preventScroll: true });
  if (!chatIndexEntries.length && els.chatLibraryModal.open) els.chatLibraryModal.close();
  if (els.chatLibraryModal.open) renderChatLibrary();
  scheduleChatIndexPosition();
}

function jumpToChatMessage(id) {
  const entry = chatIndexEntries.find(item => item.message.id === id);
  if (!entry) return;
  if (els.chatLibraryModal.open) els.chatLibraryModal.close();
  els.chatIndexPreview.hidden = true;
  const panel = els.chatMessages;
  const top = panel.scrollTop + entry.message.getBoundingClientRect().top - panel.getBoundingClientRect().top - 16;
  entry.message.focus({ preventScroll: true });
  panel.scrollTo({ top: Math.max(0, top), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  clearTimeout(chatJumpTimer);
  panel.querySelector('[data-chat-jump]')?.removeAttribute('data-chat-jump');
  entry.message.setAttribute('data-chat-jump', '');
  chatJumpTimer = setTimeout(() => entry.message.removeAttribute('data-chat-jump'), 1600);
}

function showChatIndexPreview(event) {
  const marker = event.target.closest('.chat-index-marker');
  const entry = chatIndexEntries.find(item => item.message.id === marker?.dataset.messageId);
  if (!entry) return;
  const preview = els.chatIndexPreview;
  preview.textContent = `${entry.number} · ${entry.text.slice(0, 240)}`;
  preview.hidden = false;
  const region = els.chatIndex.getBoundingClientRect();
  const position = marker.getBoundingClientRect().top - region.top;
  preview.style.top = `${Math.max(0, Math.min(position, region.height - preview.offsetHeight))}px`;
}

els.chatIndexMarkers.addEventListener('click', event => {
  const marker = event.target.closest('.chat-index-marker');
  if (marker) jumpToChatMessage(marker.dataset.messageId);
});
els.chatIndexMarkers.addEventListener('mouseover', showChatIndexPreview);
els.chatIndexMarkers.addEventListener('focusin', showChatIndexPreview);
els.chatIndexMarkers.addEventListener('mouseleave', () => { els.chatIndexPreview.hidden = true; });
els.chatIndexMarkers.addEventListener('focusout', () => { els.chatIndexPreview.hidden = true; });
els.chatIndexMarkers.addEventListener('scroll', () => {
  if (els.chatIndexMarkers.contains(document.activeElement)) showChatIndexPreview({ target: document.activeElement });
  else els.chatIndexPreview.hidden = true;
}, { passive: true });
els.chatIndexMarkers.addEventListener('keydown', event => {
  if (event.key === 'Escape') els.chatIndexPreview.hidden = true;
  const markers = [...els.chatIndexMarkers.children];
  const index = markers.indexOf(document.activeElement);
  if (index < 0 || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? markers.length - 1 : Math.max(0, Math.min(markers.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
  markers[next].focus();
});
els.chatLibraryBtn.addEventListener('click', () => {
  els.chatIndexPreview.hidden = true;
  els.chatLibrarySearch.value = '';
  renderChatLibrary();
  els.chatLibraryBtn.focus({ preventScroll: true });
  els.chatLibraryModal.showModal();
  els.chatLibrarySearch.focus();
});
els.chatLibraryClose.addEventListener('click', () => els.chatLibraryModal.close());
els.chatLibraryModal.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    els.chatLibraryModal.close();
  }
});
els.chatLibrarySearch.addEventListener('input', renderChatLibrary);
els.chatLibraryResults.addEventListener('click', event => {
  const button = event.target.closest('.chat-library-result');
  if (button) jumpToChatMessage(button.dataset.messageId);
});
els.chatMessages.addEventListener('scroll', () => {
  els.chatIndexPreview.hidden = true;
  scheduleChatIndexPosition();
}, { passive: true });
els.chatMessages.addEventListener('toggle', scheduleChatIndexPosition, true);
new MutationObserver(records => {
  if (records.some(record => record.target === els.chatMessages || record.target.parentElement?.closest('[data-chat-role="user"]'))) rebuildChatIndex();
}).observe(els.chatMessages, { childList: true, subtree: true, characterData: true });
if ('ResizeObserver' in window) new ResizeObserver(scheduleChatIndexPosition).observe(els.chatMessages);

function applyThinkingSteps(box, steps = []) {
  const list = Array.isArray(steps) ? steps : [];
  const rows = [...box.children];
  if (rows.length > list.length) {
    rows.splice(list.length).forEach(node => node.remove());
  }
  list.forEach((step, index) => {
    let node = box.children[index];
    if (!node) {
      node = document.createElement('div');
      node.className = 'activity-thinking-step is-new';
      node.setAttribute('role', 'listitem');
      const timeEl = document.createElement('span');
      timeEl.className = 'activity-thinking-step-time';
      const textEl = document.createElement('span');
      textEl.className = 'activity-thinking-step-text';
      node.append(timeEl, textEl);
      box.append(node);
      node.addEventListener('animationend', () => node.classList.remove('is-new'), { once: true });
    }
    const time = activityStepTime(step?.at);
    const timeEl = node.querySelector('.activity-thinking-step-time');
    if (timeEl) {
      if (timeEl.textContent !== time) timeEl.textContent = time;
      timeEl.hidden = !time;
    }
    const textEl = node.querySelector('.activity-thinking-step-text');
    const text = String(step?.text || '');
    if (textEl && textEl.textContent !== text) textEl.textContent = text;
  });
}

function applyActivityRow(row, item) {
  const kind = item.kind === 'thinking' ? 'thinking' : 'tool';
  const state = item.state === 'running' ? 'running' : item.state === 'failed' ? 'failed' : 'done';
  const expanded = kind === 'thinking' && row.querySelector('.activity-thinking-toggle')?.getAttribute('aria-expanded') === 'true';
  row.className = `activity-row activity-row--${state}${kind === 'thinking' ? ' activity-row--thinking' : ''}${expanded ? ' is-open' : ''}`;
  row.dataset.state = state;
  row.dataset.kind = kind;
  const icon = row.querySelector('.activity-row-icon');
  if (icon && icon.dataset.state !== state) {
    icon.dataset.state = state;
    icon.innerHTML = activityIconHtml(state, true);
  }
  const label = row.querySelector('.activity-row-label');
  if (label) label.textContent = item.title;
  const copy = row.querySelector('.activity-row-copy');
  if (copy) {
    let detail = copy.querySelector('.activity-row-detail');
    const detailText = String(item.detail || '');
    if (detailText) {
      if (!detail) {
        detail = document.createElement('span');
        detail.className = 'activity-row-detail';
        copy.append(detail);
      }
      if (detail.textContent !== detailText) detail.textContent = detailText;
      detail.title = detailText;
    } else {
      detail?.remove();
    }
  }
  const time = row.querySelector('.activity-row-time');
  if (time) time.textContent = state === 'running' ? '' : formatActivityDuration(item.durationMs);
  if (kind === 'thinking') {
    const stepsBox = row.querySelector('.activity-thinking-steps');
    if (stepsBox) applyThinkingSteps(stepsBox, item.steps);
  }
}

function createActivityRow(item) {
  const template = document.createElement('template');
  template.innerHTML = activityRowHtml(item);
  return template.content.firstElementChild;
}

function updateLiveActivity(card, trace) {
  const state = trace.headerState || 'running';
  card.dataset.state = state;
  card.classList.toggle('is-running', state === 'running');
  const icon = card.querySelector('.activity-header-icon');
  if (icon && (icon.dataset.state !== state || !icon.firstElementChild)) {
    icon.dataset.state = state;
    icon.innerHTML = activityIconHtml(state);
  }
  const title = card.querySelector('.activity-title');
  const titleText = trace.title || 'AI thinking';
  if (title && title.textContent !== titleText) title.textContent = titleText;
  const detail = card.querySelector('.activity-detail');
  if (detail) {
    const detailText = trace.detail || '';
    if (detail.textContent !== detailText) detail.textContent = detailText;
    detail.title = detailText;
    detail.hidden = !detailText;
  }
  const stack = card.querySelector('.activity-stack');
  if (stack) {
    const followStack = stack.scrollHeight - stack.clientHeight - stack.scrollTop < 24;
    const rows = [...stack.children];
    const visibleItems = trace.items;
    if (rows.length > visibleItems.length) {
      rows.splice(visibleItems.length).forEach(row => row.remove());
      rows.length = visibleItems.length;
    }
    const enterRow = (row) => {
      row.classList.add('is-entering');
      const clearEntering = (event) => {
        if (event.target !== row) return;
        row.classList.remove('is-entering');
        row.removeEventListener('animationend', clearEntering);
      };
      row.addEventListener('animationend', clearEntering);
    };
    visibleItems.forEach((item, index) => {
      const kind = item.kind === 'thinking' ? 'thinking' : 'tool';
      let existing = rows[index];
      if (existing && existing.dataset.kind !== kind) {
        const replacement = createActivityRow(item);
        if (!replacement) return;
        enterRow(replacement);
        existing.replaceWith(replacement);
        rows[index] = replacement;
        return;
      }
      if (existing) {
        applyActivityRow(existing, item);
        return;
      }
      const row = createActivityRow(item);
      if (!row) return;
      enterRow(row);
      stack.append(row);
    });
    if (followStack) stack.scrollTop = stack.scrollHeight;
  }
}

function appendPending(model) {
  const logsId = `activity-logs-${++activityCardSeq}`;
  const wrap = document.createElement('div');
  wrap.className = 'msg-enter activity-message';
  wrap.innerHTML = `
    <section class="activity-card pending-log" data-state="running" aria-label="Analysis activity">
      <button type="button" class="activity-summary thinking-summary" aria-expanded="false" aria-controls="${logsId}" title="Show logs">
        <span class="activity-header-icon" data-state="running"></span>
        <span class="activity-elapsed pending-elapsed" role="timer" aria-live="off" aria-label="Elapsed processing time">0s</span>
        <span class="activity-caret" aria-hidden="true">${ACTIVITY_CARET_ICON}</span>
      </button>
      <div class="activity-stack" role="list" aria-label="Activity steps"></div>
      <div class="activity-logs" id="${logsId}" hidden>
        <div class="activity-logs-head">Logs</div>
        <div class="pending-events" role="log" aria-label="Live analysis logs" aria-live="polite"></div>
      </div>
    </section>`;
  els.chatMessages.appendChild(wrap);
  const card = wrap.querySelector('.pending-log');
  const log = wrap.querySelector('.pending-events');
  const elapsed = wrap.querySelector('.pending-elapsed');
  let events = [{ type: 'status', text: 'Reviewing your request…', at: Date.now(), synthetic: true }];
  appendLogEvent(log, events[0]);

  const render = () => updateLiveActivity(card, buildActivityTrace(events, { live: true }));
  render();
  els.chatMessages.scrollTop = els.chatMessages.scrollHeight;

  let startedAt = Date.now();
  const updateElapsed = () => {
    const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    const minutes = Math.floor(seconds / 60);
    elapsed.textContent = minutes ? `${minutes}m ${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`;
  };
  const timer = setInterval(updateElapsed, 1000);
  return {
    wrap, log,
    addEvent(event) {
      const followChat = els.chatMessages.scrollHeight - els.chatMessages.clientHeight - els.chatMessages.scrollTop < 48;
      events = events.filter(item => !item.synthetic);
      events.push(event);
      if (events.length > 300) events.shift();
      appendLogEvent(log, event);
      render();
      if (followChat) els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
    },
    setStartedAt(value) {
      const timestamp = Date.parse(value);
      if (!Number.isFinite(timestamp)) return;
      startedAt = timestamp;
      updateElapsed();
    },
    remove() {
      clearInterval(timer);
      wrap.remove();
    },
  };
}

function appendLogEvent(log, event) {
  const { text, tone } = describeActivityLog(event);
  if (!text) return;
  const time = Number.isFinite(Number(event.at)) ? new Date(Number(event.at)).toLocaleTimeString() : new Date().toLocaleTimeString();
  const display = `${time}  ${text}`;
  const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 32;
  const followChat = els.chatMessages.scrollHeight - els.chatMessages.clientHeight - els.chatMessages.scrollTop < 48;
  const existing = event.progressId && [...log.children].find(row => row.dataset.progressId === event.progressId);
  if (!existing && log.lastElementChild?.dataset.text === text) return;
  const row = existing || document.createElement('div');
  row.className = `pending-line pending-line--${tone}`;
  if (event.progressId) row.dataset.progressId = event.progressId;
  row.dataset.text = text;
  row.textContent = display;
  if (!existing) {
    row.classList.add('is-new');
    log.appendChild(row);
  }
  while (log.children.length > 200) log.firstElementChild.remove();
  if (follow && !log.closest('.activity-logs')?.hidden) log.scrollTop = log.scrollHeight;
  if (followChat) els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
}

els.chatMessages.addEventListener('click', (event) => {
  const thinkingToggle = event.target.closest('.activity-thinking-toggle');
  if (thinkingToggle) {
    const row = thinkingToggle.closest('.activity-row--thinking');
    const steps = row?.querySelector('.activity-thinking-steps');
    if (!steps) return;
    const open = steps.hidden;
    steps.hidden = !open;
    thinkingToggle.setAttribute('aria-expanded', String(open));
    thinkingToggle.title = open ? 'Hide thinking steps' : 'Show thinking steps';
    row.classList.toggle('is-open', open);
    return;
  }
  const toggle = event.target.closest('.activity-summary');
  if (!toggle) return;
  const card = toggle.closest('.activity-card');
  if (!card) return;
  if (card.classList.contains('activity-card--saved')) {
    const body = card.querySelector('.activity-body');
    if (!body) return;
    const collapse = !body.hidden;
    body.hidden = collapse;
    card.classList.toggle('is-collapsed', collapse);
    toggle.setAttribute('aria-expanded', String(!collapse));
    toggle.title = collapse ? 'Expand activity' : 'Minimize activity';
    return;
  }
  const logs = card.querySelector('.activity-logs');
  if (!logs) return;
  const open = logs.hidden;
  logs.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  toggle.title = open ? 'Hide logs' : 'Show logs';
  card.classList.toggle('is-logs-open', open);
  if (open) {
    const logBox = logs.querySelector('[role="log"]');
    if (logBox) logBox.scrollTop = logBox.scrollHeight;
  }
});

async function pollAskJob(sessionId, jobId, onEvents, signal) {
  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const job = await api(`/api/sessions/${sessionId}/jobs/${jobId}`, { signal });
    for (const event of job.events || []) {
      onEvents(event);
    }
    if (job.status === 'done') return job;
    if (job.status === 'cancelled') throw new Error('Stopped by user');
    if (job.status === 'error' || job.status === 'interrupted') throw new Error(job.error || 'Failed to answer');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error('The request timed out. Please try again.');
}

/** Stream job events over SSE, with polling as a fallback for old gateways. */
function streamAskJob(sessionId, jobId, onEvent, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let source;
    const handle = onEvent;
    const finish = (err, payload) => {
      if (settled) return;
      settled = true;
      if (source) source.close();
      signal?.removeEventListener('abort', abort);
      if (err) reject(err);
      else resolve(payload);
    };

    const abort = () => finish(signal.reason || new DOMException('View changed', 'AbortError'));
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    source = new EventSource(`/api/sessions/${encodeURIComponent(sessionId)}/jobs/${encodeURIComponent(jobId)}/stream`);
    source.addEventListener('snapshot', (e) => {
      try {
        for (const event of JSON.parse(e.data).events || []) handle(event);
      } catch {}
    });
    source.addEventListener('log', (e) => {
      try {
        handle(JSON.parse(e.data));
      } catch {}
    });
    source.addEventListener('final', (e) => {
      try {
        const payload = JSON.parse(e.data);
        if (payload.status === 'done') finish(null, payload);
        else if (payload.status === 'cancelled') finish(new Error('Stopped by user'));
        else finish(new Error(payload.error || 'Failed to answer'));
      } catch (err) {
        finish(err);
      }
    });
    source.onerror = () => finish(new Error('Stream unavailable'));
  });
}

async function runJob(sessionId, jobId, onEvent, signal) {
  const consume = eventConsumer(onEvent);
  try {
    return await streamAskJob(sessionId, jobId, consume, signal);
  } catch (err) {
    if (signal?.aborted) throw err;
    if (err.message === 'Stopped by user') throw err;
    return pollAskJob(sessionId, jobId, consume, signal);
  }
}

function setChatActionVisible(visible) {
  const slot = els.chatActionSlot;
  const buttons = [els.chatModelBtn, els.chatSendBtn];
  if (visible === (slot.dataset.visible === 'true')) return;
  clearTimeout(slot._hideTimer);
  if (!visible && slot.contains(document.activeElement)) els.chatInput.focus();
  slot.inert = !visible;
  if (visible) {
    buttons.forEach(button => { button.hidden = false; });
    slot.dataset.visible = 'true';
  } else {
    slot.dataset.visible = 'false';
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) buttons.forEach(button => { button.hidden = true; });
    else slot._hideTimer = setTimeout(() => {
      if (slot.dataset.visible === 'false') buttons.forEach(button => { button.hidden = true; });
    }, 220);
  }
}

function resizeChatInput() {
  els.chatInput.style.height = 'auto';
  els.chatInput.style.height = `${Math.min(els.chatInput.scrollHeight, 160)}px`;
}

function renderChatAction() {
  const control = state.chatControl;
  const stopping = control?.stopRequested || control?.stopping;
  els.chatSendBtn.dataset.mode = state.asking ? 'stop' : 'send';
  const label = state.asking ? (control?.finishing ? 'Finishing analysis…' : stopping ? 'Stopping analysis…' : 'Stop analysis') : 'Send message';
  els.chatSendBtn.setAttribute('aria-label', label);
  els.chatSendBtn.title = label;
  setChatActionVisible(state.asking || Boolean(els.chatInput.value.trim()));
  els.chatSendBtn.disabled = Boolean(stopping || control?.finishing);
  els.chatModelBtn.disabled = state.asking;
  els.chatForm.setAttribute('aria-busy', String(state.asking));
  goalsMenu.refreshBusy();
  resizeChatInput();
}

function resetChatAction() {
  state.asking = false;
  state.chatControl = null;
  renderChatAction();
}

function beginChatAction(sessionId, jobId = null) {
  let control = state.chatControl;
  if (!control || control.sessionId !== sessionId || control.viewToken !== state.viewToken
      || (control.jobId && control.jobId !== jobId)) {
    control = { sessionId, jobId, viewToken: state.viewToken, stopRequested: false, stopping: false };
    state.chatControl = control;
  }
  if (jobId) control.jobId = jobId;
  state.asking = true;
  renderChatAction();
  return control;
}

function isTransientNetworkError(err) {
  return !navigator.onLine || err?.name === 'AbortError' || err instanceof TypeError
    || /failed to fetch|networkerror|load failed|timed out|timeout/i.test(err?.message || '');
}

async function refreshJobOutcome(sessionId, token, { error = null, outcome = null } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const data = await api(`/api/sessions/${sessionId}`);
      if (state.viewToken !== token) return;
      saveChatDraft();
      state.session = data;
      enterWorkbench(true);
      await loadSessions();
      const mapping = outcome?.mitreMapping;
      if (error) showToast(error);
      else if (mapping && mapping.added + mapping.mapped > 0) {
        const total = mapping.added + mapping.mapped;
        showToast(`Mapped ${total} finding${total === 1 ? '' : 's'} to MITRE ATT&CK.`);
      }
      return;
    } catch (err) {
      if (state.viewToken !== token) return;
      if (state.chatControl?.stopRequested) return;
      if (!isTransientNetworkError(err) || attempt >= 20) {
        resetChatAction();
        showToast(err.message);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(500 * 2 ** Math.min(attempt, 2), 2000)));
    }
  }
}

async function waitForJobCancellation(sessionId, jobId, token) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const job = await api(`/api/sessions/${sessionId}/jobs/${jobId}`);
    if (state.viewToken !== token) return false;
    if (job.status !== 'running') return true;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return true;
}

async function retryStopJob(control) {
  if (control.stopInFlight || !control.stopRequested) return;
  control.stopInFlight = true;
  clearTimeout(control.stopTimer);
  const token = state.viewToken;
  const attempt = ++control.stopAttempt;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 5000);
  try {
    await api(`/api/sessions/${control.sessionId}/jobs/${control.jobId}/stop`, {
      method: 'POST', signal: abort.signal,
    });
    if (state.viewToken !== token || state.chatControl !== control || !control.stopRequested) return;
    // The stop response is sent as soon as the controller aborts; wait until
    // the job has recorded its cancelled state before refreshing the session.
    if (!await waitForJobCancellation(control.sessionId, control.jobId, token)) return;
    clearTimeout(control.stopTimer);
    control.stopRequested = false;
    control.stopping = false;
    control.finishing = true;
    renderChatAction();
    await refreshJobOutcome(control.sessionId, token);
  } catch (err) {
    if (state.viewToken !== token || state.chatControl !== control || !control.stopRequested) return;
    if (isTransientNetworkError(err)) {
      if (!control.stopNotified) {
        control.stopNotified = true;
        showToast('Connection lost — retrying stop until the server confirms.');
      }
      control.stopTimer = setTimeout(
        () => retryStopJob(control),
        Math.min(250 * 2 ** Math.min(attempt, 3), 2000)
      );
    } else if (err.message === 'This question is no longer running') {
      clearTimeout(control.stopTimer);
      control.stopRequested = false;
      control.stopping = false;
      control.finishing = true;
      renderChatAction();
      await refreshJobOutcome(control.sessionId, token);
    } else {
      clearTimeout(control.stopTimer);
      control.stopRequested = false;
      control.stopping = false;
      renderChatAction();
      showToast(err.message);
    }
  } finally {
    control.stopInFlight = false;
    clearTimeout(timer);
  }
}

async function stopChatAnalysis() {
  const control = state.chatControl;
  if (!state.asking || !control || control.stopping || control.finishing) return;
  // If Stop is clicked before the start response arrives, cancel as soon as
  // that response supplies the job ID. Keep watching until cancellation ends.
  control.stopRequested = true;
  control.stopNotified = false;
  control.stopAttempt = 0;
  renderChatAction();
  if (!control.jobId) return;
  control.stopping = true;
  // Stop local streaming immediately; retryStopJob keeps trying the server
  // until cancellation is confirmed, even across brief network outages.
  state.jobWatcher?.abort();
  state.jobWatcher = null;
  renderChatAction();
  void retryStopJob(control);
}

async function askQuestion(question, { decisionMode = false, fromComposer = false } = {}) {
  if (!state.session || !question.trim() || state.asking) return;
  const draft = question;
  const selection = fromComposer && inspector.getAttachment();
  const preserveDraft = !fromComposer && Boolean(els.chatInput.value || inspector.getAttachment());
  if (selection) {
    question = `${question.trimEnd()}\n\n${selection.body}`;
    if (question.length > 20000) return showToast('Shorten your question or select fewer lines.');
    inspector.setAttachment(null);
  }
  const action = beginChatAction(state.session.id);
  const draftAccount = state.user.id;
  if (!preserveDraft) {
    chatDrafts.set(draftAccount, state.session.id, '');
    els.chatInput.value = '';
  }
  renderChatAction();
  // Give the freshly sent user message an addressable index immediately so the
  // edit control is available without waiting for the answer to re-render.
  const userMessage = appendMessage('user', question, [], '', null, null, state.chatHistory.length);
  const pending = appendPending('');
  let accepted = false;
  const sessionId = state.session.id;
  const token = state.viewToken;
  try {
    const payload = { question, ...(decisionMode ? { decisionMode: true } : {}) };
    if (state.selectedSkills.length) payload.selectedSkills = [...state.selectedSkills];
    payload.llmConfig = currentModelConfig();
    closeSkillsMenu();

    const started = await api(`/api/sessions/${sessionId}/ask/async`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    accepted = true;
    if (state.viewToken !== token) return;
    await observeJob(sessionId, started.jobId, pending);
  } catch (err) {
    if (!accepted) userMessage.remove();
    if (!accepted && !preserveDraft && !chatDrafts.get(draftAccount, sessionId) && !chatDrafts.getSelection(draftAccount, sessionId)) {
      chatDrafts.set(draftAccount, sessionId, draft, selection);
    }
    if (state.viewToken === token) {
      if (!accepted && !els.chatInput.value && !inspector.getAttachment()) {
        els.chatInput.value = chatDrafts.get(draftAccount, sessionId);
        inspector.setAttachment(chatDrafts.getSelection(draftAccount, sessionId));
      }
      showToast(err.message);
    }
  } finally {
    pending.remove();
    if (state.viewToken === token && state.chatControl === action && !action.stopRequested) {
      resetChatAction();
    }
  }
}

async function observeJob(sessionId, jobId, pending) {
  state.jobWatcher?.abort();
  const controller = new AbortController();
  state.jobWatcher = controller;
  const token = state.viewToken;
  const control = beginChatAction(sessionId, jobId);
  if (control.stopRequested) void stopChatAnalysis();
  if (state.session?.latestJob?.id === jobId) pending.setStartedAt(state.session.latestJob.createdAt);
  let error;
  let outcome = null;
  try {
    outcome = await runJob(sessionId, jobId, event => {
      pending.addEvent(event);
      if (state.viewToken !== token || state.session?.id !== sessionId) return;
      inspector.onEvent(event);
      if (!event.goal || event.goal.completedBy !== 'model') return;
      const goal = state.session.goals?.find(item => item.id === event.goal.id && item.text === event.goal.text);
      if (goal) { Object.assign(goal, event.goal); goalsMenu.render(); }
    }, controller.signal);
  } catch (err) { if (!controller.signal.aborted) error = err.message; }
  finally {
    pending.remove();
  }
  if (controller.signal.aborted || state.viewToken !== token) return;
  state.jobWatcher = null;
  control.finishing = true;
  renderChatAction();
  await refreshJobOutcome(sessionId, token, { error, outcome });
}

window.addEventListener('online', () => {
  const control = state.chatControl;
  if (control?.stopRequested && control.jobId) {
    clearTimeout(control.stopTimer);
    void retryStopJob(control);
    return;
  }
  if (state.user && state.session?.activeJobId && !state.jobWatcher && !control?.finishing) {
    void observeJob(state.session.id, state.session.activeJobId, appendPending(''));
  }
});

const NOTIF_ICONS = {
  error: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="m9 9 6 6M15 9l-6 6" /></svg>',
  warn: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2.8 19.5h18.4Z" /><path d="M12 9v4.5M12 16.5h.01" /></svg>',
  info: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 16V8M8 12l4-4 4 4" /></svg>',
};

function notificationRetryModel() {
  return state.usePersonalProvider && state.personalLlm?.configured
    ? state.personalLlm.model
    : state.user?.role === 'admin'
      ? (state.llmConfig.workspaceModel || state.llmConfig.model)
      : (state.chosenModel || state.modelConfig?.model);
}

function currentNotifications() {
  const items = [];
  const job = state.session?.latestJob;
  if (job && ['error', 'cancelled', 'interrupted'].includes(job.status)) {
    const jobKey = String(job.id || job.createdAt || job.question || 'latest');
    if (!dismissedJobNotices.has(jobKey)) {
      const stopped = job.status === 'cancelled';
      items.push({
        id: `job:${jobKey}`,
        kind: 'job',
        jobKey,
        job,
        tone: job.status === 'error' ? 'error' : 'warn',
        title: stopped ? 'Analysis stopped' : 'Analysis incomplete',
        detail: job.error || (stopped ? 'The analysis was stopped before it finished.' : 'Please retry the analysis.'),
      });
    }
  }
  const info = state.updateInfo;
  let acknowledged = '';
  try { acknowledged = localStorage.getItem('reva_update_ack') || ''; } catch {}
  if (info?.available && info.latestSha && acknowledged !== info.latestSha) {
    const sha = String(info.latestSha);
    items.push({
      id: `update:${sha}`,
      kind: 'update',
      sha,
      tone: 'info',
      title: 'REVA update available',
      detail: `New commit ${sha.slice(0, 7)} is ready on the tracked branch.`,
      href: info.htmlUrl || null,
    });
  }
  return items;
}

function dismissNotificationItem(item) {
  if (item.kind === 'update' && item.sha) {
    try { localStorage.setItem('reva_update_ack', item.sha); } catch {}
  } else if (item.kind === 'job' && item.jobKey) {
    dismissedJobNotices.add(item.jobKey);
    saveDismissedJobNotices();
  }
}

function notificationItem(item) {
  const row = document.createElement('div');
  row.className = 'notif-item';
  row.dataset.tone = item.tone;
  row.dataset.kind = item.kind;

  const icon = document.createElement('span');
  icon.className = 'notif-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = NOTIF_ICONS[item.tone] || NOTIF_ICONS.info;

  const copy = document.createElement('div');
  copy.className = 'notif-copy';
  const title = document.createElement('div');
  title.className = 'notif-item-title';
  title.textContent = item.title;
  const detail = document.createElement('div');
  detail.className = 'notif-item-detail';
  detail.textContent = item.detail;
  copy.append(title, detail);

  if (item.kind === 'job' || item.kind === 'update') {
    const actions = document.createElement('div');
    actions.className = 'notif-actions';
    if (item.kind === 'job') {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'notif-action primary notif-retry';
      const model = notificationRetryModel();
      retry.textContent = model ? `Retry with ${model}` : 'Retry analysis';
      retry.title = model ? `Retry using ${model}` : 'Retry analysis';
      retry.addEventListener('click', () => {
        const job = item.job;
        dismissedJobNotices.add(item.jobKey);
        saveDismissedJobNotices();
        closeNotifications();
        if (Number.isInteger(job.replaceIndex)) regenerateAnswer(job.replaceIndex);
        else askQuestion(job.question || '', { decisionMode: job.decisionMode === true });
      });
      actions.append(retry);
    }
    if (item.kind === 'update' && item.href) {
      const link = document.createElement('a');
      link.className = 'notif-action primary notif-link';
      link.href = item.href;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = 'View commit';
      actions.append(link);
    }
    copy.append(actions);
  }

  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'notif-dismiss';
  dismiss.setAttribute('aria-label', `Dismiss notification: ${item.title}`);
  dismiss.title = 'Dismiss';
  dismiss.textContent = '×';
  dismiss.addEventListener('click', () => {
    dismissNotificationItem(item);
    renderNotifications();
  });

  row.append(icon, copy, dismiss);
  return row;
}

function renderNotifications() {
  if (!els.notifBtn || !els.notifList) return;
  const items = currentNotifications();
  const open = !els.notifPanel.classList.contains('hidden');
  if (open) {
    let changed = false;
    for (const item of items) {
      if (!state.notificationsSeen.has(item.id)) {
        state.notificationsSeen.add(item.id);
        changed = true;
      }
    }
    if (changed) saveNotificationSeen();
  }
  const unread = items.filter(item => !state.notificationsSeen.has(item.id)).length;
  els.notifBtn.classList.toggle('has-unread', unread > 0);
  els.notifBtn.setAttribute('aria-label', unread ? `Notifications, ${unread} unread` : 'Notifications');
  els.notifBadge.textContent = unread > 9 ? '9+' : String(unread);
  els.notifBadge.classList.toggle('hidden', unread === 0);
  els.notifList.replaceChildren(...items.map(notificationItem));
  els.notifEmpty.classList.toggle('hidden', items.length > 0);
  els.notifDismissAll.hidden = items.length === 0;
}

function closeNotifications() {
  if (els.notifPanel.classList.contains('hidden')) return;
  els.notifPanel.classList.add('hidden');
  els.notifBtn.setAttribute('aria-expanded', 'false');
  renderNotifications();
}

function toggleNotifications() {
  const open = els.notifPanel.classList.contains('hidden');
  els.notifPanel.classList.toggle('hidden', !open);
  els.notifBtn.setAttribute('aria-expanded', String(open));
  if (open) closeUserMenu();
  renderNotifications();
}

function renderFindings() {
  const panel = $('findingsList');
  const exports = $('findingsExport');
  panel.replaceChildren();
  exports.replaceChildren();
  if (state.session?.id) {
    for (const format of ['json', 'markdown', 'sarif']) {
      const link = document.createElement('a');
      link.className = 'findings-export-link';
      link.href = `/api/sessions/${encodeURIComponent(state.session.id)}/findings/export?format=${format}`;
      link.textContent = format === 'markdown' ? 'MD' : format.toUpperCase();
      link.setAttribute('aria-label', `Export saved findings as ${format === 'markdown' ? 'Markdown' : format.toUpperCase()}`);
      exports.append(link);
    }
  }
  for (const finding of state.session?.findings || []) {
    const row = document.createElement('div');
    row.className = 'saved-finding';
    const text = document.createElement('span');
    text.textContent = `${finding.status === 'verified' ? 'Verified by user' : 'Hypothesis'}: ${finding.text}`;
    row.append(text);
    const metadata = [];
    if (finding.severity) metadata.push(['Severity', String(finding.severity)]);
    if (finding.confidence !== undefined && finding.confidence !== null && finding.confidence !== '') metadata.push(['Confidence', `${finding.confidence}%`]);
    if (finding.location) metadata.push(['Location', String(finding.location)]);
    if (finding.cwe) metadata.push(['CWE', String(finding.cwe)]);
    if (finding.techniques?.length) metadata.push(['ATT&CK', finding.techniques.join(', ')]);
    if (finding.reproduction) metadata.push(['Reproduction', String(finding.reproduction)]);
    if (metadata.length) {
      const meta = document.createElement('div');
      meta.className = 'finding-meta';
      for (const [label, value] of metadata) {
        const item = document.createElement('span');
        item.textContent = `${label}: ${value}`;
        meta.append(item);
      }
      row.append(meta);
    }
    if (finding.evidenceId) {
      const source = document.createElement('button');
      source.type = 'button'; source.textContent = 'Evidence';
      source.setAttribute('aria-label', `Open evidence for finding: ${finding.text}`);
      source.addEventListener('click', () => openEvidence(finding.evidenceId));
      row.append(source);
    }
    const remove = document.createElement('button');
    remove.type = 'button'; remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove finding: ${finding.text}`);
    remove.addEventListener('click', async () => {
      try {
        const data = await api(`/api/sessions/${state.session.id}/findings/${finding.id}`, { method: 'DELETE' });
        state.session.findings = data.findings;
        renderFindings();
      } catch (err) { showToast(err.message); }
    });
    row.append(remove);
    panel.append(row);
  }
  if (!panel.childNodes.length) panel.textContent = 'Save findings from tool evidence to keep them available across questions.';
}

async function openEvidence(id) {
  const details = document.getElementById(`evidence-${id}`);
  if (details) {
    const group = details.closest('.answer-evidence-group');
    if (group) group.open = true;
    details.open = true;
    details.scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }
  try {
    const evidence = await api(`/api/sessions/${state.session.id}/evidence/${id}`);
    $('evidenceModalTitle').textContent = evidence.tool;
    $('evidenceModalText').textContent = JSON.stringify(evidence.args, null, 2) + '\n\n' + evidence.text;
    $('evidenceModal').showModal();
  } catch (err) { showToast(err.message); }
}

// ---------- copy / regenerate ----------

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

async function regenerateAnswer(messageIndex = state.chatHistory.length - 1) {
  if (!state.session || state.asking) return;
  if (state.chatHistory[messageIndex]?.role !== 'assistant') {
    showToast('Nothing to regenerate yet.');
    return;
  }

  const action = beginChatAction(state.session.id);
  const sessionId = state.session.id;
  const token = state.viewToken;
  try {
    const payload = { messageIndex };
    if (state.user.role === 'admin') payload.llmConfig = llmPayload();
    else if (state.chosenModel) payload.llmConfig = { model: state.chosenModel };

    const started = await api(`/api/sessions/${sessionId}/regenerate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (state.viewToken === token) await observeJob(sessionId, started.jobId, appendPending(''));
  } catch (err) {
    if (state.viewToken === token) showToast(err.message);
  } finally {
    if (state.viewToken === token && state.chatControl === action && !action.stopRequested) {
      resetChatAction();
    }
  }
}

els.chatMessages.addEventListener('click', async (e) => {
  const copy = e.target.closest('.code-copy');
  if (copy) {
    const code = copy.parentElement?.querySelector('code');
    if (!code) return;
    if (await copyText(code.textContent)) {
      copy.textContent = 'Copied';
      copy.classList.add('copied');
      setTimeout(() => {
        copy.textContent = 'Copy';
        copy.classList.remove('copied');
      }, 1500);
    } else {
      showToast('Could not access the clipboard.');
    }
    return;
  }
  const regen = e.target.closest('.msg-regenerate');
  if (regen) await regenerateAnswer(Number(regen.dataset.index));
  const citation = e.target.closest('.evidence-link');
  if (citation) { e.preventDefault(); await openEvidence(citation.dataset.evidence); }
  const pin = e.target.closest('.pin-evidence');
  if (pin) {
    $('findingEvidenceId').value = pin.dataset.evidence;
    $('findingText').value = '';
    $('findingSeverity').value = 'unknown';
    $('findingConfidence').value = '';
    $('findingLocation').value = '';
    $('findingCwe').value = '';
    $('findingReproduction').value = '';
    $('findingVerified').checked = false;
    $('findingTechniqueInput').value = '';
    selectedTechniques.clear();
    renderTechniqueChips();
    loadMitreData().then(populateTechniqueOptions).catch(() => {});
    $('findingModal').showModal();
  }
});

els.chatMessages.addEventListener('change', async event => {
  const select = event.target.closest('.answer-version');
  if (!select || !state.session) return;
  if (state.asking) { showToast('Wait for the current answer to finish.'); return; }
  try {
    state.session = await api(`/api/sessions/${state.session.id}/answers/${select.dataset.index}/version`, {
      method: 'PATCH', body: JSON.stringify({ version: Number(select.value) }),
    });
    enterWorkbench(true);
  } catch (err) { showToast(err.message); }
});

$('findingForm').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.target.querySelector('button[type="submit"]');
  submit.disabled = true;
  submit.textContent = 'Mapping to ATT&CK…';
  try {
    const data = await api(`/api/sessions/${state.session.id}/findings`, { method: 'POST', body: JSON.stringify({
      text: $('findingText').value, evidenceId: $('findingEvidenceId').value,
      status: $('findingVerified').checked ? 'verified' : 'hypothesis',
      severity: $('findingSeverity').value,
      confidence: $('findingConfidence').value === '' ? undefined : Number($('findingConfidence').value),
      location: $('findingLocation').value.trim() || undefined,
      reproduction: $('findingReproduction').value.trim() || undefined,
      cwe: $('findingCwe').value.trim() || undefined,
      techniques: selectedTechniques.size ? [...selectedTechniques].sort() : undefined,
      llmConfig: currentModelConfig(),
    }) });
    state.session.findings = data.findings;
    $('findingModal').close();
    renderFindings();
  } catch (err) { showToast(err.message); }
  finally { submit.disabled = false; submit.textContent = 'Save finding'; }
});
$('findingCancel').addEventListener('click', () => $('findingModal').close());
$('evidenceModalClose').addEventListener('click', () => $('evidenceModal').close());

// ---------- MITRE ATT&CK ----------

let mitreData = null;
let mitreLoad = null;
const selectedTechniques = new Set();

async function loadMitreData() {
  if (mitreData) return mitreData;
  mitreLoad ||= fetch('/data/mitre-attack.json').then(response => {
    if (!response.ok) throw new Error('Could not load MITRE ATT&CK data.');
    return response.json();
  });
  try {
    mitreData = await mitreLoad;
  } catch (err) {
    mitreLoad = null;
    throw err;
  }
  return mitreData;
}

function techniqueById(tid) {
  return mitreData?.techniques.find(technique => technique.tid === tid) || null;
}

function populateTechniqueOptions() {
  const datalist = $('techniqueOptions');
  if (!mitreData || datalist.childNodes.length) return;
  const fragment = document.createDocumentFragment();
  for (const technique of mitreData.techniques) {
    const option = document.createElement('option');
    option.value = technique.tid;
    option.label = technique.name;
    fragment.append(option);
  }
  datalist.append(fragment);
}

function renderTechniqueChips() {
  const wrap = $('findingTechniqueChips');
  wrap.replaceChildren();
  for (const tid of [...selectedTechniques].sort()) {
    const chip = document.createElement('span');
    chip.className = 'technique-chip';
    const label = document.createElement('span');
    label.textContent = tid;
    label.title = techniqueById(tid)?.name || tid;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `Remove technique ${tid}`);
    remove.addEventListener('click', () => { selectedTechniques.delete(tid); renderTechniqueChips(); });
    chip.append(label, remove);
    wrap.append(chip);
  }
}

function addTechniqueFromInput() {
  const input = $('findingTechniqueInput');
  const raw = input.value.trim();
  if (!raw) return;
  const match = raw.match(/^T\d{4}(?:\.\d{3})?/i);
  const tid = (match ? match[0] : raw).toUpperCase();
  if (!/^T\d{4}(\.\d{3})?$/.test(tid)) { showToast('Use ATT&CK technique IDs such as T1059 or T1059.001.'); return; }
  if (mitreData && !techniqueById(tid)) { showToast(`${tid} is not a known ATT&CK technique.`); return; }
  selectedTechniques.add(tid);
  input.value = '';
  renderTechniqueChips();
}

$('findingTechniqueInput').addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); addTechniqueFromInput(); }
});
$('findingTechniqueInput').addEventListener('change', addTechniqueFromInput);

// ---------- admin ----------

async function loadUsers() {
  try {
    const data = await api('/api/admin/users');
    state.users = data.users;
    renderUsers();
  } catch (err) {
    els.adminError.textContent = err.message;
    els.adminError.classList.remove('hidden');
  }
}

/** Distinct model IDs already added to providers or the catalog. */
function policyModelIds({ enabledOnly = false } = {}) {
  const ids = new Set();
  for (const entry of state.storedModels || []) {
    if (!entry?.model) continue;
    if (enabledOnly && entry.enabled === false) continue;
    ids.add(entry.model);
  }
  for (const server of state.aiServers || []) {
    for (const model of [...(server.models || []), server.defaultModel]) {
      if (model) ids.add(model);
    }
  }
  return [...ids].sort((a, b) => a.localeCompare(b));
}

function renderAdminModelOptions() {
  const list = $('adminModelOptions');
  if (!list) return;
  list.innerHTML = policyModelIds().map((id) => `<option value="${escapeHtml(id)}"></option>`).join('');
}

const allowedModelSelections = new WeakMap();

function renderAllowedModelList(container, selected = []) {
  if (!container) return;
  allowedModelSelections.set(container, new Set(selected));
  delete container.dataset.autoMode;
  paintAllowedModelList(container);
}

function paintAllowedModelList(container) {
  if (!container) return;
  const chosen = allowedModelSelections.get(container) || new Set();
  const search = container.dataset.search ? $(container.dataset.search) : null;
  const query = (search?.value || '').trim().toLowerCase();
  const configured = policyModelIds();
  const missing = [...chosen].filter((id) => !configured.includes(id)).sort((a, b) => a.localeCompare(b));
  const all = [...configured, ...missing];
  if (!all.length) {
    container.innerHTML = '<div class="model-policy-empty">No models added yet. Add a provider and its models under AI models first.</div>';
    updateAllowedModelCount(container);
    return;
  }
  const models = query ? all.filter((id) => id.toLowerCase().includes(query)) : all;
  if (!models.length) {
    container.innerHTML = '<div class="model-policy-empty">No models match your search.</div>';
    updateAllowedModelCount(container);
    return;
  }
  container.innerHTML = models.map((id) =>
    `<label class="model-policy-option"><input type="checkbox" value="${escapeHtml(id)}"${chosen.has(id) ? ' checked' : ''} /> <span>${escapeHtml(id)}${configured.includes(id) ? '' : ' · not configured'}</span></label>`
  ).join('');
  container.querySelectorAll('input[type="checkbox"]').forEach((input) => {
    input.addEventListener('change', () => {
      const mode = container.dataset.mode ? $(container.dataset.mode) : null;
      if (input.checked) {
        chosen.add(input.value);
        if (mode && mode.value === 'inherit') {
          mode.value = 'allowed';
          container.dataset.autoMode = 'true';
        }
      } else {
        chosen.delete(input.value);
        if (mode && chosen.size === 0 && mode.value === 'allowed' && container.dataset.autoMode === 'true') {
          mode.value = 'inherit';
          delete container.dataset.autoMode;
        }
      }
      updateAllowedModelCount(container);
    });
  });
  updateAllowedModelCount(container);
}

function updateAllowedModelCount(container) {
  const target = container?.dataset.count ? $(container.dataset.count) : null;
  if (!target) return;
  const count = allowedModelSelections.get(container)?.size || 0;
  target.textContent = count ? `${count} selected` : '';
}

function collectAllowedModelList(container) {
  return [...(allowedModelSelections.get(container) || [])];
}

if (els.newAllowedSearch) {
  els.newAllowedSearch.addEventListener('input', () => paintAllowedModelList(els.newAllowedList));
}
if (els.editAllowedSearch) {
  els.editAllowedSearch.addEventListener('input', () => paintAllowedModelList(els.editAllowedList));
}
for (const [modeSelect, list] of [[els.newPolicyMode, els.newAllowedList], [els.editPolicyMode, els.editAllowedList]]) {
  modeSelect?.addEventListener('change', () => {
    if (list) delete list.dataset.autoMode;
  });
}

function policyLabel(p) {
  if (!p) return 'inherit';
  if (p.mode === 'forced') return 'forced';
  if (p.mode === 'allowed') return `allowed (${(p.allowedModels || []).length})`;
  return 'inherit';
}

function renderUsers() {
  const query = (els.userSearch?.value || '').trim().toLowerCase();
  const rows = (state.users || []).filter((u) => {
    const p = u.policy || {};
    return [u.username, u.role, policyLabel(p), p.model || '', (p.allowedModels || []).join(' ')]
      .join(' ').toLowerCase().includes(query);
  });

  els.usersBody.innerHTML = rows.map((u) => {
    const p = u.policy || { mode: 'inherit', model: '', allowedModels: [], allowOwnKey: false };
    const modelText = p.mode === 'forced' ? (p.model || '—')
      : p.mode === 'allowed' ? ((p.allowedModels || []).join(', ') || '—')
      : 'global default';
    return `<tr class="hover:bg-zinc-800/30">
      <td class="px-3 py-2"><div class="text-zinc-100">${escapeHtml(u.username)}</div><div class="text-[10px] text-zinc-500">joined ${escapeHtml(u.createdAt.slice(0, 10))}</div></td>
      <td class="px-3 py-2"><span class="px-1.5 py-0.5 rounded border ${u.role === 'admin' ? 'border-emerald-500/30 text-emerald-400' : 'border-zinc-700 text-zinc-400'}">${escapeHtml(u.role)}</span></td>
      <td class="px-3 py-2 text-zinc-400">${escapeHtml(policyLabel(p))}${p.allowOwnKey ? ' <span class="text-zinc-600">· own key</span>' : ''}</td>
      <td class="px-3 py-2 font-mono text-[11px] text-zinc-300 max-w-[280px] truncate" title="${escapeHtml(modelText)}">${escapeHtml(modelText)}</td>
      <td class="px-3 py-2 text-zinc-400">${u.maxSandboxes || 'Unlimited'}</td>
      <td class="px-3 py-2 text-right whitespace-nowrap">
        <button type="button" class="user-edit text-zinc-300 hover:text-white border border-zinc-700 rounded px-2 py-1 cursor-pointer" data-uid="${escapeHtml(u.id)}">Edit</button>
        <button type="button" class="user-delete text-red-400 hover:text-red-300 border border-red-500/20 rounded px-2 py-1 ml-1 cursor-pointer" data-uid="${escapeHtml(u.id)}">Delete</button>
      </td>
    </tr>`;
  }).join('');

  els.usersEmpty.classList.toggle('hidden', rows.length > 0);
  els.usersBody.querySelectorAll('.user-edit').forEach((btn) => {
    btn.addEventListener('click', () => openEditUser(btn.dataset.uid));
  });
  els.usersBody.querySelectorAll('.user-delete').forEach((btn) => {
    btn.addEventListener('click', () => deleteUserAccount(btn.dataset.uid));
  });
}

function openEditUser(uid) {
  const u = (state.users || []).find((item) => item.id === uid);
  if (!u) return;
  const p = u.policy || { mode: 'inherit', model: '', allowedModels: [], allowOwnKey: false };
  state.editingUser = u;
  renderAdminModelOptions();
  els.editUserTitle.textContent = `Edit ${u.username}`;
  els.editRole.value = u.role;
  els.editMaxSandboxes.value = u.maxSandboxes || 0;
  els.editPolicyMode.value = p.mode || 'inherit';
  els.editModel.value = p.model || '';
  els.editAllowedSearch.value = '';
  renderAllowedModelList(els.editAllowedList, p.allowedModels || []);
  els.editOwnKey.checked = Boolean(p.allowOwnKey);
  els.editPassword.value = '';
  els.editUserError.classList.add('hidden');
  els.editUserModal.showModal();
}

async function saveEditedUser() {
  const u = state.editingUser;
  if (!u) return;
  const policyMode = els.editPolicyMode.value;
  const allowedModels = collectAllowedModelList(els.editAllowedList);
  if (policyMode === 'forced' && !els.editModel.value.trim()) {
    els.editUserError.textContent = 'Choose the model to force for this user.';
    els.editUserError.classList.remove('hidden');
    els.editModel.focus();
    return;
  }
  if (policyMode === 'allowed' && !allowedModels.length) {
    els.editUserError.textContent = 'Select at least one allowed model, or choose another policy mode.';
    els.editUserError.classList.remove('hidden');
    els.editAllowedSearch.focus();
    return;
  }
  try {
    await api(`/api/admin/users/${u.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        role: els.editRole.value,
        maxSandboxes: Number(els.editMaxSandboxes.value),
        password: els.editPassword.value.trim(),
        policy: {
          mode: policyMode,
          model: els.editModel.value.trim(),
          allowedModels,
          allowOwnKey: els.editOwnKey.checked,
        },
      }),
    });
    els.editUserModal.close();
    showToast('User updated');
    await loadUsers();
  } catch (err) {
    els.editUserError.textContent = err.message;
    els.editUserError.classList.remove('hidden');
  }
}

async function deleteUserAccount(uid) {
  if (!confirm('Delete this user? This cannot be undone.')) return;
  try {
    await api(`/api/admin/users/${uid}`, { method: 'DELETE' });
    showToast('User deleted');
    await loadUsers();
  } catch (err) {
    els.adminError.textContent = err.message;
    els.adminError.classList.remove('hidden');
  }
}

async function loadAudit() {
  try {
    const data = await api('/api/admin/audit?limit=200');
    els.auditLog.textContent = (data.entries || []).map((e) =>
      `${e.at} ${e.user} ${e.action} ${e.target} [${e.status}]`
    ).join('\n') || 'No audit entries yet.';
  } catch (err) {
    els.auditLog.textContent = err.message;
  }
}

async function loadGlobalModel() {
  try {
    const data = await api('/api/admin/settings');
    const g = data.globalModel || {};
    els.globalProvider.value = g.provider || '';
    els.globalBaseUrl.value = g.baseUrl || '';
    els.globalModelName.value = g.model || '';
    $('modelFallbackEnabled').checked = Boolean(data.modelFallback?.enabled);
    $('modelFallbackModels').value = (data.modelFallback?.models || []).join('\n');
    const limit = data.sessionLimit || {};
    els.limitEnabled.checked = Boolean(limit.enabled);
    els.autoStopEnabled.checked = limit.autoStop !== false;
    els.limitPerUser.value = limit.maxPerUser || 10;
    els.limitGlobal.value = limit.maxGlobal || 50;
    els.idleMinutes.value = limit.idleMinutes || 30;
    const sandboxTools = data.sandboxTools || {};
    els.sandboxToolsEnabled.checked = Boolean(sandboxTools.enabled);
    els.sandboxNetworkEnabled.checked = Boolean(sandboxTools.network);
    els.sandboxRuntimeEnabled.checked = data.sandboxRuntime === 'gvisor';
    els.sandboxImage.value = data.sandboxImage || 'reva-sandbox:latest';
    const egress = data.egress || {};
    els.egressEnabled.checked = egress.enabled !== false;
    els.egressAllowlist.value = (egress.allowlist || []).join('\n');
  } catch (err) {
    els.adminError.textContent = err.message;
    els.adminError.classList.remove('hidden');
  }
}

async function loadAiModels() {
  try {
    const [serversData, modelsData] = await Promise.all([
      api('/api/admin/ai-servers'),
      api('/api/admin/models'),
    ]);
    state.aiServers = Array.isArray(serversData.servers) ? serversData.servers : [];
    state.storedModels = Array.isArray(modelsData.models) ? modelsData.models : [];
    const serverIds = new Set(state.aiServers.map((server) => server.id));
    for (const id of [...state.expandedAiProviders]) {
      if (!serverIds.has(id)) state.expandedAiProviders.delete(id);
    }
    if (!state.aiProvidersInitialized && state.aiServers.length) {
      const active = state.aiServers.find((server) => server.active);
      if (active) state.expandedAiProviders.add(active.id);
      state.aiProvidersInitialized = true;
    }
    renderAdminModelOptions();
    els.aiServerError.classList.add('hidden');
    renderAiWorkspace();
  } catch (err) {
    els.aiServerError.textContent = err.message;
    els.aiServerError.classList.remove('hidden');
  }
}

function providerNotice(card, message, tone = 'info') {
  if (!card) return;
  const notice = card.querySelector('.ai-provider-message');
  if (!notice) return;
  notice.textContent = message;
  notice.hidden = false;
  notice.className = `ai-provider-message${tone === 'error' ? ' is-error' : tone === 'success' ? ' is-success' : ''}`;
}

function applyAiProviderOpen(card, open) {
  if (!card) return;
  card.classList.toggle('is-open', open);
  const toggle = card.querySelector('.ai-provider-toggle');
  if (toggle) toggle.setAttribute('aria-expanded', String(open));
  const body = card.querySelector('.ai-provider-body');
  if (body) body.toggleAttribute('inert', !open);
}

function toggleAiProvider(id) {
  const card = [...els.aiProvidersList.querySelectorAll('.ai-provider-card')].find((el) => el.dataset.serverId === id);
  if (!card) return;
  const open = !state.expandedAiProviders.has(id);
  if (open) state.expandedAiProviders.add(id);
  else state.expandedAiProviders.delete(id);
  applyAiProviderOpen(card, open);
}

function renderAiWorkspace() {
  const servers = state.aiServers || [];
  const catalog = state.storedModels || [];
  els.aiProvidersEmpty.classList.toggle('hidden', servers.length > 0);
  if (!servers.length) {
    els.aiProvidersList.innerHTML = '';
    return;
  }
  const chevron = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>';
  els.aiProvidersList.innerHTML = servers.map((s, index) => {
    const models = catalog.filter((entry) => entry.serverId === s.id);
    const isOpen = state.expandedAiProviders.has(s.id);
    const bodyId = `ai-provider-body-${index}`;
    const mark = (s.name || s.provider || '?').trim().charAt(0).toUpperCase() || '?';
    const modelRows = models.length ? models.map((entry) => {
      const isDefault = s.defaultModel === entry.model;
      return `<div class="ai-model-row" data-model-id="${escapeHtml(entry.id)}">
        <div class="min-w-0">
          <span class="ai-model-id">${escapeHtml(entry.model)}</span>
          ${entry.name ? `<span class="ai-model-name">${escapeHtml(entry.name)}</span>` : ''}
          ${isDefault ? '<span class="ai-badge ai-badge--active ml-1">default</span>' : ''}
        </div>
        ${entry.enabled ? '' : '<span class="ai-model-state">Disabled</span>'}
        <div class="ai-model-actions">
          <button type="button" class="model-edit" data-id="${escapeHtml(entry.id)}" title="Edit model">Edit</button>
          <button type="button" class="model-delete" data-id="${escapeHtml(entry.id)}" title="Delete model">Delete</button>
        </div>
      </div>`;
    }).join('') : '<div class="ai-provider-empty">No models yet. Use Detect models to fetch them or add one manually.</div>';
    return `<section class="ai-provider-card${s.active ? ' is-active' : ''}${isOpen ? ' is-open' : ''}" data-server-id="${escapeHtml(s.id)}">
      <button type="button" class="ai-provider-toggle" id="ai-provider-toggle-${index}" data-server-id="${escapeHtml(s.id)}" aria-expanded="${isOpen ? 'true' : 'false'}" aria-controls="${bodyId}">
        <span class="ai-provider-mark" aria-hidden="true">${escapeHtml(mark)}</span>
        <span class="ai-provider-main">
          <span class="ai-provider-title">
            <span class="ai-provider-name">${escapeHtml(s.name)}</span>
            ${s.active ? '<span class="ai-badge ai-badge--active">Active</span>' : ''}
            <span class="ai-badge">${escapeHtml(s.apiMode || s.provider || 'custom')}</span>
          </span>
          <span class="ai-provider-url" title="${escapeHtml(s.baseUrl)}">${escapeHtml(s.baseUrl)}</span>
        </span>
        <span class="ai-provider-side">
          <span class="ai-provider-count">${models.length} model${models.length === 1 ? '' : 's'}</span>
          <span class="ai-provider-chevron">${chevron}</span>
        </span>
      </button>
      <div class="ai-provider-body" id="${bodyId}" role="region" aria-labelledby="ai-provider-toggle-${index}"${isOpen ? '' : ' inert'}>
        <div class="ai-provider-body-inner">
          <div class="ai-provider-body-pad">
            <div class="ai-provider-message" role="status" hidden></div>
            <div class="ai-model-list">${modelRows}</div>
            <div class="ai-provider-foot">
              <button type="button" class="ai-add-model" data-server-id="${escapeHtml(s.id)}">+ Add model</button>
              <div class="ai-provider-actions">
                <button type="button" class="ai-detect" data-id="${escapeHtml(s.id)}" title="Fetch the model list from this provider">Detect models</button>
                <button type="button" class="ai-test" data-id="${escapeHtml(s.id)}">Test</button>
                ${s.active ? '' : `<button type="button" class="ai-activate" data-id="${escapeHtml(s.id)}">Activate</button>`}
                <button type="button" class="ai-edit" data-id="${escapeHtml(s.id)}">Edit</button>
                <button type="button" class="ai-delete" data-id="${escapeHtml(s.id)}">Delete</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>`;
  }).join('');

  const root = els.aiProvidersList;
  root.querySelectorAll('.ai-provider-toggle').forEach((btn) => btn.addEventListener('click', () => toggleAiProvider(btn.dataset.serverId)));
  root.querySelectorAll('.ai-edit').forEach((b) => b.addEventListener('click', () => openAiServer(b.dataset.id)));
  root.querySelectorAll('.ai-activate').forEach((b) => b.addEventListener('click', () => activateAiServer(b.dataset.id)));
  root.querySelectorAll('.ai-delete').forEach((b) => b.addEventListener('click', () => deleteAiServer(b.dataset.id)));
  root.querySelectorAll('.ai-test').forEach((b) => b.addEventListener('click', () => testAiServer(b.dataset.id)));
  root.querySelectorAll('.ai-detect').forEach((b) => b.addEventListener('click', () => detectProviderModels(b.dataset.id, b)));
  root.querySelectorAll('.ai-add-model').forEach((b) => b.addEventListener('click', () => openStoredModel(null, b.dataset.serverId)));
  root.querySelectorAll('.model-edit').forEach((btn) => btn.addEventListener('click', () => openStoredModel(btn.dataset.id)));
  root.querySelectorAll('.model-delete').forEach((btn) => btn.addEventListener('click', () => deleteStoredModel(btn.dataset.id)));
}

async function detectProviderModels(id, button) {
  const server = (state.aiServers || []).find((item) => item.id === id);
  const card = button.closest('.ai-provider-card');
  button.disabled = true;
  button.textContent = 'Detecting…';
  providerNotice(card, 'Requesting the model list from the provider…');
  try {
    const data = await api(`/api/admin/ai-servers/${encodeURIComponent(id)}/detect-models`, { method: 'POST', body: '{}' });
    const count = Array.isArray(data.models) ? data.models.length : 0;
    const added = Number(data.added) || 0;
    state.expandedAiProviders.add(id);
    await Promise.all([loadAiModels(), loadModelConfig()]);
    const refreshed = [...els.aiProvidersList.querySelectorAll('.ai-provider-card')].find((el) => el.dataset.serverId === id);
    const message = count
      ? `Detected ${count} model${count === 1 ? '' : 's'}${added ? ` · added ${added} new` : ' · all already listed'}.`
      : 'The provider returned no models. Add one manually.';
    providerNotice(refreshed, message, count && added ? 'success' : 'info');
    showToast(`${server?.name || 'Provider'}: ${message}`);
  } catch (err) {
    button.disabled = false;
    button.textContent = 'Detect models';
    providerNotice(card, err.message, 'error');
    showToast(err.message);
  }
}

function setAiDetectStatus(message = '', tone = '') {
  const box = els.aiDetectStatus;
  if (!box) return;
  if (!message) {
    box.hidden = true;
    box.className = 'hidden text-[11px] rounded-md px-2.5 py-1.5 border';
    box.textContent = '';
    return;
  }
  box.hidden = false;
  box.textContent = message;
  const toneClass = tone === 'error'
    ? 'border-red-500/30 bg-red-500/10 text-red-300'
    : tone === 'success'
      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
      : 'border-zinc-700 bg-zinc-950/60 text-zinc-400';
  box.className = `text-[11px] rounded-md px-2.5 py-1.5 border ${toneClass}`;
}

function openAiServer(id) {
  const s = (state.aiServers || []).find((item) => item.id === id);
  state.editingAiServer = s || null;
  els.aiServerTitle.textContent = s ? `Edit ${s.name}` : 'Add AI provider';
  els.aiName.value = s?.name || '';
  els.aiProvider.value = s?.provider || '';
  els.aiApiMode.value = apiTypeOption(s?.apiMode);
  els.aiBaseUrl.value = s?.baseUrl || '';
  updateProviderPlaceholder(els.aiApiMode, els.aiBaseUrl, 'https://provider.example/v1');
  els.aiApiKey.value = '';
  els.aiModels.value = (s?.models || []).join('\n');
  els.aiDefaultModel.value = s?.defaultModel || '';
  els.aiActive.checked = Boolean(s?.active);
  els.aiServerFormError.classList.add('hidden');
  setAiDetectStatus('');
  els.aiServerModal.showModal();
}

async function detectModelsInModal() {
  const editing = state.editingAiServer;
  const baseUrl = providerBaseUrl(els.aiBaseUrl, els.aiApiMode);
  const apiKey = els.aiApiKey.value.trim();
  if (!baseUrl) {
    setAiDetectStatus('Enter the provider Base URL first.', 'error');
    return;
  }
  const payload = {
    provider: els.aiProvider.value.trim() || editing?.provider || 'custom',
    apiMode: els.aiApiMode.value.trim(),
    baseUrl,
    apiKey,
    model: els.aiDefaultModel.value.trim() || editing?.defaultModel || '',
  };
  if (editing?.id) payload.serverId = editing.id;
  const button = els.aiDetectModelsBtn;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Detecting…';
  setAiDetectStatus('Requesting the model list from the provider…');
  try {
    const data = await api('/api/llm/models', { method: 'POST', body: JSON.stringify(payload) });
    const detected = [...new Set((data.models || [])
      .map((item) => typeof item === 'string' ? item : item?.id || item?.model || item?.name)
      .filter(Boolean))];
    const existing = els.aiModels.value.split(/[,\n]/).map((item) => item.trim()).filter(Boolean);
    const merged = [...new Set([...existing, ...detected])];
    els.aiModels.value = merged.join('\n');
    const currentDefault = els.aiDefaultModel.value.trim();
    // A provider rename or retirement leaves a dead default behind; select the
    // first detected model so saving the provider repairs it.
    if (detected.length && (!currentDefault || !detected.includes(currentDefault))) {
      els.aiDefaultModel.value = detected[0];
    }
    const added = merged.length - existing.length;
    setAiDetectStatus(
      detected.length
        ? `Detected ${detected.length} model${detected.length === 1 ? '' : 's'}${added ? ` · added ${added} new` : ' · all already listed'}. Save the provider to apply.`
        : 'The provider returned no models. Enter a model ID manually.',
      detected.length ? (added ? 'success' : 'info') : 'info'
    );
  } catch (err) {
    setAiDetectStatus(err.message, 'error');
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

async function saveAiServer() {
  const body = {
    name: els.aiName.value.trim(),
    provider: els.aiProvider.value.trim() || 'custom',
    apiMode: els.aiApiMode.value.trim(),
    baseUrl: providerBaseUrl(els.aiBaseUrl, els.aiApiMode),
    apiKey: els.aiApiKey.value,
    models: els.aiModels.value.split(/[,\n]/).map((m) => m.trim()).filter(Boolean),
    defaultModel: els.aiDefaultModel.value.trim(),
    active: els.aiActive.checked,
  };
  const editing = state.editingAiServer;
  try {
    const resp = await api(
      editing ? `/api/admin/ai-servers/${editing.id}` : '/api/admin/ai-servers',
      { method: editing ? 'PATCH' : 'POST', body: JSON.stringify(body) }
    );
    els.aiServerModal.close();
    showToast(editing ? 'AI server updated' : 'AI server added');
    if (resp?.server?.id) state.expandedAiProviders.add(resp.server.id);
    await loadAiModels();
    await loadModelConfig();
  } catch (err) {
    els.aiServerFormError.textContent = err.message;
    els.aiServerFormError.classList.remove('hidden');
  }
}

async function deleteAiServer(id) {
  if (!confirm('Delete this AI server?')) return;
  try {
    await api(`/api/admin/ai-servers/${id}`, { method: 'DELETE' });
    showToast('AI server deleted');
    await loadAiModels();
    await loadModelConfig();
  } catch (err) {
    els.aiServerError.textContent = err.message;
    els.aiServerError.classList.remove('hidden');
  }
}

async function activateAiServer(id) {
  try {
    await api(`/api/admin/ai-servers/${id}/activate`, { method: 'POST' });
    clearLocalModelOverride();
    showToast('Active AI server changed');
    await loadAiModels();
    await loadModelConfig();
  } catch (err) {
    els.aiServerError.textContent = err.message;
    els.aiServerError.classList.remove('hidden');
  }
}

async function testAiServer(id) {
  const server = (state.aiServers || []).find((s) => s.id === id);
  showToast(`Testing ${server?.name || 'AI server'}...`);
  try {
    const data = await api('/api/llm/test', {
      method: 'POST',
      body: JSON.stringify({ serverId: id }),
    });
    showToast(`${server?.name}: connected to ${data.model}`);
  } catch (err) {
    showToast(`${server?.name}: ${err.message}`);
  }
}

async function loadStoredModels() {
  await loadAiModels();
}

function openStoredModel(id = null, presetServerId = '') {
  const entry = id ? (state.storedModels || []).find((model) => model.id === id) : null;
  state.editingStoredModel = entry || null;
  els.modelStorageTitle.textContent = entry ? `Edit ${entry.model}` : 'Add model';
  els.modelStorageFormError.classList.add('hidden');
  els.storageModel.value = entry?.model || '';
  els.storageName.value = entry?.name || '';
  els.storageEnabled.checked = entry ? entry.enabled !== false : true;
  const servers = state.aiServers || [];
  const selectedServerId = entry?.serverId || presetServerId;
  els.storageServer.innerHTML = servers.map((server) =>
    `<option value="${escapeHtml(server.id)}" ${server.id === selectedServerId ? 'selected' : ''}>${escapeHtml(server.name)}</option>`
  ).join('');
  if (!servers.length) {
    els.modelStorageFormError.textContent = 'Add an AI provider first.';
    els.modelStorageFormError.classList.remove('hidden');
    return;
  }
  els.modelStorageModal.showModal();
}

async function saveStoredModel() {
  const model = els.storageModel.value.trim();
  const name = els.storageName.value.trim();
  const serverId = els.storageServer.value;
  const enabled = els.storageEnabled.checked;
  if (!model) { showToast('Enter the exact model ID.'); return; }
  if (!serverId) { showToast('Choose an AI server.'); return; }
  const editing = state.editingStoredModel;
  try {
    let saved;
    if (editing) {
      saved = await api(`/api/admin/models/${encodeURIComponent(editing.id)}`, {
        method: 'PATCH', body: JSON.stringify({ model, name, serverId, enabled }),
      });
    } else {
      saved = await api('/api/admin/models', {
        method: 'POST', body: JSON.stringify({ model, name, serverId, enabled }),
      });
    }
    state.expandedAiProviders.add(saved?.model?.serverId || serverId);
    els.modelStorageModal.close();
    showToast(editing ? 'Model updated' : 'Model added');
    await Promise.all([loadAiModels(), loadModelConfig()]);
  } catch (err) {
    els.modelStorageFormError.textContent = err.message;
    els.modelStorageFormError.classList.remove('hidden');
  }
}

async function deleteStoredModel(id) {
  const entry = (state.storedModels || []).find((model) => model.id === id);
  if (!entry) return;
  if (!confirm(`Delete model ${entry.model} from the storage list?`)) return;
  try {
    await api(`/api/admin/models/${encodeURIComponent(id)}`, { method: 'DELETE' });
    showToast('Model deleted');
    await Promise.all([loadAiModels(), loadModelConfig()]);
  } catch (err) {
    showToast(err.message);
  }
}

// ---------- events ----------

async function loadApiTokens() {
  const { tokens } = await api('/api/account/tokens');
  els.apiTokenList.replaceChildren();
  if (!tokens.length) {
    const empty = document.createElement('li');
    empty.textContent = 'No API tokens yet.';
    els.apiTokenList.appendChild(empty);
  }
  for (const token of tokens) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    const expired = Date.parse(token.expiresAt) <= Date.now();
    label.textContent = `${token.name} · ${expired ? 'Expired' : 'Expires'} ${new Date(token.expiresAt).toLocaleDateString()}`;
    const revoke = document.createElement('button');
    revoke.type = 'button';
    revoke.textContent = 'Revoke';
    revoke.setAttribute('aria-label', `Revoke token ${token.name}`);
    revoke.addEventListener('click', async () => {
      revoke.disabled = true;
      try {
        await api(`/api/account/tokens/${encodeURIComponent(token.id)}`, { method: 'DELETE' });
        els.apiTokenValue.value = '';
        els.apiTokenSecret.classList.add('hidden');
        await loadApiTokens();
      } catch (err) {
        showApiTokenError(err);
      } finally {
        revoke.disabled = false;
      }
    });
    item.append(label, revoke);
    els.apiTokenList.appendChild(item);
  }
}

function showApiTokenError(err) {
  els.apiTokenError.textContent = err.message;
  els.apiTokenError.classList.remove('hidden');
}

els.menuApiTokensBtn.addEventListener('click', async () => {
  closeUserMenu();
  els.apiTokenForm.reset();
  els.apiTokenError.classList.add('hidden');
  els.apiTokenValue.value = '';
  els.apiTokenSecret.classList.add('hidden');
  els.apiTokenList.replaceChildren();
  els.apiTokensModal.showModal();
  try { await loadApiTokens(); } catch (err) { showApiTokenError(err); }
});
els.apiTokensClose.addEventListener('click', () => els.apiTokensModal.close());
els.apiTokensModal.addEventListener('close', () => {
  els.apiTokenValue.value = '';
  els.apiTokenSecret.classList.add('hidden');
});
els.apiTokenForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  els.apiTokenCreate.disabled = true;
  els.apiTokenError.classList.add('hidden');
  try {
    const result = await api('/api/account/tokens', {
      method: 'POST', body: JSON.stringify({ name: els.apiTokenName.value.trim(), expiresInDays: Number(els.apiTokenDays.value) }),
    });
    if (!els.apiTokensModal.open) return;
    els.apiTokenValue.value = result.token;
    els.apiTokenSecret.classList.remove('hidden');
    els.apiTokenValue.focus();
    els.apiTokenValue.select();
    await loadApiTokens();
  } catch (err) {
    showApiTokenError(err);
  } finally {
    els.apiTokenCreate.disabled = false;
  }
});
els.apiTokenCopy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(els.apiTokenValue.value);
    showToast('API token copied');
  } catch {
    els.apiTokenValue.focus();
    els.apiTokenValue.select();
    showToast('Press Ctrl+C or ⌘C to copy the selected token.');
  }
});

els.captchaRefreshBtn.addEventListener('click', () => refreshCaptcha());
els.loginCaptcha.addEventListener('input', () => {
  const upper = els.loginCaptcha.value.toUpperCase();
  if (els.loginCaptcha.value !== upper) {
    const position = els.loginCaptcha.selectionStart;
    els.loginCaptcha.value = upper;
    try { els.loginCaptcha.setSelectionRange(position, position); } catch { /* not focused */ }
  }
});

els.loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.loginError.classList.add('hidden');
  els.loginBtn.disabled = true;
  try {
    await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        username: els.loginUsername.value.trim(),
        password: els.loginPassword.value,
        captchaId: state.captchaId,
        captcha: els.loginCaptcha.value.trim(),
      }),
    });
    els.loginPassword.value = '';
    await init();
  } catch (err) {
    els.loginError.textContent = err.message;
    els.loginError.classList.remove('hidden');
    refreshCaptcha();
  } finally {
    els.loginBtn.disabled = false;
  }
});

function closeUserMenu() {
  els.userMenu.classList.add('hidden');
}

els.notifBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleNotifications();
});
els.notifDismissAll.addEventListener('click', () => {
  for (const item of currentNotifications()) dismissNotificationItem(item);
  renderNotifications();
});

els.userMenuBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  closeNotifications();
  els.userMenu.classList.toggle('hidden');
});

document.addEventListener('click', (e) => {
  if (!els.userMenu.contains(e.target) && e.target !== els.userMenuBtn) closeUserMenu();
  if (!els.notifPanel.contains(e.target) && !els.notifBtn.contains(e.target)) closeNotifications();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeUserMenu();
    closeNotifications();
  }
});

els.themeToggleBtn.addEventListener('click', () => {
  const isLight = document.documentElement.classList.contains('light');
  applyTheme(isLight ? 'dark' : 'light');
});
$('menuDeleteSessionBtn').addEventListener('click', () => { closeUserMenu(); els.resetBtn.click(); });
$('menuStopSandboxBtn').addEventListener('click', () => { closeUserMenu(); els.stopBtn.click(); });

function applyTheme(theme) {
  document.documentElement.classList.toggle('light', theme === 'light');
  document.documentElement.classList.toggle('dark', theme !== 'light');
  try {
    localStorage.setItem('reva_theme', theme);
  } catch {}
}

els.menuLogoutBtn.addEventListener('click', async () => {
  closeUserMenu();
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  showLogin();
});

els.dropZone.addEventListener('click', () => els.fileInput.click());
els.filePickBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  els.fileInput.click();
});
els.folderPickBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  els.folderInput.click();
});
els.fileInput.addEventListener('change', (e) => {
  uploadFiles(e.target.files);
  e.target.value = '';
});
els.folderInput.addEventListener('change', (e) => {
  uploadFiles(e.target.files);
  e.target.value = '';
});
els.dropZone.addEventListener('dragover', (e) => { e.preventDefault(); els.dropZone.classList.add('border-zinc-500'); });
els.dropZone.addEventListener('dragleave', () => els.dropZone.classList.remove('border-zinc-500'));
els.dropZone.addEventListener('drop', async (e) => {
  e.preventDefault();
  els.dropZone.classList.remove('border-zinc-500');
  const selection = await collectDrop(e.dataTransfer, {
    folder: (name) => {
      els.uploadError.classList.add('hidden');
      els.uploadStatus.classList.remove('hidden');
      els.uploadStatusText.textContent = `Reading folder “${name}”…`;
      setUploadProgress(0, els.uploadPercent, els.uploadProgressFill, els.uploadProgress);
    },
    count: (n) => { if (n > 1) els.uploadStatusText.textContent = `Reading folder… ${n} files`; },
  });
  els.uploadStatus.classList.add('hidden');
  uploadFiles(selection);
});

els.filePanelAddBtn.addEventListener('click', () => els.addFileInput.click());
els.filePanelFolderBtn.addEventListener('click', () => els.addFolderInput.click());
els.chatAttachBtn.addEventListener('click', () => els.addFileInput.click());
els.filePanel.addEventListener('dragover', (e) => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  els.filePanel.classList.add('drop-target');
});
els.filePanel.addEventListener('dragleave', (e) => {
  if (!els.filePanel.contains(e.relatedTarget)) els.filePanel.classList.remove('drop-target');
});
els.filePanel.addEventListener('drop', async (e) => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  els.filePanel.classList.remove('drop-target');
  const selection = await collectDrop(e.dataTransfer, {
    folder: (name) => {
      els.fileUploadText.textContent = `Reading folder “${name}”…`;
      els.fileUploadStatus.classList.remove('hidden');
    },
    count: (n) => { if (n > 1) els.fileUploadText.textContent = `Reading folder… ${n} files`; },
  });
  els.fileUploadStatus.classList.add('hidden');
  addFilesToSession(selection);
});
els.filePanelList.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-rel-path]');
  if (btn) {
    e.stopPropagation();
    removeSessionFile(btn.dataset.relPath);
  }
});
els.addFileInput.addEventListener('change', (e) => {
  addFilesToSession(e.target.files);
  e.target.value = '';
});
els.addFolderInput.addEventListener('change', (e) => {
  addFilesToSession(e.target.files);
  e.target.value = '';
});

function appendModelDivider(model) {
  const divider = document.createElement('div');
  divider.className = 'model-divider';
  divider.setAttribute('role', 'separator');
  divider.innerHTML = `<span>${escapeHtml(model)}</span>`;
  els.chatMessages.appendChild(divider);
}

function renderChatFromHistory() {
  els.chatMessages.innerHTML = '';
  inspector.clearReferences();
  let previousModel = '';
  state.chatHistory.forEach((msg, idx) => {
    const model = msg.role === 'assistant' ? (msg.model || '') : '';
    if (model && previousModel && model !== previousModel) appendModelDivider(model);
    if (model) previousModel = model;
    appendMessage(
      msg.role === 'user' ? 'user' : 'assistant',
      msg.content,
      msg.toolCalls || [],
      model,
      msg.thinking || null,
      msg.usage || null,
      idx,
      msg.events || [],
      msg
    );
  });
  inspector.refresh();
}

els.chatMessages.addEventListener('click', (e) => {
  const btn = e.target.closest('.msg-edit');
  if (!btn) return;
  if (state.asking) { showToast('Wait for the current answer to finish.'); return; }
  const idx = Number(btn.dataset.idx);
  const entry = state.chatHistory[idx];
  if (!entry || entry.role !== 'user') return;

  const wrap = btn.closest('.msg-enter');
  const body = wrap.querySelector('.msg-body');
  const original = entry.content;
  btn.classList.add('hidden');
  const laterCount = Math.max(0, state.chatHistory.length - idx - 1);
  const laterWarn = laterCount ? ` · replaces ${laterCount} later message${laterCount === 1 ? '' : 's'}` : '';
  body.innerHTML = `<textarea rows="3" class="w-full bg-zinc-950 border border-zinc-700 rounded-md px-2 py-1 text-xs" aria-label="Edit message">${escapeHtml(original)}</textarea>` +
    `<div class="flex flex-wrap items-center gap-2 mt-2"><button type="button" class="msg-save text-xs bg-zinc-100 text-zinc-950 rounded px-2 py-1 cursor-pointer" aria-label="Save and regenerate from here">Save &amp; regenerate</button>` +
    `<button type="button" class="msg-cancel text-xs text-zinc-400 px-2 py-1 cursor-pointer">Cancel</button>` +
    `<span class="text-[10px] text-zinc-500">Ctrl/⌘+Enter to send · Esc to cancel${laterWarn}</span></div>`;

  const textarea = body.querySelector('textarea');
  const saveBtn = body.querySelector('.msg-save');
  const cancel = () => renderChatFromHistory();

  const save = async () => {
    const value = textarea.value.trim();
    if (!value) { showToast('The message cannot be empty.'); return; }
    if (state.asking) return;
    saveBtn.disabled = true;
    textarea.disabled = true;
    const sessionId = state.session.id;
    const token = state.viewToken;
    const action = beginChatAction(sessionId);
    try {
      const llmConfig = state.user.role === 'admin'
        ? llmPayload()
        : state.usePersonalProvider
          ? { usePersonalProvider: true }
          : state.chosenModel ? { model: state.chosenModel } : {};
      const started = await api(`/api/sessions/${sessionId}/edit-question/async`, {
        method: 'POST',
        body: JSON.stringify({ messageIndex: idx, question: value, llmConfig, ...(state.selectedSkills.length ? { selectedSkills: [...state.selectedSkills] } : {}) }),
      });
      if (state.viewToken !== token) return;
      // Show the edited question immediately; the server re-commits it when the
      // answer finishes and the next render refreshes from authoritative history.
      state.chatHistory = [...state.chatHistory.slice(0, idx), { role: 'user', content: value }];
      state.session.chatHistory = state.chatHistory;
      inspector.setSession(state.session, sessionFiles(), state.user.id, true);
      renderChatFromHistory();
      await observeJob(sessionId, started.jobId, appendPending(''));
    } catch (err) {
      if (state.viewToken !== token) return;
      showToast(err.message);
      renderChatFromHistory();
    } finally {
      if (state.viewToken === token && state.chatControl === action && !action.stopRequested) resetChatAction();
    }
  };

  body.querySelector('.msg-cancel').addEventListener('click', cancel);
  saveBtn.addEventListener('click', save);
  textarea.addEventListener('keydown', (ev) => {
    if (ev.isComposing) return;
    if (ev.key === 'Escape') { ev.preventDefault(); cancel(); }
    else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); save(); }
  });
  textarea.focus();
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
});

els.chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (state.asking) void stopChatAnalysis();
  else void askQuestion(els.chatInput.value, { fromComposer: true });
});
els.chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); askQuestion(els.chatInput.value, { fromComposer: true }); }
});
els.chatInput.addEventListener('input', () => { saveChatDraft(); renderChatAction(); });
window.addEventListener('pagehide', saveChatDraft);
if ('ResizeObserver' in window) {
  let lastComposerWidth = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.round(entry.contentRect.width);
    if (width > 0 && width !== lastComposerWidth) {
      lastComposerWidth = width;
      resizeChatInput();
    }
  }).observe(els.chatInput);
}
els.quickPrompts.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip[data-q]');
  if (chip) askQuestion(chip.dataset.q);
});
els.decisionHelpBtn?.addEventListener('click', () => {
  const situation = els.chatInput.value.trim();
  if (!situation) {
    showToast('Describe your situation first, then choose Help me decide.');
    els.chatInput.focus();
    return;
  }
  askQuestion(situation, { decisionMode: true, fromComposer: true });
});

els.resetBtn.addEventListener('click', () => {
  if (state.session) deleteSessionById(state.session.id);
});

els.stopBtn.addEventListener('click', async () => {
  if (!state.session || els.stopBtn.disabled) return;
  els.stopBtn.disabled = true;
  els.stopBtn.textContent = 'Stopping…';
  showToast('Stopping sandbox…');
  try {
    await api(`/api/sessions/${state.session.id}/stop`, { method: 'POST' });
    state.session.stopped = true;
    els.stopBtn.classList.add('hidden');
    showToast('Sandbox stopped — chat is saved');
    await loadSessions();
  } catch (err) {
    showToast(err.message);
  } finally {
    els.stopBtn.disabled = false;
    els.stopBtn.textContent = 'Stop Sandbox';
  }
});

els.newSessionBtn.addEventListener('click', () => exitWorkbench());

els.menuPersonalModelBtn.addEventListener('click', async () => {
  closeUserMenu();
  await openPersonalModelSettings();
});

async function availableModels() {
  const workspaceModels = new Set();
  if (state.user?.role !== 'admin') return { models: state.modelConfig?.allowedModels || [], workspaceModels };
  // Use configured models when a gateway has no live model list.
  try {
    const data = await api('/api/admin/ai-servers');
    const servers = data.servers || [];
    const active = servers.find(server => server.active);
    for (const server of [active, ...servers.filter(server => server !== active)].filter(Boolean)) {
      for (const model of [...(server.models || []), server.defaultModel].filter(Boolean)) workspaceModels.add(model);
    }
    for (const entry of state.modelConfig?.catalogModels || []) workspaceModels.add(entry.model);
    const models = [...new Set([...workspaceModels, state.modelConfig?.model].filter(Boolean))];
    if (models.length) return { models, workspaceModels };
  } catch {
    // fall through to the live endpoint
  }
  try {
    const data = await api('/api/llm/models', {
      method: 'POST',
      body: JSON.stringify(llmPayload()),
    });
    const models = (data.models || []).map((item) => (typeof item === 'string' ? item : item.id || item.name)).filter(Boolean);
    return { models, workspaceModels };
  } catch {
    return { models: [], workspaceModels };
  }
}

async function chooseModel(model, stored) {
  if (state.user?.role === 'admin') {
    if (stored) {
      state.llmConfig.workspaceModel = model;
    } else {
      delete state.llmConfig.workspaceModel;
      state.llmConfig.model = model;
    }
    localStorage.setItem('reva_llm_config', JSON.stringify(state.llmConfig));
  } else {
    state.usePersonalProvider = false;
    localStorage.removeItem(personalProviderStorageKey());
    state.chosenModel = model;
    localStorage.setItem('reva_chosen_model', model);
  }
  await loadModelConfig();
  els.modelModal.close();
  showToast(`Model set to ${model}`);
}

async function clearChosenModel() {
  if (state.user?.role === 'admin') {
    delete state.llmConfig.workspaceModel;
    delete state.llmConfig.model;
    localStorage.setItem('reva_llm_config', JSON.stringify(state.llmConfig));
  } else {
    state.usePersonalProvider = false;
    localStorage.removeItem(personalProviderStorageKey());
    state.chosenModel = '';
    localStorage.removeItem('reva_chosen_model');
  }
  await loadModelConfig();
  els.modelModal.close();
  showToast(state.user?.role === 'admin' ? 'Using the server default model.' : 'Using your account default model.');
}

async function openModelPicker() {
  const isAdmin = state.user?.role === 'admin';
  if (!isAdmin && !state.personalLlm) await loadPersonalLlm();
  els.modelSettingsBtn.classList.remove('hidden');
  els.modelSettingsBtn.textContent = isAdmin ? 'Manage AI models…' : 'My provider…';
  els.modelSearch.value = '';
  els.modelOptions.innerHTML = '<div class="text-xs text-zinc-500">Loading models…</div>';
  if (!els.modelModal.open) els.modelModal.showModal();

  const { models, workspaceModels } = await availableModels();
  const current = state.usePersonalProvider ? '' : els.modelPill.textContent;
  const modelChoices = models.map((model) => `
    <button type="button" class="model-choice w-full text-left text-xs font-mono border rounded-md px-3 py-2 hover:border-zinc-500 cursor-pointer ${
      model === current ? 'text-emerald-400 border-emerald-500/40' : 'text-zinc-300 border-zinc-800'
    }" data-model="${escapeHtml(model)}">${escapeHtml(model)}${model === current ? ' · current' : ''}</button>
  `).join('');
  const hasPersonal = !isAdmin && state.personalLlm?.allowed && state.personalLlm?.configured;
  const personalChoice = !isAdmin
    ? `<button type="button" class="model-choice model-personal w-full text-left text-xs font-mono border rounded-md px-3 py-2 hover:border-zinc-500 cursor-pointer ${
      state.usePersonalProvider ? 'text-emerald-400 border-emerald-500/40' : 'text-zinc-300 border-zinc-800'
    }" ${state.personalLlm?.allowed ? '' : 'disabled'}>${hasPersonal ? `Use my provider · ${escapeHtml(state.personalLlm.provider)} · ${escapeHtml(state.personalLlm.model)}${state.usePersonalProvider ? ' · current' : ''}` : state.modelConfig?.canUseOwnKey ? 'Set up my provider…' : 'Personal provider disabled by account policy'}</button>`
    : '';
  const usingAccountDefault = !isAdmin && !state.usePersonalProvider && !state.chosenModel;
  const defaultChoice = !isAdmin
    ? `<button type="button" class="model-choice model-default w-full text-left text-xs font-mono border rounded-md px-3 py-2 hover:border-zinc-500 cursor-pointer ${usingAccountDefault ? 'text-emerald-400 border-emerald-500/40' : 'text-zinc-300 border-zinc-800'}" data-model="">Use account default${usingAccountDefault ? ` · ${escapeHtml(state.modelConfig?.model || 'current')}` : ''}</button>`
    : '';
  if (isAdmin) {
    els.modelOptions.innerHTML = models.length
      ? `<div class="model-picker-group" role="group" aria-labelledby="modelPickerWorkspaceLabel"><div class="model-picker-label" id="modelPickerWorkspaceLabel">WORKSPACE MODELS</div>${modelChoices}</div>`
      : '<div class="model-picker-group" role="group" aria-label="No models"><div class="text-xs text-amber-400">No models available. Open Manage AI models to add a provider.</div></div>';
  } else {
    const userModelNotice = models.length ? '' : '<div class="text-xs text-zinc-500">No selectable workspace models are assigned to this account.</div>';
    els.modelOptions.innerHTML = [
      `<div class="model-picker-group" role="group" aria-labelledby="modelPickerDefaultLabel"><div class="model-picker-label" id="modelPickerDefaultLabel">ACCOUNT DEFAULT</div>${defaultChoice}</div>`,
      `<div class="model-picker-group" role="group" aria-labelledby="modelPickerAllowedLabel"><div class="model-picker-label" id="modelPickerAllowedLabel">MODELS ALLOWED FOR YOUR ACCOUNT</div>${userModelNotice}${modelChoices}</div>`,
      `<div class="model-picker-group" role="group" aria-labelledby="modelPickerPersonalLabel"><div class="model-picker-label" id="modelPickerPersonalLabel">PERSONAL PROVIDER</div>${personalChoice}</div>`
    ].join('');
  }
  els.modelOptions.querySelectorAll('.model-choice').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.classList.contains('model-personal')) {
        if (hasPersonal) choosePersonalProvider();
        else openPersonalModelSettings();
      } else if (btn.classList.contains('model-default')) {
        await clearChosenModel();
      } else {
        chooseModel(btn.dataset.model, workspaceModels.has(btn.dataset.model));
      }
    });
  });
  filterModelChoices();
}

/** Show only model choices matching the picker search box. */
function filterModelChoices() {
  if (!els.modelSearch || !els.modelOptions) return;
  const named = [...els.modelOptions.querySelectorAll('.model-choice')].filter((button) => button.dataset.model);
  els.modelSearch.classList.toggle('hidden', named.length === 0);
  if (!named.length) return;
  const query = els.modelSearch.value.trim().toLowerCase();
  const groups = [...els.modelOptions.querySelectorAll('.model-picker-group')];
  let visible = 0;
  for (const group of groups) {
    let groupVisible = 0;
    for (const button of group.querySelectorAll('.model-choice')) {
      const special = button.classList.contains('model-default') || button.classList.contains('model-personal');
      const matches = !query || special || button.textContent.toLowerCase().includes(query);
      button.classList.toggle('hidden', !matches);
      if (matches) groupVisible++;
    }
    group.classList.toggle('hidden', groupVisible === 0);
    visible += groupVisible;
  }
  let empty = els.modelOptions.querySelector('.model-search-empty');
  if (!empty) {
    empty = document.createElement('div');
    empty.className = 'model-search-empty hidden text-xs text-zinc-500';
    empty.textContent = 'No models match your search.';
    els.modelOptions.appendChild(empty);
  }
  empty.classList.toggle('hidden', visible > 0);
}

async function choosePersonalProvider() {
  if (!state.personalLlm?.allowed || !state.personalLlm?.configured) return;
  state.usePersonalProvider = true;
  localStorage.setItem(personalProviderStorageKey(), '1');
  await loadModelConfig();
  els.modelModal.close();
  showToast(`Using your ${state.personalLlm.provider || 'custom'} provider (${state.personalLlm.model})`);
}

function personalProviderFormConfig() {
  return {
    provider: els.personalProvider.value.trim() || 'custom',
    apiMode: els.personalApiMode.value.trim(),
    baseUrl: providerBaseUrl(els.personalBaseUrl, els.personalApiMode),
    apiKey: els.personalApiKey.value,
    model: els.personalModel.value.trim(),
    clearApiKey: els.personalClearKey.checked,
  };
}

function showPersonalModelStatus(message, success = false) {
  els.personalModelStatus.textContent = message;
  els.personalModelStatus.className = `text-[11px] rounded-md px-2.5 py-2 border ${success ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400' : 'border-amber-500/30 bg-amber-500/10 text-amber-300'}`;
  els.personalModelStatus.classList.remove('hidden');
}

async function openPersonalModelSettings() {
  els.personalModelError.classList.add('hidden');
  els.personalModelStatus.classList.add('hidden');
  els.personalModelChoices.classList.add('hidden');
  if (state.user?.role !== 'admin') await loadPersonalLlm();
  // An expired session triggers showLogin() inside api(); never paint a dead
  // disabled provider dialog over the sign-in screen.
  if (!state.user) return;
  const profile = state.personalLlm || {};
  const canUse = Boolean(profile.allowed);
  els.personalModelPermission.textContent = canUse
    ? 'This provider is private to your account. Its API key is stored on the server and never sent back to the browser.'
    : 'Personal providers are disabled for this account. Ask an administrator to enable “Allow this user to use their own API key/endpoint.”';
  for (const input of [els.personalProvider, els.personalApiMode, els.personalBaseUrl, els.personalApiKey, els.personalClearKey, els.personalModel, els.personalLoadModels, els.personalTestModel, $('personalSaveModel')]) {
    input.disabled = !canUse;
  }
  els.personalProvider.value = profile.provider || 'custom';
  els.personalApiMode.value = apiTypeOption(profile.apiMode);
  els.personalBaseUrl.value = profile.baseUrl || '';
  updateProviderPlaceholder(els.personalApiMode, els.personalBaseUrl, 'https://provider.example/v1');
  els.personalApiKey.value = '';
  els.personalKeyHint.textContent = profile.hasKey ? ' · leave blank to keep for this URL' : '';
  els.personalClearKey.checked = false;
  els.personalModel.value = profile.model || '';
  if (!els.personalModelModal.open) els.personalModelModal.showModal();
}

async function probePersonalModel(kind) {
  if (!state.personalLlm?.allowed) return;
  const button = kind === 'models' ? els.personalLoadModels : els.personalTestModel;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = kind === 'models' ? 'Loading…' : 'Testing…';
  els.personalModelError.classList.add('hidden');
  els.personalModelStatus.classList.add('hidden');
  try {
    const data = await api(`/api/account/llm/${kind === 'models' ? 'models' : 'test'}`, {
      method: 'POST', body: JSON.stringify(personalProviderFormConfig()),
    });
    if (kind === 'models') {
      const models = [...new Set((data.models || []).map(item => typeof item === 'string' ? item : item?.id || item?.name).filter(Boolean))];
      els.personalModelChoices.replaceChildren(new Option('Choose a model', ''));
      for (const model of models) {
        const option = document.createElement('option');
        option.value = model;
        option.textContent = model;
        els.personalModelChoices.append(option);
      }
      els.personalModelChoices.classList.toggle('hidden', !models.length);
      els.personalModelChoices.value = models.includes(els.personalModel.value) ? els.personalModel.value : '';
      els.personalModelChoices.onchange = () => {
        if (els.personalModelChoices.value) els.personalModel.value = els.personalModelChoices.value;
      };
      showPersonalModelStatus(models.length ? `Loaded ${models.length} model${models.length === 1 ? '' : 's'}. Choose one or enter a model ID.` : 'The provider returned no models. Enter a model ID manually.', Boolean(models.length));
    } else {
      showPersonalModelStatus(`Connected to ${data.model}: ${data.reply}`, true);
    }
  } catch (err) {
    els.personalModelError.textContent = err.message;
    els.personalModelError.classList.remove('hidden');
  } finally {
    button.disabled = !state.personalLlm?.allowed;
    button.textContent = label;
  }
}

els.modelPill.addEventListener('click', openModelPicker);
els.chatModelBtn.addEventListener('click', openModelPicker);
els.modelClearBtn.addEventListener('click', clearChosenModel);
els.modelSettingsBtn.addEventListener('click', () => {
  els.modelModal.close();
  if (state.user?.role === 'admin') openAdminModal('models');
  else openPersonalModelSettings();
});
els.modelModalClose.addEventListener('click', () => els.modelModal.close());
els.modelSearch.addEventListener('input', filterModelChoices);
els.personalModelClose.addEventListener('click', () => els.personalModelModal.close());
els.personalLoadModels.addEventListener('click', () => probePersonalModel('models'));
els.personalTestModel.addEventListener('click', () => probePersonalModel('test'));
els.personalModelForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!state.personalLlm?.allowed) return;
  els.personalModelError.classList.add('hidden');
  try {
    const { profile } = await api('/api/account/llm', {
      method: 'PUT', body: JSON.stringify(personalProviderFormConfig()),
    });
    state.personalLlm = { ...profile, allowed: true };
    state.usePersonalProvider = true;
    state.chosenModel = '';
    localStorage.removeItem('reva_chosen_model');
    localStorage.setItem(personalProviderStorageKey(), '1');
    els.personalModelModal.close();
    await loadModelConfig();
    showToast('Personal provider saved and selected');
  } catch (err) {
    els.personalModelError.textContent = err.message;
    els.personalModelError.classList.remove('hidden');
  }
});

// ---------- admin: agent skills ----------

function showSkillsError(message = '') {
  els.adminSkillsError.textContent = message;
  els.adminSkillsError.classList.toggle('hidden', !message);
}

function showSkillFormError(message = '') {
  els.skillFormError.textContent = message;
  els.skillFormError.classList.toggle('hidden', !message);
}

function skillAgentName(id) {
  return state.skillAgents.find((agent) => agent.id === id)?.name || id;
}

function renderSkillAgentChoices(selected = null) {
  const current = new Set([...els.skillAgentChecks.querySelectorAll('input:checked')].map((input) => input.value));
  const chosen = selected ? new Set(selected) : current;
  const agents = state.skillAgents.length ? state.skillAgents : [{ id: 'chat', name: 'REVA chat analyst', description: '' }];
  els.skillAgentChecks.innerHTML = agents.map((agent) => {
    const checked = chosen.size ? chosen.has(agent.id) : agent.id === 'chat';
    return `<label class="flex items-center gap-1.5 cursor-pointer" title="${escapeHtml(agent.description || '')}"><input type="checkbox" class="skill-agent-check accent-zinc-300" value="${escapeHtml(agent.id)}"${checked ? ' checked' : ''} /> ${escapeHtml(agent.name)}</label>`;
  }).join('');
}

function resetSkillForm() {
  state.editingSkillId = null;
  els.skillName.value = '';
  els.skillDescription.value = '';
  els.skillInstructions.value = '';
  els.skillEnabled.checked = true;
  renderSkillAgentChoices(['chat']);
  els.skillSubmitBtn.textContent = 'Add skill';
  if (els.skillModalTitle) els.skillModalTitle.textContent = 'Add skill';
  els.skillCancelEditBtn.classList.add('hidden');
  showSkillsError('');
  showSkillFormError('');
}

function openAddSkill() {
  resetSkillForm();
  if (!els.skillModal.open) els.skillModal.showModal();
  els.skillName.focus();
}

function openEditSkill(skill) {
  state.editingSkillId = skill.id;
  showSkillsError('');
  showSkillFormError('');
  els.skillName.value = skill.name;
  els.skillDescription.value = skill.description || '';
  els.skillInstructions.value = skill.instructions;
  els.skillEnabled.checked = skill.enabled;
  renderSkillAgentChoices(skill.agents || []);
  els.skillSubmitBtn.textContent = 'Save changes';
  if (els.skillModalTitle) els.skillModalTitle.textContent = `Edit ${skill.name}`;
  els.skillCancelEditBtn.classList.remove('hidden');
  if (!els.skillModal.open) els.skillModal.showModal();
  els.skillName.focus();
}

function closeSkillModal() {
  if (els.skillModal.open) els.skillModal.close();
  resetSkillForm();
}

function filteredSkills() {
  const query = (els.skillSearch?.value || '').trim().toLowerCase();
  if (!query) return state.skills;
  return state.skills.filter((skill) => skill.name.toLowerCase().includes(query)
    || (skill.description || '').toLowerCase().includes(query)
    || (skill.agents || []).some((id) => id.toLowerCase().includes(query) || skillAgentName(id).toLowerCase().includes(query)));
}

function renderSkills() {
  const skills = filteredSkills();
  const total = state.skills.length;
  els.adminSkillsList.innerHTML = '';
  els.adminSkillsEmpty.classList.toggle('hidden', skills.length > 0);
  els.adminSkillsEmpty.textContent = total && !skills.length
    ? 'No skills match your search.'
    : 'No skills yet. Add one and assign it to an agent.';
  els.adminSkillsCount.textContent = total ? `${skills.length} of ${total} shown` : '';
  for (const skill of skills) {
    const row = document.createElement('tr');
    row.dataset.skillId = skill.id;
    const badges = (skill.agents || [])
      .map((id) => `<span class="inline-flex items-center rounded bg-zinc-800 text-zinc-300 text-[10px] px-1.5 py-0.5">${escapeHtml(skillAgentName(id))}</span>`)
      .join(' ');
    row.innerHTML = `
      <td class="px-3 py-2 align-top"><div class="text-xs text-zinc-100">${escapeHtml(skill.name)}</div></td>
      <td class="px-3 py-2 align-top text-zinc-400" style="max-width:18rem"><div class="truncate" title="${escapeHtml(skill.description || '')}">${skill.description ? escapeHtml(skill.description) : '—'}</div></td>
      <td class="px-3 py-2 align-top"><div class="flex flex-wrap gap-1">${badges || '<span class="text-zinc-600">—</span>'}</div></td>
      <td class="px-3 py-2 align-top"><span class="${skill.enabled ? 'text-emerald-400' : 'text-zinc-500'}">${skill.enabled ? 'Enabled' : 'Disabled'}</span></td>
      <td class="px-3 py-2 align-top text-right whitespace-nowrap">
        <button type="button" class="skill-toggle text-[11px] text-zinc-300 bg-zinc-800 rounded px-2 py-1 cursor-pointer">${skill.enabled ? 'Disable' : 'Enable'}</button>
        <button type="button" class="skill-edit text-[11px] text-zinc-300 bg-zinc-800 rounded px-2 py-1 ml-1 cursor-pointer">Edit</button>
        <button type="button" class="skill-delete text-[11px] text-red-400 bg-zinc-800 rounded px-2 py-1 ml-1 cursor-pointer">Delete</button>
      </td>`;
    row.querySelector('.skill-toggle').addEventListener('click', async () => {
      try {
        await api(`/api/admin/skills/${encodeURIComponent(skill.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ enabled: !skill.enabled }),
        });
        await loadSkills();
        showToast(skill.enabled ? 'Skill disabled' : 'Skill enabled');
      } catch (err) {
        showSkillsError(err.message);
      }
    });
    row.querySelector('.skill-edit').addEventListener('click', () => openEditSkill(skill));
    row.querySelector('.skill-delete').addEventListener('click', async () => {
      if (!window.confirm(`Delete the skill "${skill.name}"?`)) return;
      try {
        await api(`/api/admin/skills/${encodeURIComponent(skill.id)}`, { method: 'DELETE' });
        if (state.editingSkillId === skill.id) closeSkillModal();
        await loadSkills();
        showToast('Skill deleted');
      } catch (err) {
        showSkillsError(err.message);
      }
    });
    els.adminSkillsList.appendChild(row);
  }
}

async function loadSkills() {
  try {
    const data = await api('/api/admin/skills');
    state.skills = data.skills || [];
    state.skillAgents = data.agents || [];
    renderSkillAgentChoices();
    renderSkills();
    showSkillsError('');
  } catch (err) {
    showSkillsError(err.message);
  }
}

let skillPresets = [];
async function loadSkillPresets() {
  try {
    const data = await api('/api/admin/skill-presets');
    skillPresets = data.presets || [];
  } catch {
    skillPresets = [];
  }
  els.skillPresets.innerHTML = '<option value="">Choose a preset…</option>';
  const groups = new Map();
  for (const preset of skillPresets) {
    const label = preset.starter ? 'Starter skills (seeded)' : (preset.category || 'More fields');
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(preset);
  }
  for (const [label, presets] of groups) {
    const group = document.createElement('optgroup');
    group.label = label;
    for (const preset of presets) {
      const option = document.createElement('option');
      option.value = preset.key;
      option.textContent = preset.name;
      option.title = preset.description || preset.name;
      group.appendChild(option);
    }
    els.skillPresets.appendChild(group);
  }
}

els.skillPresets.addEventListener('change', () => {
  const preset = skillPresets.find((item) => item.key === els.skillPresets.value);
  if (!preset) return;
  if (!els.skillModal.open) els.skillModal.showModal();
  resetSkillForm();
  els.skillName.value = preset.name;
  els.skillDescription.value = preset.description || '';
  els.skillInstructions.value = preset.instructions;
  els.skillEnabled.checked = true;
  renderSkillAgentChoices(preset.agents || ['chat']);
  els.skillSubmitBtn.textContent = 'Add skill';
  if (els.skillModalTitle) els.skillModalTitle.textContent = 'Add skill';
  els.skillCancelEditBtn.classList.add('hidden');
  showSkillsError('');
  showToast('Preset loaded — review it and click Add skill.');
  els.skillPresets.value = '';
  els.skillName.focus();
});

els.adminSkillForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  showSkillFormError('');
  const agents = [...els.skillAgentChecks.querySelectorAll('input:checked')].map((input) => input.value);
  if (!agents.length) {
    showSkillFormError('Choose at least one agent for this skill.');
    return;
  }
  const payload = {
    name: els.skillName.value,
    description: els.skillDescription.value,
    instructions: els.skillInstructions.value,
    agents,
    enabled: els.skillEnabled.checked,
  };
  const editingId = state.editingSkillId;
  try {
    if (editingId) {
      await api(`/api/admin/skills/${encodeURIComponent(editingId)}`, { method: 'PATCH', body: JSON.stringify(payload) });
    } else {
      await api('/api/admin/skills', { method: 'POST', body: JSON.stringify(payload) });
    }
    closeSkillModal();
    await loadSkills();
    showToast(editingId ? 'Skill updated' : 'Skill added');
  } catch (err) {
    showSkillFormError(err.message);
  }
});

els.skillCancelEditBtn.addEventListener('click', closeSkillModal);
els.skillModalClose.addEventListener('click', closeSkillModal);
els.openAddSkillBtn.addEventListener('click', openAddSkill);
els.skillSearch.addEventListener('input', renderSkills);
els.skillModal.addEventListener('cancel', (event) => {
  event.preventDefault();
  closeSkillModal();
});

// ---------- optional MCP registry ----------

async function loadMcpServers() {
  try {
    const data = await api('/api/admin/mcp-servers');
    renderMcpServers(data.servers || []);
  } catch (err) {
    const box = $('adminMcpError');
    box.textContent = err.message;
    box.classList.remove('hidden');
  }
}

function renderMcpServers(servers) {
  const list = $('adminMcpList');
  list.innerHTML = '';
  if (!servers.length) {
    list.innerHTML = '<div class="text-xs text-zinc-500">No optional MCP servers configured.</div>';
    return;
  }
  for (const server of servers) {
    const row = document.createElement('div');
    row.className = 'border border-zinc-800 rounded-lg p-3 space-y-2';
    row.innerHTML = `
      <div class="flex items-center gap-2 flex-wrap">
        <div class="min-w-0 flex-1">
          <div class="text-xs text-zinc-200">${escapeHtml(server.name)} ${server.enabled ? '<span class="text-emerald-400">· enabled</span>' : '<span class="text-zinc-500">· disabled</span>'}</div>
          <div class="text-[11px] font-mono text-zinc-500 truncate">${escapeHtml(server.image)} — ${escapeHtml(server.command)}</div>
        </div>
        <span class="text-[10px] text-zinc-600">${escapeHtml(server.memory || '512m')}${server.network ? ' · network' : ''}</span>
      </div>
      <div class="flex gap-1.5">
        <button type="button" class="mcp-toggle text-[11px] text-zinc-300 bg-zinc-800 rounded px-2 py-1 cursor-pointer" data-id="${escapeHtml(server.id)}">${server.enabled ? 'Disable' : 'Enable'}</button>
        <button type="button" class="mcp-pull text-[11px] text-zinc-300 bg-zinc-800 rounded px-2 py-1 cursor-pointer" data-id="${escapeHtml(server.id)}">Pull image</button>
        <button type="button" class="mcp-test text-[11px] text-zinc-300 bg-zinc-800 rounded px-2 py-1 cursor-pointer" data-id="${escapeHtml(server.id)}">Test</button>
        <button type="button" class="mcp-delete text-[11px] text-red-400 bg-zinc-800 rounded px-2 py-1 cursor-pointer" data-id="${escapeHtml(server.id)}">Delete</button>
      </div>`;
    list.appendChild(row);
  }

  list.querySelectorAll('.mcp-toggle').forEach((btn) => btn.addEventListener('click', async () => {
    const server = servers.find((s) => s.id === btn.dataset.id);
    await api(`/api/admin/mcp-servers/${encodeURIComponent(server.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: !server.enabled }),
    });
    await loadMcpServers();
  }));
  list.querySelectorAll('.mcp-pull').forEach((btn) => btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Pulling…';
    try {
      const result = await api(`/api/admin/mcp-servers/${encodeURIComponent(btn.dataset.id)}/pull`, { method: 'POST' });
      showToast(result.cached ? 'Image already cached' : `Pulled ${result.image}`);
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Pull image';
    }
  }));
  list.querySelectorAll('.mcp-test').forEach((btn) => btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Testing…';
    try {
      const result = await api(`/api/admin/mcp-servers/${encodeURIComponent(btn.dataset.id)}/test`, { method: 'POST' });
      showToast(`Connected — ${(result.tools || []).length} tools`);
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Test';
    }
  }));
  list.querySelectorAll('.mcp-delete').forEach((btn) => btn.addEventListener('click', async () => {
    if (!window.confirm('Remove this MCP server from the registry?')) return;
    await api(`/api/admin/mcp-servers/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
    await loadMcpServers();
  }));
}

let mcpPresets = [];
async function loadSandboxRuntime() {
  try {
    const data = await api('/api/admin/sandbox-runtime');
    els.sandboxRuntimeStatus.textContent = data.available
      ? 'gVisor (runsc) is registered with Docker.'
      : `runsc not registered (Docker runtimes: ${(data.runtimes || []).join(', ') || 'none'}). Sandboxes will use runc.`;
    els.sandboxRuntimeStatus.className = data.available
      ? 'text-[10px] text-emerald-400'
      : 'text-[10px] text-amber-400';
  } catch (err) {
    els.sandboxRuntimeStatus.textContent = err.message;
  }
}

async function loadMcpPresets() {
  try {
    const data = await api('/api/admin/mcp-presets');
    mcpPresets = data.presets || [];
  } catch {
    mcpPresets = [];
  }
}

document.querySelectorAll('.mcp-preset').forEach((btn) => btn.addEventListener('click', async () => {
  if (!mcpPresets.length) await loadMcpPresets();
  const preset = mcpPresets.find((item) => item.key === btn.dataset.key);
  if (!preset) return;
  $('mcpName').value = preset.name;
  $('mcpImage').value = preset.image;
  $('mcpCommand').value = preset.command;
  $('mcpMemory').value = preset.memory || '512m';
  $('mcpNetwork').checked = Boolean(preset.network);
  $('adminMcpForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  showToast(`${preset.name}: ${preset.note} Pull and test before enabling.`);
}));

$('adminMcpForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  let env = {};
  const raw = $('mcpEnv').value.trim();
  if (raw) {
    try {
      env = JSON.parse(raw);
    } catch {
      showToast('Environment must be a JSON object.');
      return;
    }
  }
  try {
    await api('/api/admin/mcp-servers', {
      method: 'POST',
      body: JSON.stringify({
        name: $('mcpName').value,
        image: $('mcpImage').value,
        command: $('mcpCommand').value,
        env,
        memory: $('mcpMemory').value,
        network: $('mcpNetwork').checked,
      }),
    });
    e.target.reset();
    $('mcpMemory').value = '512m';
    await loadMcpServers();
    showToast('MCP server added (disabled). Enable it when ready.');
  } catch (err) {
    showToast(err.message);
  }
});

const ADMIN_PANELS = {
  users: 'adminUsersPanel',
  models: 'adminModelsPanel',
  skills: 'adminSkillsPanel',
  audit: 'adminAuditPanel',
  global: 'adminGlobalPanel',
  mcp: 'adminMcpPanel',
};

function activateAdminTab(tab) {
  const active = Object.hasOwn(ADMIN_PANELS, tab) ? tab : 'users';
  document.querySelectorAll('.admin-tab').forEach((btn) => {
    const selected = btn.dataset.tab === active;
    btn.classList.toggle('active', selected);
    btn.setAttribute('aria-selected', String(selected));
  });
  for (const [name, id] of Object.entries(ADMIN_PANELS)) {
    $(id).classList.toggle('hidden', name !== active);
  }
}

async function openAdminModal(tab = 'users') {
  closeUserMenu();
  els.adminError.classList.add('hidden');
  if (!els.adminModal.open) els.adminModal.showModal();
  activateAdminTab(tab);
  await Promise.all([loadUsers(), loadGlobalModel(), loadAiModels(), loadSkills(), loadSkillPresets(), loadAudit(), loadMcpServers(), loadMcpPresets(), loadSandboxRuntime()]);
}

els.menuAdminBtn.addEventListener('click', () => openAdminModal('users'));
els.adminCloseBtn.addEventListener('click', () => els.adminModal.close());

document.querySelectorAll('.admin-tab').forEach((btn) => {
  btn.addEventListener('click', () => activateAdminTab(btn.dataset.tab));
});

els.openAddAiBtn.addEventListener('click', () => openAiServer(null));
els.aiDetectModelsBtn.addEventListener('click', detectModelsInModal);
els.openAddModelBtn.addEventListener('click', () => openStoredModel(null));
els.modelStorageCancel.addEventListener('click', () => els.modelStorageModal.close());
els.modelStorageForm.addEventListener('submit', (e) => { e.preventDefault(); saveStoredModel(); });
els.aiServerCancel.addEventListener('click', () => els.aiServerModal.close());
els.aiServerForm.addEventListener('submit', (e) => {
  e.preventDefault();
  saveAiServer();
});

els.sessionSearch.addEventListener('input', renderSessions);
els.sidebarToggleBtn.addEventListener('click', () => {
  setSidebarCollapsed(!els.sessionSidebar.classList.contains('is-collapsed'));
});
els.sidebarCollapseBtn.addEventListener('click', () => {
  setSidebarCollapsed(!$('sessionSidebar').classList.contains('is-collapsed'));
});
els.sessionList.addEventListener('scroll', hideSessionTooltip, { passive: true });
window.addEventListener('resize', hideSessionTooltip);
els.filePanelToggleBtn.addEventListener('click', () => {
  setFilesCollapsed(!els.filePanel.classList.contains('is-collapsed'));
});

els.userSearch.addEventListener('input', renderUsers);

els.openAddUserBtn.addEventListener('click', () => {
  els.newUsername.value = '';
  els.newPassword.value = '';
  els.newModel.value = '';
  renderAdminModelOptions();
  els.newAllowedSearch.value = '';
  renderAllowedModelList(els.newAllowedList, []);
  els.newOwnKey.checked = true;
  els.newRole.value = 'user';
  els.newMaxSandboxes.value = 0;
  els.newPolicyMode.value = 'inherit';
  els.addUserError.classList.add('hidden');
  els.addUserModal.showModal();
});
els.addUserCancel.addEventListener('click', () => els.addUserModal.close());

els.addUserForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.addUserError.classList.add('hidden');
  const policyMode = els.newPolicyMode.value;
  const allowedModels = collectAllowedModelList(els.newAllowedList);
  if (policyMode === 'forced' && !els.newModel.value.trim()) {
    els.addUserError.textContent = 'Choose the model to force for this user.';
    els.addUserError.classList.remove('hidden');
    els.newModel.focus();
    return;
  }
  if (policyMode === 'allowed' && !allowedModels.length) {
    els.addUserError.textContent = 'Select at least one allowed model, or choose another policy mode.';
    els.addUserError.classList.remove('hidden');
    els.newAllowedSearch.focus();
    return;
  }
  try {
    await api('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify({
        username: els.newUsername.value.trim(),
        password: els.newPassword.value,
        role: els.newRole.value,
        maxSandboxes: Number(els.newMaxSandboxes.value),
        policy: {
          mode: policyMode,
          model: els.newModel.value.trim(),
          allowedModels,
          allowOwnKey: els.newOwnKey.checked,
        },
      }),
    });
    els.newUsername.value = '';
    els.newPassword.value = '';
    els.addUserModal.close();
    showToast('User created');
    await loadUsers();
  } catch (err) {
    els.addUserError.textContent = err.message;
    els.addUserError.classList.remove('hidden');
  }
});

els.globalModelForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        globalModel: {
          provider: els.globalProvider.value.trim(),
          baseUrl: els.globalBaseUrl.value.trim(),
          model: els.globalModelName.value.trim(),
        },
        modelFallback: {
          enabled: $('modelFallbackEnabled').checked,
          models: $('modelFallbackModels').value.split(/[\n,]+/).map(s => s.trim()).filter(Boolean),
        },
        sessionLimit: {
          enabled: els.limitEnabled.checked,
          maxPerUser: Number(els.limitPerUser.value) || 10,
          maxGlobal: Number(els.limitGlobal.value) || 50,
          autoStop: els.autoStopEnabled.checked,
          idleMinutes: Number(els.idleMinutes.value) || 30,
        },
        sandboxTools: {
          enabled: els.sandboxToolsEnabled.checked,
          network: els.sandboxNetworkEnabled.checked,
        },
        sandboxRuntime: els.sandboxRuntimeEnabled.checked ? 'gvisor' : 'runc',
        sandboxImage: els.sandboxImage.value.trim() || 'reva-sandbox:latest',
        egress: {
          enabled: els.egressEnabled.checked,
          allowlist: els.egressAllowlist.value.split(/[\n,]+/).map((item) => item.trim()).filter(Boolean),
        },
      }),
    });
    clearLocalModelOverride();
    await loadModelConfig();
    await loadSessions();
    showToast('Settings saved');
  } catch (err) {
    els.adminError.textContent = err.message;
    els.adminError.classList.remove('hidden');
  }
});

els.editUserCancel.addEventListener('click', () => els.editUserModal.close());
els.editUserForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  await saveEditedUser();
});

els.menuPasswordBtn.addEventListener('click', () => {
  closeUserMenu();
  els.passwordError.classList.add('hidden');
  els.currentPassword.value = '';
  els.newPasswordSelf.value = '';
  els.passwordModal.showModal();
});
els.passwordCancel.addEventListener('click', () => els.passwordModal.close());
els.passwordForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword: els.currentPassword.value, newPassword: els.newPasswordSelf.value }),
    });
    els.passwordModal.close();
    showToast('Password changed');
  } catch (err) {
    els.passwordError.textContent = err.message;
    els.passwordError.classList.remove('hidden');
  }
});

els.menuUpdateBtn.addEventListener('click', async () => {
  closeUserMenu();
  try {
    await api('/api/update/check', { method: 'POST' });
    await checkAppUpdate();
    showToast('Update check complete');
  } catch (err) {
    showToast(err.message);
  }
});

setInterval(() => checkAppUpdate(), 10 * 60 * 1000);

els.menuUpgradeBtn.addEventListener('click', async () => {
  closeUserMenu();
  if (!state.session) return;
  showToast('Rebuilding sandbox with the latest REA...');
  try {
    const data = await api(`/api/sessions/${state.session.id}/upgrade`, { method: 'POST' });
    state.session = data;
    renderFilePanel();
    showToast('Sandbox upgraded');
  } catch (err) {
    showToast(err.message);
  }
});

// ---------- command palette ----------

function paletteRow(label, sublabel, hint, run) {
  const row = document.createElement('div');
  row.className = 'palette-item';
  row.tabIndex = -1;
  row.setAttribute('role', 'option');
  row.innerHTML = `<div class="min-w-0"><div class="text-sm text-zinc-200 truncate">${escapeHtml(label)}</div>` +
    `<div class="text-[11px] text-zinc-500 truncate">${escapeHtml(sublabel || '')}</div></div>` +
    (hint ? `<span class="kbd">${escapeHtml(hint)}</span>` : '');
  row.addEventListener('click', () => {
    els.commandPalette.close();
    run();
  });
  return row;
}

async function renderPalette(query) {
  els.paletteResults.innerHTML = '';
  state.paletteIndex = -1;
  const q = query.trim().toLowerCase();

  if (!q) {
    for (const session of state.sessions.slice(0, 15)) {
      els.paletteResults.appendChild(paletteRow(
        session.filename || 'Session',
        `Open session ${String(session.id).slice(0, 8)}`,
        '',
        () => selectSession(session.id),
      ));
    }
    const actions = [
      ['New session', 'Upload files for a fresh analysis', '', () => els.newSessionBtn.click()],
      ...(state.session ? [['Open Inspector', 'Browse code and data from this session', 'Alt+I', () => inspector.open()]] : []),
      ['Export conversation', 'Download this chat as Markdown', '', () => {
        if (!state.session) return showToast('Open a session first.');
        const a = document.createElement('a');
        a.href = `/api/sessions/${encodeURIComponent(state.session.id)}/export.md`;
        a.download = '';
        a.click();
      }],
    ];
    if (state.user?.role === 'admin') {
      actions.push(['Administration', 'Open the full admin panel', '', () => els.menuAdminBtn.click()]);
    }
    for (const [label, sub, hint, run] of actions) {
      els.paletteResults.appendChild(paletteRow(label, sub, hint, run));
    }
    return;
  }

  try {
    const data = await api(`/api/search?q=${encodeURIComponent(q)}`);
    if (!data.results?.length) {
      els.paletteResults.innerHTML = '<div class="px-3 py-4 text-xs text-zinc-500">No matching sessions or messages.</div>';
      return;
    }
    for (const hit of data.results) {
      const sub = hit.snippet ? `${hit.role || ''}: ${hit.snippet}` : `Open session ${hit.id.slice(0, 8)}`;
      els.paletteResults.appendChild(paletteRow(hit.filename || 'Session', sub, '', () => selectSession(hit.id)));
    }
  } catch (err) {
    els.paletteResults.innerHTML = `<div class="px-3 py-4 text-xs text-red-400">${escapeHtml(err.message)}</div>`;
  }
}

function updatePaletteSelection(rows) {
  rows.forEach((row, index) => {
    const active = index === state.paletteIndex;
    row.classList.toggle('active', active);
    row.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  rows[state.paletteIndex]?.scrollIntoView({ block: 'nearest' });
}

els.paletteInput.addEventListener('input', () => renderPalette(els.paletteInput.value));
els.paletteInput.addEventListener('keydown', (e) => {
  const rows = [...els.paletteResults.querySelectorAll('.palette-item')];
  if (!rows.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const direction = e.key === 'ArrowDown' ? 1 : -1;
    state.paletteIndex = (state.paletteIndex + direction + rows.length) % rows.length;
    updatePaletteSelection(rows);
  } else if (e.key === 'Enter' && state.paletteIndex >= 0) {
    e.preventDefault();
    rows[state.paletteIndex].click();
  }
});
els.artifactModalClose.addEventListener('click', () => els.artifactModal.close());

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || $('inspectorPanel').matches(':modal')) return;
  if (e.key === 'Escape' && sessionTooltipAnchor) {
    hideSessionTooltip();
    return;
  }
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (!els.commandPalette.open) {
      els.commandPalette.showModal();
      els.paletteInput.value = '';
      renderPalette('');
      els.paletteInput.focus();
    }
    return;
  }
  if (mod && e.key === 'Enter' && document.activeElement === els.chatInput) {
    e.preventDefault();
    els.chatForm.requestSubmit();
    return;
  }
  if (e.key === 'Escape' && state.asking && !document.querySelector('dialog[open]')) {
    if (!els.chatSendBtn.disabled) void stopChatAnalysis();
  }
});

applyTheme(document.documentElement.classList.contains('light') ? 'light' : 'dark');
const savedSidebarCollapsed = localStorage.getItem('reva_sidebar_collapsed');
setSidebarCollapsed(savedSidebarCollapsed === null ? matchMedia('(max-width: 767px)').matches : savedSidebarCollapsed === '1', false);
setFilesCollapsed(localStorage.getItem('reva_files_collapsed') === '1', false);
// Load the captcha immediately instead of waiting for the auth probe, so a
// refreshed login page never shows an empty captcha box.
refreshCaptcha();
init();

setInterval(() => {
  if (state.user && !document.hidden && !state.openingSessions.size && els.sessionSidebar.classList.contains('is-collapsed')) {
    void loadSessions();
  }
}, 30_000);

document.addEventListener('visibilitychange', () => {
  hideSessionTooltip();
  if (!document.hidden && state.user && els.sessionSidebar.classList.contains('is-collapsed')) void loadSessions();
  if (!document.hidden && !els.loginView.classList.contains('hidden') && !els.captchaImage.querySelector('svg')) {
    refreshCaptcha();
  }
});

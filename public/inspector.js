import { buildCatalog, canonical, matchLine, matchLiteralLine, toolSource } from './inspectSources.js';
import { createViewer, linkAnswer } from './inspectViewer.js';
import { createWorkspace } from './workspace.js';

const $ = id => document.getElementById(id);
const codeView = view => view === 'assembly' || view === 'pseudocode';
const hex = offset => `0x${offset.toString(16)}`;
const labels = { pseudocode: 'Pseudocode', assembly: 'Assembly', hex: 'Hex / data', functions: 'Functions', strings: 'Strings' };

export function createInspector({ api, copyText, hexdump, notify, currentModelConfig, addGoal, findings, applyFindings }) {
  const panel = $('inspectorPanel');
  const workbench = $('workbenchView');
  const divider = $('inspectorDivider');
  const toggle = $('inspectBtn');
  const search = $('inspectSearch');
  const file = $('inspectFile');
  const follow = $('inspectFollow');
  const sourceLabel = $('inspectSource');
  const attachment = $('inspectAttachment');
  const input = $('chatInput');
  const compact = matchMedia('(max-width: 1023px)');
  const calls = new Map();
  const references = new Map();
  let sessionId, key, catalog, current, opener, latest, attached, note, request;
  let history = [], position = -1, bookmarks = [], expanded = false;
  let width = 50;

  const viewer = createViewer({ copyText, notify, onSelect: pause, showInChat,
    onMenu: (...args) => workspace.shortcuts(...args), aliasFor: name => workspace.aliasFor(name),
    chatReference(text, source) {
      const value = text.match(/^\s*(0x[\da-f]+)\b/i)?.[1] || text.match(/"([^"\n]+)"/)?.[1];
      if (!value) return;
      const mentions = references.get(canonical(value));
      return mentions?.find(item => item.message === source.message)
        || mentions?.find(item => catalog.messageFiles.get(item.message) === source.file);
    },
    onReference: (value, data) => {
      const target = catalog.resolve(value, { file: file.value, data });
      if (data && target.view === 'strings') {
        const index = matchLiteralLine(current.text, value);
        if (index >= 0) return visit({ ...current, query: value, line: index });
      }
      visit(target);
    },
    onAttach(selection, question) {
      setAttachment(selection);
      draft(question);
    },
    onBookmark: bookmark,
  });

  function draft(question) {
    if (question) input.value = [input.value.trimEnd(), question].filter(Boolean).join('\n');
    input.dispatchEvent(new Event('input'));
    if (panel.matches(':modal')) close(false);
    input.focus();
  }
  function bookmark(line, quick = false) {
    note = { id: current.id, file: current.file, view: current.view, symbol: current.symbol, offset: current.offset, line };
    if (quick) {
      bookmarks.unshift(note); workspace.record('bookmark', note.file, note, true); note = null; saveNotes();
      $('inspectSelection').textContent = 'Bookmarked.';
    } else {
      showNotes(true);
      $('inspectNote').value = '';
      $('inspectNote').focus();
    }
  }
  const workspace = createWorkspace({ api, currentModelConfig, addGoal, copyText, viewer, open, visit, draft, pause, bookmark,
    notify, saveNotes, close, findings, applyFindings, context: () => ({ sessionId, catalog, bookmarks, current }) });

  function pause() { follow.checked = false; }
  function setAttachment(value) {
    attached = value;
    attachment.hidden = !value;
    const details = attachment.querySelector('details');
    details.open = false;
    details.querySelector('summary').textContent = value?.label || '';
    details.querySelector('pre').textContent = value?.body || '';
  }
  attachment.querySelector('button').onclick = () => {
    setAttachment(null);
    input.dispatchEvent(new Event('input'));
    input.focus();
  };

  function resize(percent) {
    const available = workbench.firstElementChild.clientWidth;
    const min = Math.min(50, Math.ceil(35000 / available));
    const max = Math.max(50, Math.floor(100 - 36000 / available));
    width = Math.max(min, Math.min(max, Math.round(percent)));
    panel.style.setProperty('--inspect-width', `${width}%`);
    divider.setAttribute('aria-valuemin', min);
    divider.setAttribute('aria-valuemax', max);
    divider.setAttribute('aria-valuenow', width);
  }
  divider.onpointerdown = event => {
    if (event.button !== 0) return;
    divider.setPointerCapture(event.pointerId);
    const bounds = workbench.firstElementChild.getBoundingClientRect();
    divider.onpointermove = e => resize((bounds.right - e.clientX) * 100 / bounds.width);
    divider.onlostpointercapture = () => { divider.onpointermove = null; };
  };
  divider.onkeydown = event => {
    const to = { ArrowLeft: width + 3, ArrowRight: width - 3, Home: 0, End: 100 }[event.key];
    if (to != null) { event.preventDefault(); resize(to); }
  };
  divider.ondblclick = () => resize(50);
  new ResizeObserver(() => { if (panel.open && !panel.matches(':modal')) resize(width); }).observe(workbench.firstElementChild);

  function layout() {
    const modal = expanded || compact.matches;
    const change = panel.open && panel.matches(':modal') !== modal;
    const focused = panel.contains(document.activeElement) ? document.activeElement : null;
    if (change) panel.close();
    workbench.classList.add('inspect-open');
    divider.hidden = modal;
    toggle.setAttribute('aria-expanded', 'true');
    $('inspectExpand').hidden = compact.matches;
    $('inspectExpand').setAttribute('aria-pressed', String(expanded));
    $('inspectExpand').title = expanded ? 'Restore split view' : 'Expand Inspector';
    $('inspectExpand').setAttribute('aria-label', $('inspectExpand').title);
    if (!modal) resize(width);
    if (!panel.open) {
      if (modal) panel.showModal();
      else panel.show();
      (focused || search).focus({ preventScroll: true });
    }
  }
  compact.addEventListener('change', () => { if (panel.open) layout(); });
  $('inspectExpand').onclick = () => { expanded = !expanded; layout(); };
  function close(restore = true) {
    workspace.close();
    request?.abort();
    request = null;
    pause();
    expanded = false;
    if (panel.open) panel.close();
    workbench.classList.remove('inspect-open');
    divider.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    showNotes(false);
    if (restore) (opener?.isConnected ? opener : toggle).focus({ preventScroll: true });
  }
  function open(target, origin, pane = 'inspect') {
    if (!catalog || workbench.classList.contains('hidden')) return;
    opener = origin || toggle;
    layout();
    if (pane !== 'inspect') {
      if (!file.value) file.value = catalog.primary;
      return workspace.choose(pane, true);
    }
    if (!target && workspace.pane() !== 'inspect' && current && file.value !== current.file) target = list('functions', file.value);
    workspace.choose('inspect');
    search.focus({ preventScroll: true });
    if (target) visit(target);
    else if (current) show(current);
    else visit(list('functions', catalog.primary));
  }
  toggle.onclick = () => panel.open ? close() : open();
  $('inspectClose').onclick = () => close();
  panel.oncancel = e => { e.preventDefault(); close(); };
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || !sessionId || workbench.classList.contains('hidden') || document.querySelector('dialog[open]:not(#inspectorPanel)')) return;
    if (event.altKey && !event.ctrlKey && !event.metaKey && (event.code === 'KeyI' || event.key.toLowerCase() === 'i')) {
      event.preventDefault();
      if (!event.repeat) toggle.click();
    } else if (panel.open && event.key === 'Escape') {
      event.preventDefault();
      if (workspace.pane() === 'inspect' && !$('inspectNotes').hidden) { showNotes(false); $('inspectBookmarks').focus(); }
      else close();
    }
  });

  function list(view, path) {
    const initial = catalog.sources.get(`initial:${view}`);
    return initial?.file === path ? initial : { view, file: path };
  }
  function visit(target, auto = false) {
    if (!auto) pause();
    showNotes(false);
    history.splice(position + 1);
    if (auto && current?.live) history.pop();
    // Repeated visits to the same saved source need distinct history entries.
    history.push({ ...target });
    if (history.length > 60) history.shift();
    position = history.length - 1;
    show(history[position]);
  }
  function step(delta) {
    pause();
    showNotes(false);
    position += delta;
    const target = history[position];
    if (target.live && catalog.sources.has(target.id)) history[position] = { ...catalog.sources.get(target.id) };
    show(history[position]);
  }
  $('inspectBack').onclick = () => step(-1);
  $('inspectForward').onclick = () => step(1);

  async function show(target) {
    workspace.prepare();
    request?.abort();
    request = null;
    current = target;
    const { view, symbol, query, offset } = target;
    file.value = target.file;
    const missingFile = !file.value;
    search.value = query || symbol || (offset != null ? hex(offset) : '');
    search.placeholder = view === 'hex' ? 'File offset or text' : 'Address, function or text';
    $('inspectBack').disabled = position <= 0;
    $('inspectForward').disabled = position >= history.length - 1;
    $('inspectChat').hidden = target.message == null;
    $('inspectNext').hidden = $('inspectPrev').hidden = true;
    for (const button of $('inspectViews').children) {
      button.setAttribute('aria-pressed', String(button.dataset.view === view));
    }
    const label = text => { sourceLabel.textContent = text; sourceLabel.title = text; };
    if (!target.text) {
      label(labels[view]);
      if (missingFile) return viewer.render(null, 'This file is no longer in the session.');
      if (codeView(view) && !symbol) return viewer.render(null, 'Enter an address or function name, or choose a function from Functions.');
      const controller = request = new AbortController();
      viewer.render(null, view === 'hex' ? 'Reading file…' : 'Reading from REA…');
      try {
        const result = await api(`/api/sessions/${encodeURIComponent(sessionId)}/inspect`, {
          method: 'POST', signal: controller.signal,
          body: JSON.stringify({ relPath: target.file, view, location: symbol || (view === 'strings' ? query : '') || '', offset }),
        });
        if (controller.signal.aborted) return;
        if (view === 'hex') {
          const bytes = Uint8Array.from(result.hex.match(/../g) || [], pair => parseInt(pair, 16));
          Object.assign(target, { title: 'Original bytes', text: hexdump(bytes, result.offset), size: result.size,
            offset: result.offset, end: result.offset + bytes.length });
        } else {
          Object.assign(target, { title: `REA · ${labels[view]}`, text: result.text, truncated: result.truncated,
            symbol: result.symbol, line: target.line ?? (query ? Math.max(0, matchLine(result.text, query)) : undefined) });
        }
      } catch (error) {
        if (!controller.signal.aborted) viewer.render(null, error.message);
        return;
      } finally { if (request === controller) request = null; }
    }
    if (target.offset != null) {
      $('inspectPrev').hidden = target.offset === 0;
      $('inspectNext').hidden = target.end >= target.size;
    }
    label([target.title, target.symbol, target.offset != null && `file offsets ${hex(target.offset)}–${hex(target.end - 1)}`,
      missingFile && `${target.file} (removed)`, target.truncated && 'preview truncated'].filter(Boolean).join(' · '));
    if (workspace.pane() === 'inspect') workspace.show(target);
  }

  const bytes = offset => visit({ file: file.value, view: 'hex', offset });
  $('inspectPrev').onclick = () => bytes(Math.max(0, current.offset - 1024));
  $('inspectNext').onclick = () => bytes(current.end);
  file.onchange = () => {
    const pane = workspace.pane();
    if (pane === 'inspect') return visit(list('functions', file.value));
    request?.abort();
    workspace.choose(pane);
  };
  $('inspectNav').onsubmit = event => {
    event.preventDefault();
    const query = workspace.original(search.value.trim());
    if (!query) return visit(list('functions', file.value));
    if (current.view === 'hex' && /^(?:0x[\da-f]+|\d+)$/i.test(query)) return bytes(Number(query));
    const line = current.text ? matchLine(current.text, query) : -1;
    if (line >= 0 && (codeView(current.view) || current.view === 'hex')) return visit({ ...current, query, line });
    const data = !/^(?:0x[\da-f]+|[\w.$@:~?-]+)$/i.test(query) || current.view === 'strings' && !/^0x/i.test(query);
    visit(catalog.resolve(query, { file: file.value, data }));
  };
  $('inspectViews').onclick = event => {
    const view = event.target.dataset.view;
    if (!view || !current) return;
    if (view === 'hex') return bytes(0);
    if (!codeView(view)) return visit(list(view, file.value));
    const symbol = current.symbol || (current.view !== 'hex' && current.query) || '';
    if (symbol) visit(catalog.resolve(symbol, { file: file.value, view, message: current.message }));
    else {
      const saved = [...catalog.sources.values()].reverse().find(item => item.file === file.value && item.view === view);
      visit(saved || { view, file: file.value });
      if (!saved) search.focus();
    }
  };
  function showInChat(message, link) {
    const answer = $('chatMessages').querySelector(`[data-message-index="${message}"] .assistant-answer`);
    if (!answer) return;
    if (panel.matches(':modal')) close(false);
    const destination = link?.isConnected ? link : answer;
    if (destination === answer) answer.tabIndex = -1;
    destination.focus({ preventScroll: true });
    destination.scrollIntoView({ block: 'center' });
  }
  $('inspectChat').onclick = () => {
    const links = references.get(canonical(current.query || current.symbol || ''));
    showInChat(current.message, links?.find(item => item.message === current.message)?.link);
  };

  function showNotes(visible) {
    if (!visible) note = null;
    $('inspectNotes').hidden = !visible;
    $('inspectBookmarks').setAttribute('aria-expanded', String(visible));
    $('inspectNoteForm').hidden = !note;
    const list = $('inspectBookmarkList');
    list.replaceChildren();
    if (!visible) return;
    if (!bookmarks.length && !note) list.textContent = 'Select code and choose Bookmark to save a location on this device.';
    bookmarks.forEach((item, index) => {
      const row = document.createElement('div');
      const go = document.createElement('button');
      go.type = 'button';
      go.textContent = [item.file, labels[item.view], item.symbol, item.offset != null && hex(item.offset), `L${item.line + 1}`, item.note].filter(Boolean).join(' · ');
      go.onclick = () => {
        const saved = catalog.sources.get(item.id);
        if (item.id && !saved) { sourceLabel.textContent = 'Open the original answer version to view this bookmark.'; return; }
        visit({ ...(saved || item), line: item.line });
      };
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Delete bookmark ${index + 1}`);
      remove.onclick = () => { bookmarks.splice(index, 1); workspace.record('bookmark', item.file, item, false); saveNotes(); showNotes(true); };
      row.append(go, remove);
      list.append(row);
    });
  }
  function saveNotes() {
    try { localStorage.setItem(key, JSON.stringify(bookmarks)); } catch { sourceLabel.textContent = 'Bookmarks are available until you leave this session.'; }
  }
  $('inspectBookmarks').onclick = () => showNotes($('inspectNotes').hidden);
  $('inspectNoteForm').onsubmit = event => {
    event.preventDefault();
    if (!note) return;
    bookmarks.unshift({ ...note, note: $('inspectNote').value.trim() });
    workspace.record('bookmark', note.file, bookmarks[0], true);
    note = null;
    saveNotes();
    showNotes(true);
  };

  follow.onchange = () => { if (follow.checked && latest) visit(latest, true); };
  function onEvent(event) {
    if (event.type === 'tool') calls.set(event.callId, event.args);
    if (event.type !== 'result') return;
    const args = calls.get(event.callId) || {};
    calls.delete(event.callId);
    if (!event.ok || !event.text || !catalog) return;
    const path = args.path || event.targetPath;
    const target = [...file.options].find(item => item.dataset.path === path)?.value || catalog.primary;
    latest = toolSource({ ...event, id: event.evidenceId, args }, target, undefined, true);
    if (panel.open && follow.checked) visit(latest, true);
  }

  function reset() {
    close(false);
    workspace.reset();
    viewer.render(null);
    setAttachment(null);
    file.replaceChildren();
    search.value = sourceLabel.textContent = $('inspectNote').value = '';
    calls.clear();
    references.clear();
    catalog = sessionId = current = latest = opener = key = null;
    bookmarks = [];
    history = [];
    position = -1;
  }
  function setSession(session, files, userId, renderingChat) {
    if (sessionId !== session.id) {
      reset();
      sessionId = session.id;
      key = `reva_bookmarks_${encodeURIComponent(userId)}_${sessionId}`;
      workspace.reset(`reva_workspace_${encodeURIComponent(userId)}_${sessionId}_`);
      try {
        const data = JSON.parse(localStorage.getItem(key));
        if (Array.isArray(data)) bookmarks = data.filter(item => item && Object.hasOwn(labels, item.view) && Number.isInteger(item.line));
      } catch { /* Bookmarks are optional. */ }
    }
    catalog = buildCatalog(session, files);
    // File uploads and renames update the session without re-rendering chat.
    if (!renderingChat) {
      for (const answer of $('chatMessages').querySelectorAll('[data-message-index] .assistant-answer')) {
        const index = Number(answer.closest('[data-message-index]').dataset.messageIndex);
        answer.querySelectorAll('.code-wrap pre > code').forEach((code, block) => catalog.addBlock(code, index, block));
      }
    }
    const activeFile = workspace.pane() === 'inspect' ? current?.file : file.value;
    file.replaceChildren(...files.map(item => {
      const option = new Option(item.relPath, item.relPath);
      option.dataset.path = item.path;
      return option;
    }));
    file.value = activeFile || catalog.primary;
    workspace.connect(session, files);
    if (!renderingChat) refresh();
  }
  function refresh() {
    workspace.decorate();
    const saved = catalog.sources.get(latest?.id);
    if (saved) latest = saved;
    else if (latest && !latest.live) latest = null;
    if (current?.live && current.id === saved?.id && !viewer.hasSelection()) {
      current = history[position] = { ...saved };
      if (panel.open) show(current);
    }
    const available = new Set([...file.options].map(option => option.value));
    const valid = item => item.id ? item.live || item.file === catalog.sources.get(item.id)?.file : available.has(item.file);
    history = history.filter(valid);
    position = history.indexOf(current);
    if (current && position < 0) {
      current = null;
      if (panel.open) visit(list('functions', catalog.primary));
    }
    $('inspectBack').disabled = position <= 0;
    $('inspectForward').disabled = position >= history.length - 1;
  }
  function decorate(wrap, message) {
    if (message == null || !catalog) return;
    linkAnswer(wrap, catalog, message, ({ id, ...ref }, button) => {
      const target = id ? catalog.sources.get(id) : catalog.resolve(ref.value, ref);
      if (target) open(target, button);
    }, references);
  }
  return { setSession, refresh, decorate, onEvent, reset, open, clearReferences: () => references.clear(),
    getAttachment: () => attached, setAttachment };
}

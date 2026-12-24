import { identity, applyNames, codeNames, validName, functionIndex, numberFormats } from './workspaceData.js';
import { button, element, coverageView, graphView, findView } from './workspaceViews.js';
import { mitreView } from './mitreView.js';
import { createJournal } from './workspaceJournal.js';
import { segments, ownerOf } from './workspaceTools.js';
import { createNavigation } from './workspaceNavigation.js';

const $ = id => document.getElementById(id);
const views = { graph: graphView, coverage: coverageView, find: findView, mitre: mitreView };

function arrowFocus(event, items, horizontal = false) {
  const i = items.indexOf(document.activeElement);
  const next = { Home: 0, End: items.length - 1, [horizontal ? 'ArrowRight' : 'ArrowDown']: i + 1,
    [horizontal ? 'ArrowLeft' : 'ArrowUp']: i - 1 }[event.key];
  if (next == null || !items.length) return;
  event.preventDefault();
  items[(next + items.length) % items.length].focus();
}

export function createWorkspace({ api, currentModelConfig, addGoal, copyText, viewer, context, open, visit, draft, pause, bookmark, notify, saveNotes, close, findings, applyFindings }) {
  const tabs = [...$('workspaceTabs').children];
  const switcher = $('workspaceSwitch'), options = $('workspaceOptions'), menu = $('workspaceMenu');
  const panel = $('inspectorPanel'), file = $('inspectFile'), actions = $('inspectMenu');
  const names = $('inspectNames'), mode = $('inspectMode'), rename = $('inspectRename');
  const stored = new Map(), loaded = new Map(), generated = new Map();
  let pane = 'inspect', key, task, suggestions = [], menuOrigin, source;
  let journal, session;
  const panels = new Map();
  const navigation = createNavigation({ context, data, choose, visit, open, close, draft, api, index: () => index(), session: () => session,
    history: root => journal.draw(root), allSources: () => [...context().catalog.sources.values(), ...loaded.values()] });
  function connect(value, files) {
    session = value;
    if (journal) journal.updateFiles(files);
    else journal = createJournal({ api, session, files, bookmarks: context().bookmarks, data, notify, refresh() {
      saveNotes(); decorate(); if (source) renderCode(); names.hidden = true;
      if (pane === 'coverage') choose('coverage');
    } });
    navigation.recap(value);
  }
  function data(path = file.value) {
    if (!stored.has(path)) {
      const value = { names: [], visits: [] };
      try {
        const saved = JSON.parse(localStorage.getItem(key + encodeURIComponent(path)));
        if (Array.isArray(saved?.names)) value.names = saved.names.filter(n => validName(n?.from) && validName(n.to) && typeof n.owner === 'string');
        if (Array.isArray(saved?.visits)) value.visits = saved.visits.filter(v => typeof v?.name === 'string' && typeof v.address === 'string');
      } catch { /* Device storage is optional. */ }
      stored.set(path, value);
    }
    return stored.get(path);
  }
  function persist() {
    journal?.save();
    try { localStorage.setItem(key + encodeURIComponent(file.value), JSON.stringify(data())); }
    catch { status('Changes are available until you leave this session.'); }
  }
  function sources() {
    return [...context().catalog.sources.values(), ...loaded.values()].filter(item => item.file === file.value && item.text && !item.live);
  }
  const index = () => functionIndex(sources(), data().visits, data().names, context().bookmarks.filter(item => item.file === file.value));
  const aliasFor = (name, path) => data(path).names.find(item => !item.owner && item.from === name)?.to;
  const original = value => data().names.find(item => !item.owner && item.to === value)?.from || value;
  function decorate() {
    const byFile = new Map();
    for (const link of $('chatMessages').querySelectorAll('.inspect-ref[data-symbol]')) {
      const { file, symbol } = link.dataset;
      if (!byFile.has(file)) byFile.set(file, new Map(data(file).names.filter(n => !n.owner).map(n => [n.from, n.to])));
      const alias = byFile.get(file).get(symbol);
      link.textContent = alias ? `${alias} (${symbol})` : symbol;
    }
  }
  function status(message = '') {
    $('inspectStatus').textContent = message;
    $('inspectStatus').hidden = !message;
  }
  function cancel() { task?.abort(); task = null; }
  function begin() { cancel(); task = new AbortController(); return task.signal; }
  async function assist(action, evidence, selection, signal) {
    if (action !== 'feature' && evidence.length > 24000) {
      const pieces = segments(evidence);
      const results = [];
      for (const [i, piece] of pieces.entries()) {
        signal.throwIfAborted();
        status(`Reviewing part ${i + 1} of ${pieces.length}…`);
        if (piece.trim()) results.push(await assist(action, piece, selection, signal));
      }
      return action === 'rename' ? { items: results.flatMap(r => r.items).filter((v, i, a) => a.findIndex(n => n.from === v.from) === i) }
        : { text: results.map((r, i) => `Part ${i + 1} of ${results.length}\n${r.text}`).join('\n\n') };
    }
    return api(`/api/sessions/${encodeURIComponent(context().sessionId)}/inspect/assist`, {
      method: 'POST', signal, body: JSON.stringify({ relPath: file.value, action, source: evidence, selection, llmConfig: currentModelConfig() }),
    });
  }
  function remember(item) {
    if (!item.id && item.text && item.view !== 'hex') {
      loaded.set(JSON.stringify([item.file, item.view, item.symbol, item.query]), item);
      if (loaded.size > 60) loaded.delete(loaded.keys().next().value);
    }
  }
  function inspect(symbol) {
    const row = index().lookup(symbol);
    const target = row?.pseudocode || row?.assembly || context().catalog.resolve(original(symbol), { file: file.value, view: 'pseudocode' });
    visit(target);
  }
  function choose(next, focus = false, rootSymbol) {
    cancel();
    navigation.hide();
    dismiss();
    if (mode.value !== 'original' && $('inspectStatus').textContent === 'Asking your model…') {
      status(); renderCode();
    }
    pane = next;
    panel.dataset.pane = next;
    for (const tab of tabs) {
      const active = tab.dataset.pane === pane;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      $(tab.getAttribute('aria-controls')).hidden = !active;
      if (active && focus) tab.focus();
    }
    if (next === 'inspect') {
      if (focus && (!context().current || file.value !== context().current.file || !source)) {
        visit(sources().find(s => s.view === 'functions') || { file: file.value, view: 'functions' });
      }
      return;
    }
    pause();
    const { sessionId, current, catalog } = context();
    const path = file.value;
    const root = $(`${next}Body`);
    const token = JSON.stringify([path, next === 'graph' ? rootSymbol || current?.symbol : null]);
    const previous = panels.get(next);
    if (previous?.token === token && next !== 'coverage' && next !== 'mitre' && !rootSymbol) return;
    previous?.controller.abort();
    const controller = new AbortController();
    const signal = controller.signal;
    panels.set(next, { token, controller });
    const read = async (view, location = '') => {
      const result = await api(`/api/sessions/${encodeURIComponent(sessionId)}/inspect`, {
        method: 'POST', signal, body: JSON.stringify({ view, relPath: path, location }),
      });
      signal.throwIfAborted();
      const item = { ...result, file: path, symbol: result.symbol || location, title: `REA · ${view}` };
      remember(item);
      return item;
    };
    const render = () => views[next](root, { file: path, current: rootSymbol ? { symbol: rootSymbol } : current?.file === path ? current : null,
      signal, read, index, sources, assist, inspect, draft, visit, pair: navigation.pair,
      sessionId, api, findings, applyFindings, currentModelConfig, notify });
    if (next === 'mitre' || sources().some(item => item.view === 'functions') || rootSymbol || path === catalog.primary && index().rows.length) render();
    else {
      root.replaceChildren(element('p', 'Loading functions…'));
      read('functions').then(render).catch(error => {
        if (!signal.aborted) { render(); root.prepend(element('p', error.message)); }
      });
    }
  }
  function showMenu(visible) {
    menu.hidden = !visible;
    options.setAttribute('aria-expanded', String(visible));
    if (visible) menu.firstChild.focus();
  }
  tabs.forEach(tab => {
    const name = tab.dataset.pane;
    tab.onclick = () => { if (pane !== name) choose(name, true); };
    menu.append(button(tab.textContent, () => {
      showMenu(false);
      open(undefined, $('inspectBtn'), name);
    }));
  });
  $('workspaceTabs').onkeydown = e => {
    arrowFocus(e, tabs, true);
    if (e.defaultPrevented) document.activeElement.click();
  };
  options.onclick = () => showMenu(menu.hidden);
  menu.onkeydown = e => arrowFocus(e, [...menu.children]);
  switcher.onfocusout = event => { if (!switcher.contains(event.relatedTarget)) showMenu(false); };
  document.addEventListener('pointerdown', event => {
    if (!switcher.contains(event.target)) showMenu(false);
    if (!actions.contains(event.target) && event.target !== $('inspectMore')) dismiss();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (!menu.hidden) { event.preventDefault(); showMenu(false); options.focus(); }
    else if (!actions.hidden) { event.preventDefault(); dismiss(true); }
    else if (!names.hidden && pane === 'inspect') { event.preventDefault(); names.hidden = true; rename.focus(); }
  });
  function prepare() {
    navigation.before();
    if (pane !== 'inspect') choose('inspect');
    cancel(); dismiss(); status();
    source = null;
    mode.value = 'original';
    mode.hidden = names.hidden = rename.hidden = true;
    suggestions = [];
  }
  function show(item) {
    prepare();
    source = item;
    navigation.show(item);
    remember(item);
    const fn = identity(item);
    if (fn && !item.live && !item.answer && !data().visits.some(v => v.name === fn.name && v.address === fn.address)) {
      data().visits.push(fn); persist();
    }
    if (item.view === 'pseudocode' && !item.live) mode.hidden = rename.hidden = false;
    renderCode();
  }
  function relevant() {
    const owner = ownerOf(source, identity(source));
    return data().names.filter(n => !n.owner || n.owner === owner);
  }
  function renderCode() {
    if (!source) return;
    const text = source.view === 'pseudocode' && !source.live ? applyNames(source.text, relevant()) : source.text;
    mode.querySelector('[value="named"]')?.remove();
    mode.value = 'original';
    if (text !== source.text) {
      navigation.provenance(source, 'User-defined');
      mode.add(new Option('My names', 'named'), 1);
      mode.value = 'named';
      viewer.render({ ...source, title: `${source.title} · accepted names`, text });
    } else { navigation.provenance(source); viewer.render(source); }
  }
  mode.onchange = async () => {
    pause(); cancel(); status(); names.hidden = true;
    const action = mode.value;
    if (action === 'original') { navigation.provenance(source); return viewer.render(source); }
    if (action === 'named') return renderCode();
    const text = applyNames(source.text, relevant());
    const id = JSON.stringify([file.value, action, text]);
    const signal = begin();
    status('Asking your model…');
    try {
      if (!generated.has(id)) {
        const result = await assist(action, text, '', signal);
        if (signal.aborted) return;
        generated.set(id, result.text);
        if (generated.size > 12) generated.delete(generated.keys().next().value);
      }
      const label = action === 'readable' ? 'AI rewrite' : 'AI explanation';
      navigation.provenance(source, 'Inferred');
      status(`${label} · Check against the original before relying on it.`);
      viewer.render({ ...source, line: 0, title: label, generated: true, language: action === 'readable' ? 'c' : 'text', text: generated.get(id) });
    } catch (error) {
      if (!signal.aborted) { mode.value = 'original'; viewer.render(source); status(error.message); }
    }
  };
  function namePanel(selection = '') {
    pause();
    names.hidden = false;
    const fn = identity(source)?.name || source.symbol || source.id;
    const owner = ownerOf(source, identity(source));
    const identifiers = codeNames(source.text);
    const saved = relevant().filter(n => identifiers.has(n.from));
    const change = item => {
      const exists = data().names.includes(item);
      if (!exists && (identifiers.has(item.to) || index().lookup(item.to) || (item.owner ? relevant() : data().names).some(n => n.from === item.from || n.to === item.to || n.from === item.to || n.to === item.from))) {
        status('This name is already in use.'); return;
      }
      if (exists) data().names = data().names.filter(n => n !== item);
      else data().names.push(item);
      suggestions = suggestions.filter(n => n.from !== item.from);
      journal.record('name', file.value, item, !exists);
      decorate(); status(); renderCode(); namePanel();
    };
    const ask = button('Suggest names', async () => {
      const signal = begin();
      ask.disabled = true; status('Looking for clearer names…');
      try {
        const { items } = await assist('rename', source.text, selection.slice(0, 1000), signal);
        if (signal.aborted) return;
        suggestions = items.filter(n => identifiers.has(n.from) && validName(n.to) && !saved.some(item => item.from === n.from))
          .filter(n => n.from === fn || !source.text.match(new RegExp(`\\b${n.from.replaceAll('$', '\\$')}\\s*\\(`)))
          .map(n => ({ ...n, owner: n.from === fn ? '' : owner }));
        status(suggestions.length ? 'AI suggestions · Review each name before applying.' : 'No new names suggested.');
        namePanel();
      } catch (error) { if (!signal.aborted) status(error.message); }
      finally { ask.disabled = false; }
    }, 'ws-primary');
    const head = element('div', '', 'ws-row');
    head.append(ask, button('Original', () => { mode.value = 'original'; mode.onchange(); }), button('Done', () => { names.hidden = true; rename.focus(); }));
    names.replaceChildren(head);
    for (const item of [...suggestions, ...saved]) {
      const row = element('div', '', 'ws-row');
      const desc = element('div', `${item.from} → ${item.to}`);
      desc.append(element('small', item.reason));
      row.append(desc);
      if (saved.includes(item)) row.append(button('Undo', () => change(item)));
      else row.append(button('Accept', () => change(item), 'ws-primary'), button('Reject', () => { suggestions = suggestions.filter(n => n !== item); namePanel(); }));
      names.append(row);
    }
    if (selection) ask.click();
  }
  rename.onclick = () => { if (names.hidden) namePanel(); else names.hidden = true; };
  function dismiss(restore = false) {
    actions.hidden = true;
    $('inspectMore').setAttribute('aria-expanded', 'false');
    if (restore) (menuOrigin?.isConnected ? menuOrigin : $('inspectMore')).focus();
  }
  actions.onkeydown = e => arrowFocus(e, [...actions.querySelectorAll('button')]);
  actions.onfocusout = e => { if (!actions.contains(e.relatedTarget)) dismiss(); };
  function shortcuts(origin, event) {
    const selected = viewer.selection();
    if (!selected || !source) return;
    if (!actions.hidden && origin === $('inspectMore')) return dismiss(true);
    const { start, selected: text } = selected;
    menuOrigin = origin.closest('button') || $('inspectMore');
    const line = source.text.split('\n')[start] || '';
    const symbol = source.view === 'functions' ? line.match(/^\s*(0x[\da-f]+)/i)?.[1] : identity(source)?.name;
    const formats = numberFormats(text);
    actions.replaceChildren();
    const add = (label, run) => actions.append(button(label, () => { dismiss(true); run(); }));
    add('Explain selection', () => $('inspectExplain').click());
    if (!rename.hidden) add('Suggest a name', () => namePanel(text));
    if (!selected.source.generated) add('Add a comment', () => bookmark(start));
    if (symbol) add('Show related functions', () => choose('graph', true, symbol));
    if (formats) add('Convert number', () => status(formats.join(' · ')));
    if (source.view === 'pseudocode') add('Copy as pseudocode', async () => {
      const code = selected.source.generated ? source.text : text;
      status(await copyText(code) ? 'Pseudocode copied.' : 'Clipboard unavailable.');
    });
    else {
      add('Copy selection', () => $('inspectCopy').click());
      if (symbol) add('Copy as pseudocode', async () => {
        const signal = begin();
        status('Reading pseudocode…');
        try {
          const saved = index().lookup(symbol)?.pseudocode;
          const item = saved || await api(`/api/sessions/${encodeURIComponent(context().sessionId)}/inspect`, {
            method: 'POST', signal, body: JSON.stringify({ view: 'pseudocode', relPath: file.value, location: symbol }),
          });
          if (!signal.aborted) status(await copyText(item.text) ? 'Function pseudocode copied.' : 'Clipboard unavailable.');
        } catch (err) { if (!signal.aborted) status(err.message); }
      });
    }
    add('Add to goals', async () => {
      const session = key;
      const result = await addGoal(`Explain ${file.value} · ${symbol || source.view} · ${selected.source.generated ? 'AI preview' : `L${start + 1}`} — ${text.trim()}`.slice(0, 500));
      if (key === session) status(result);
    });
    if (!selected.source.generated) add('Bookmark', () => bookmark(start, true));
    actions.hidden = false;
    $('inspectMore').setAttribute('aria-expanded', 'true');
    const rect = panel.getBoundingClientRect(), anchor = origin.getBoundingClientRect();
    actions.style.left = `${Math.max(4, Math.min(rect.width - actions.offsetWidth - 6, (event?.clientX ?? anchor.left) - rect.left))}px`;
    actions.style.top = `${Math.max(4, Math.min(rect.height - actions.offsetHeight - 6, (event?.clientY ?? anchor.bottom) - rect.top))}px`;
    actions.firstChild.focus({ preventScroll: true });
  }
  function reset(storageKey) {
    prepare(); showMenu(false); stored.clear(); loaded.clear(); generated.clear();
    for (const entry of panels.values()) entry.controller.abort();
    panels.clear(); navigation.reset(); journal = session = null;
    key = storageKey;
    switcher.hidden = !key;
    for (const name of Object.keys(views)) $(`${name}Body`).replaceChildren();
  }
  return { reset, connect, record: (...args) => journal.record(...args), choose, prepare, show, decorate, shortcuts, aliasFor, original, pane: () => pane,
    close() { cancel(); dismiss(); showMenu(false); navigation.hide(); } };
}

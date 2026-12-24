import { button, element } from './workspaceViews.js';
import { identity, relationships } from './workspaceData.js';
import { linePairs, searchWorkspace } from './workspaceTools.js';

const $ = id => document.getElementById(id);
const isCode = item => item && ['assembly', 'pseudocode'].includes(item.view);
const tabKey = item => JSON.stringify([item.file, item.id || item.symbol, item.view]);

export function createNavigation({ context, data, choose, visit, open, close, draft, api, index, session, history, allSources }) {
  const drawer = $('workspaceDrawer'), panel = $('inspectorPanel'), viewer = $('inspectViewer');
  const tabs = $('codeTabs'), preview = $('workspacePreview'), other = $('pairViewer');
  const entries = [], closed = [];
  let current, dragged, request, pairs, timer, returnFocus;
  function hide(focus = false) {
    clearTimeout(timer);
    preview.hidden = drawer.hidden = true;
    if (focus && returnFocus?.isConnected) returnFocus.focus();
  }
  function display(origin, title) {
    returnFocus = origin;
    const body = element('div');
    const exit = button('Close', () => hide(true));
    const head = element('div', '', 'ws-row');
    head.append(element('h3', title), exit);
    drawer.replaceChildren(head, body);
    drawer.hidden = false;
    drawer.scrollTop = 0;
    exit.focus();
    return body;
  }
  $('workspaceHistory').onclick = () => history(display($('workspaceHistory'), 'Changes'));
  function search() {
    if (!panel.open) open();
    const root = display($('workspaceSearch'), 'Search workspace');
    const input = element('input');
    input.type = 'search'; input.placeholder = 'Names, strings, code, comments or chat';
    input.setAttribute('aria-label', input.placeholder); input.maxLength = 160;
    const results = element('div');
    root.append(input, results); input.focus();
    input.oninput = () => {
      const { bookmarks, catalog } = context();
      const aliases = [...$('inspectFile').options].map(o => [o.value, data(o.value).names]);
      const groups = searchWorkspace(input.value, allSources(), bookmarks, session().chatHistory || [], aliases);
      results.replaceChildren();
      if (!groups.size && input.value.trim()) results.textContent = 'No matches in saved sources.';
      for (const [group, hits] of groups) {
        results.append(element('h4', `${group} · ${hits.length}${hits.length === 50 ? '+' : ''}`));
        for (const hit of hits) {
          const go = button(hit.text, () => {
            if (hit.message != null) {
              hide();
              if (panel.matches(':modal')) close(false);
              const message = document.querySelector(`[data-message-index="${hit.message}"]`);
              if (message) { message.tabIndex = -1; message.focus(); message.scrollIntoView({ block: 'center' }); }
              return;
            }
            const mark = hit.mark;
            const target = hit.target || (mark.id ? catalog.sources.get(mark.id) : mark);
            if (!target) { go.textContent = 'Open the original answer version to view this bookmark.'; return; }
            hide(); visit(mark ? { ...target, line: mark.line } : target);
          }, 'ws-result');
          if (hit.target) go.append(element('small', `${hit.target.file} · ${hit.target.view}`));
          results.append(go);
        }
      }
    };
  }
  $('workspaceSearch').onclick = search;
  function showTabs() {
    tabs.replaceChildren();
    tabs.hidden = entries.length < 2 && !closed.length && !entries[0]?.pinned;
    for (const entry of entries) {
      const row = element('div', '', 'code-tab');
      const item = entry.item;
      const name = identity(item)?.name || item.symbol || item.title;
      const title = `${name} · ${item.answer ? 'chat' : item.view === 'assembly' ? 'asm' : 'code'}`;
      const go = button(`${entry.pinned ? '• ' : ''}${title}`, () => visit({ ...item, restoreScroll: true }));
      go.title = `${item.file} · ${item.view} · ${title}`;
      go.setAttribute('aria-pressed', String(entry === current));
      go.onkeydown = event => {
        if (event.altKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
          event.preventDefault();
          const to = entries.indexOf(entry) + (event.key === 'ArrowLeft' ? -1 : 1);
          if (entries[to]) { move(entry, to); tabs.children[to].firstChild.focus(); }
        }
      };
      row.draggable = true;
      row.ondragstart = () => { dragged = entry; };
      row.ondragend = () => { dragged = null; };
      row.ondragover = e => e.preventDefault();
      row.ondrop = e => { e.preventDefault(); if (dragged) move(dragged, entries.indexOf(entry)); };
      const menu = button('⋯', () => {
        const root = display(menu, title);
        root.append(button(entry.pinned ? 'Unpin' : 'Pin', () => { entry.pinned = !entry.pinned; hide(); showTabs(); }),
          button('Close', () => { hide(); remove([entry]); }),
          button('Close others', () => { hide(); remove(entries.filter(v => v !== entry && !v.pinned)); }));
      });
      menu.setAttribute('aria-label', `Tab options for ${title}`);
      row.append(go, menu); tabs.append(row);
    }
    if (closed.length) tabs.append(button('Reopen', () => {
      const entry = closed.pop(); entries.push(entry); visit({ ...entry.item, restoreScroll: true });
    }));
    const active = tabs.querySelector('[aria-pressed=true]');
    if (active) tabs.scrollLeft = Math.max(0, active.offsetLeft - tabs.clientWidth / 2);
  }
  function move(entry, to) {
    entries.splice(entries.indexOf(entry), 1); entries.splice(to, 0, entry); showTabs();
  }
  function remove(items) {
    for (const entry of items) {
      entries.splice(entries.indexOf(entry), 1); closed.push(entry);
      if (closed.length > 12) closed.shift();
    }
    if (items.includes(current)) visit(entries.length ? { ...entries.at(-1).item, restoreScroll: true } : { file: $('inspectFile').value, view: 'functions' });
    else showTabs();
  }
  function unpair() {
    request?.abort(); request = null; pairs = null;
    $('inspectPair').setAttribute('aria-pressed', 'false'); other.hidden = true;
    other.replaceChildren(); viewer.querySelector('.paired')?.classList.remove('paired');
  }
  function highlight(line, reverse) {
    if (!pairs) return;
    const [from, to] = reverse ? [other, viewer] : [viewer, other];
    const mapped = reverse ? pairs.reverse.get(line) : pairs.forward.get(line);
    for (const box of [from, to]) box.querySelector('.paired')?.classList.remove('paired');
    if (mapped == null) return;
    from.children[line]?.classList.add('paired');
    const row = to.children[mapped];
    if (row) { row.classList.add('paired'); to.scrollTop = row.offsetTop - to.clientHeight / 3; }
  }
  viewer.addEventListener('click', event => {
    const row = event.target.closest('.inspect-line');
    if (row) highlight(Number(row.dataset.index), false);
  });
  async function pair(line) {
    const item = context().current;
    if (!isCode(item)) return;
    unpair();
    $('inspectMode').value = 'original';
    $('inspectMode').dispatchEvent(new Event('change'));
    const controller = request = new AbortController();
    other.hidden = false; other.textContent = 'Loading paired code…';
    $('inspectPair').setAttribute('aria-pressed', 'true');
    const view = item.view === 'assembly' ? 'pseudocode' : 'assembly';
    try {
      const result = await api(`/api/sessions/${encodeURIComponent(context().sessionId)}/inspect`, {
        method: 'POST', signal: controller.signal, body: JSON.stringify({ view, relPath: item.file, location: identity(item)?.address || item.symbol || identity(item)?.name }),
      });
      if (controller.signal.aborted) return;
      const links = item.view === 'assembly' ? linePairs(item.text, result.text) : linePairs(result.text, item.text);
      const reverse = new Map([...links].map(([a, b]) => [b, a]));
      pairs = item.view === 'assembly' ? { forward: reverse, reverse: links } : { forward: links, reverse };
      other.replaceChildren();
      result.text.split('\n').forEach((text, i) => {
        const row = button(text || ' ', () => highlight(i, true));
        row.tabIndex = pairs.reverse.has(i) ? 0 : -1;
        other.append(row);
      });
      $('inspectStatus').hidden = false;
      $('inspectStatus').textContent = `${links.size} inferred links from unique instruction comments. Unmatched lines stay unlinked.`;
      if (line != null) highlight(line, false);
    } catch (err) { if (!controller.signal.aborted) other.textContent = err.message; }
  }
  $('inspectPair').onclick = () => {
    if (other.hidden) pair(); else { unpair(); $('inspectStatus').hidden = true; }
  };
  $('inspectMode').addEventListener('change', unpair);
  function before() {
    if (current) current.scroll = [viewer.scrollLeft, viewer.scrollTop];
    current = null; hide(); unpair();
    $('inspectPair').hidden = $('inspectProvenance').hidden = true;
  }
  function show(item) {
    if (isCode(item) && !item.live) {
      $('inspectPair').hidden = !identity(item);
      current = entries.find(entry => tabKey(entry.item) === tabKey(item));
      if (!current) {
        const old = closed.findIndex(entry => tabKey(entry.item) === tabKey(item));
        if (old >= 0) closed.splice(old, 1);
        current = { item }; entries.push(current);
        if (entries.length > 20) {
          const discard = entries.find(entry => !entry.pinned && entry !== current);
          if (discard) remove([discard]);
        }
      }
      current.item = item;
    if (item.restoreScroll && current.scroll) {
        const entry = current;
        requestAnimationFrame(() => { if (current === entry) viewer.scrollTo(...entry.scroll); });
      }
    }
    showTabs();
    provenance(item);
  }
  function provenance(item, override) {
    const badge = $('inspectProvenance');
    badge.hidden = false;
    const direct = item.offset != null || item.title?.startsWith('REA') || item.title?.startsWith('Initial analysis') || item.title?.startsWith('Evidence');
    badge.textContent = override || (item.answer || item.live ? 'Unknown' : direct ? 'Evidence' : 'Unknown');
    badge.title = `Show source · ${badge.textContent}`;
    badge.onclick = () => {
      const root = display(badge, badge.textContent);
      root.append(element('p', [item.file, item.title, item.symbol].filter(Boolean).join(' · ')),
        element('p', override === 'Inferred' ? 'Model interpretation. Compare it with this source.' : override === 'User-defined' ? 'You accepted a display name. The original source follows.' : direct ? 'Captured output. Its interpretation still needs review.' : 'No independent confirmation for this preview.'),
        element('pre', item.text.slice(0, 8000)));
    };
  }
  function hover(event) {
    const link = event.target.closest('.inspect-ref[data-symbol],.inspect-jump');
    if (!link || !session()) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const symbol = link.dataset.symbol || link.dataset.ref;
      const path = link.dataset.file || $('inspectFile').value;
      const row = path === $('inspectFile').value && index().lookup(symbol);
      const source = row?.pseudocode || row?.assembly || allSources().find(s => s.file === path && s.symbol === symbol);
      if (!row && !source) return;
      const edges = row?.assembly && relationships(row.assembly.text);
      const host = panel.open && panel.contains(link) ? panel : $('workbenchView');
      host.append(preview);
      preview.replaceChildren(element('strong', [row?.alias || row?.name || symbol, row?.address].filter(Boolean).join(' · ')));
      if (source) preview.append(element('pre', source.text.split('\n').slice(0, 5).join('\n').slice(0, 320)));
      if (edges) preview.append(element('p', `${edges.callers.length} callers · ${edges.callees.length} callees`));
      preview.append(button('Inspect', () => { preview.hidden = true; link.click(); }), button('Graph', () => {
        preview.hidden = true;
        if (!panel.open) open();
        $('inspectFile').value = path; choose('graph', true, symbol);
      }));
      preview.hidden = false;
      const rect = link.getBoundingClientRect();
      preview.style.left = `${Math.max(4, Math.min(rect.left, innerWidth - preview.offsetWidth - 8))}px`;
      preview.style.top = `${rect.bottom + preview.offsetHeight < innerHeight ? rect.bottom + 2 : Math.max(2, rect.top - preview.offsetHeight)}px`;
    }, 380);
  }
  document.addEventListener('mouseover', hover);
  document.addEventListener('focusin', hover);
  function leave(event) {
    if (!event.target.closest('.inspect-ref,.inspect-jump,#workspacePreview') || preview.contains(event.relatedTarget)) return;
    clearTimeout(timer); timer = setTimeout(() => { preview.hidden = true; }, 180);
  }
  document.addEventListener('mouseout', leave);
  document.addEventListener('focusout', leave);
  preview.onmouseenter = () => clearTimeout(timer);
  document.addEventListener('keydown', event => {
    if (!session() || event.isComposing || document.querySelector('dialog[open]:not(#inspectorPanel)')) return;
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.code === 'KeyF') { event.preventDefault(); search(); }
    if (event.key === 'Escape' && !drawer.hidden) { event.preventDefault(); hide(true); }
    else if (event.key === 'Escape') hide();
    if (event.code === 'Space' && panel.open && !event.target.closest('input, textarea, button, select, summary, [contenteditable]') && isCode(context().current)) {
      event.preventDefault(); choose(panel.dataset.pane === 'graph' ? 'inspect' : 'graph');
    }
  });
  function recap(value) {
    const details = $('sessionRecap'), body = details.lastElementChild;
    const messages = value.chatHistory || [];
    details.hidden = !messages.length;
    if (details.hidden) return;
    const goals = (value.goals || []).filter(goal => !goal.done);
    const answer = messages.findLast(m => m.role === 'assistant');
    const files = value.files || [];
    const reviewed = files.flatMap(file => data(file.relPath).visits.map(v => v.name));
    const next = goals[0]?.text || 'Review the last answer and identify the next unresolved question.';
    body.replaceChildren(element('strong', `${value.filename} · ${messages.filter(m => m.role === 'user').length} questions`),
      element('p', `Last question — ${messages.findLast(m => m.role === 'user')?.content?.slice(0, 220) || 'None'}`),
      element('p', answer?.content?.slice(0, 360) || 'No saved answer yet.'),
      element('p', `Viewed — ${[...new Set(reviewed)].slice(-8).join(', ') || 'No recorded functions'}`),
      element('p', `Open goals — ${goals.map(g => g.text).join(' · ').slice(0, 420) || 'None'}`),
      button('Continue', () => { details.open = false; draft(next); }));
    for (const finding of (value.findings || []).slice(0, 3)) body.insertBefore(element('p', `${finding.status || 'Finding'} · ${finding.text}`), body.lastChild);
  }
  return { hide, before, show, pair, provenance, recap, reset() {
    before(); entries.length = closed.length = 0; showTabs(); drawer.replaceChildren(); preview.replaceChildren();
    $('sessionRecap').hidden = true; $('sessionRecap').open = false;
  } };
}

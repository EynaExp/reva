import { canonical, selectionContext } from './inspectSources.js';

const $ = id => document.getElementById(id);
const address = /\b0x[\da-f]{1,16}\b/i;
const reference = /\b0x[\da-f]{1,16}\b|["“]([^"”\n]{1,200})["”]|'([^'\n]{2,120})'|[a-z_$][\w.$@]*(?:::[\w$]+)*/gi;

/** Work on sanitized, rendered text. Never parse an answer as Inspector markup. */
export function linkAnswer(wrap, catalog, message, navigate, references) {
  const body = wrap.querySelector('.assistant-answer');
  const blocks = body.querySelectorAll('.code-wrap pre > code');
  blocks.forEach((code, i) => {
    const id = catalog.addBlock(code, message, i);
    if (!catalog.sources.has(id)) return;
    const inspect = document.createElement('button');
    inspect.className = 'code-inspect';
    inspect.type = 'button';
    inspect.textContent = 'Inspect';
    inspect.addEventListener('click', () => navigate({ id }, inspect));
    code.closest('.code-wrap').prepend(inspect);
  });
  for (const item of wrap.querySelectorAll('.answer-evidence-list .answer-evidence')) {
    const id = item.id.slice('evidence-'.length);
    if (!catalog.sources.has(id)) continue;
    const inspect = document.createElement('button');
    inspect.type = 'button';
    inspect.textContent = 'Inspect output';
    inspect.className = 'inspect-output';
    inspect.addEventListener('click', () => navigate({ id }, inspect));
    item.append(inspect);
  }
  const nodes = [];
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement.closest('a, button, summary, .chat-chart, .shared-artifact-item, svg')) nodes.push(node);
  }
  let remaining = 200;
  for (const node of nodes) {
    if (!remaining) break;
    const text = node.data;
    const inline = node.parentElement.matches('code') && !node.parentElement.closest('pre');
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    const literal = inline && text.length <= 256 && catalog.literals.has(text);
    const matches = literal ? [Object.assign([text, text], { index: 0 })] : text.matchAll(reference);
    for (const match of matches) {
      const [label, double, single] = match;
      const value = double || single || label;
      const data = Boolean(double || single);
      const call = text[match.index + label.length] === '(' && !/^(?:if|while|for|switch|return|sizeof)$/i.test(label);
      if (!data && !address.test(label) && !catalog.symbols.has(label) && !call
          && !(inline && (/^(?:main|_start|sub_[\da-f]+)$/i.test(label) || label.includes('_')))) continue;
      fragment.append(text.slice(cursor, match.index));
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'inspect-ref';
      if (!data) {
        link.dataset.symbol = value;
        link.dataset.file = catalog.messageFiles.get(message) || catalog.primary;
      }
      link.textContent = label;
      link.title = `Inspect ${value}`;
      link.setAttribute('aria-label', link.title);
      if (!node.parentElement.closest('pre')) {
        const key = canonical(value);
        if (!references.has(key)) references.set(key, []);
        references.get(key).push({ message, link });
      }
      link.addEventListener('click', () => navigate({ value, data, message }, link));
      fragment.append(link);
      cursor = match.index + label.length;
      if (!--remaining) break;
    }
    if (cursor) {
      fragment.append(text.slice(cursor));
      node.replaceWith(fragment);
    }
  }
}

export function createViewer({ onSelect, onReference, copyText, notify, onAttach, onBookmark, chatReference, showInChat, onMenu, aliasFor }) {
  const viewer = $('inspectViewer');
  const selection = $('inspectSelection');
  const actions = $('inspectActions');
  let source, lines, anchor, range, selected;

  function select(start, end = start, snippet) {
    if (!source || start < 0 || end >= lines.length) return;
    viewer.querySelectorAll('.is-selected').forEach(el => el.classList.remove('is-selected'));
    for (let i = start; i <= end; i++) viewer.children[i].classList.add('is-selected');
    range = { start, end };
    selected = snippet ?? lines.slice(start, end + 1).join('\n');
    selection.textContent = start === end ? `Line ${start + 1}` : `Lines ${start + 1}–${end + 1}`;
    actions.hidden = !selected;
    onSelect();
  }

  function selectLine(index, extend) {
    if (!extend || anchor == null) anchor = index;
    window.getSelection()?.removeAllRanges();
    select(Math.min(anchor, index), Math.max(anchor, index));
  }

  function rowOf(node) {
    const row = (node?.parentElement?.closest('.inspect-line') || node?.closest?.('.inspect-line'));
    return row?.parentElement === viewer ? Number(row.dataset.index) : null;
  }

  document.addEventListener('selectionchange', () => {
    if (!source || !viewer.closest('dialog[open]')) return;
    const native = window.getSelection();
    if (!native?.rangeCount || native.isCollapsed) return;
    const r = native.getRangeAt(0);
    const start = rowOf(r.startContainer);
    let end = rowOf(r.endContainer);
    if (start == null || end == null) return;
    const snippet = native.toString().replace(/\n$/, '');
    if (!snippet.trim()) return;
    if (end > start && r.endOffset === 0 && native.toString().endsWith('\n')) end--;
    anchor = start;
    select(start, end, snippet);
  });

  viewer.addEventListener('click', event => {
    if (event.target.closest('.inspect-mentioned')) return;
    const line = rowOf(event.target);
    if (line == null || !source) return;
    const jump = event.target.closest('.inspect-jump');
    if (jump && window.getSelection()?.isCollapsed) onReference(jump.dataset.ref, source.view === 'strings');
    else if (event.target.closest('.inspect-line-no') || window.getSelection()?.isCollapsed) selectLine(line, event.shiftKey);
  });
  function menu(event, keyboard) {
    const index = rowOf(event.target) ?? range?.start;
    if (!source || index == null || event.shiftKey && !keyboard) return;
    event.preventDefault();
    if (!range || index < range.start || index > range.end) selectLine(index, false);
    if (selected) onMenu(event.target, keyboard ? null : event);
  }
  viewer.addEventListener('contextmenu', event => menu(event, false));
  viewer.addEventListener('keydown', event => {
    if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') return menu(event, true);
    if (!source || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    const index = rowOf(event.target) ?? source.line ?? 0;
    const next = { Home: 0, End: lines.length - 1, ArrowUp: index - 1, ArrowDown: index + 1 }[event.key];
    const target = viewer.children[next]?.querySelector(event.target.closest('.inspect-jump') ? '.inspect-jump' : '.inspect-line-no') || viewer.children[next]?.firstElementChild;
    if (!target) return;
    event.preventDefault();
    viewer.querySelectorAll('button[tabindex="0"]').forEach(button => { button.tabIndex = -1; });
    target.tabIndex = 0;
    target.focus();
    if (event.shiftKey) { anchor ??= index; selectLine(next, true); }
    else anchor = next;
  });

  function render(next, notice = '') {
    source = next;
    $('inspectBookmark').hidden = Boolean(source?.generated);
    viewer.classList.toggle('is-prose', source?.generated && source.language === 'text');
    anchor = range = selected = null;
    viewer.replaceChildren();
    actions.hidden = true;
    selection.textContent = '';
    if (!source?.text) {
      source = null;
      const message = document.createElement('p');
      message.textContent = notice || 'No results for this view.';
      viewer.append(message);
      return;
    }
    lines = source.text.split('\n');
    const fragment = document.createDocumentFragment();
    const focus = Math.max(0, Math.min(lines.length - 1, source.line || 0));
    const language = source.language || ({ pseudocode: 'c', assembly: 'nasm' })[source.view];
    const highlight = lines.length < 1800 && window.Prism?.languages[language];
    let jumpTabStop = false;
    for (const [index, text] of lines.entries()) {
      const row = document.createElement('div');
      row.className = 'inspect-line';
      row.dataset.index = index;
      if (index === focus && source.line != null) row.classList.add('is-match');
      const number = document.createElement('button');
      number.type = 'button';
      number.className = 'inspect-line-no';
      number.dataset.number = index + 1;
      number.tabIndex = index === focus ? 0 : -1;
      number.setAttribute('aria-label', `Select line ${index + 1}`);
      number.title = 'Select line · Shift-click to extend';
      const code = document.createElement('code');
      const ref = source.view === 'functions' ? text.match(/^\s*(0x[\da-f]+)\s+-\s+\S/i)?.[1]
        : source.view === 'strings' ? text.match(/^\s*0x[\da-f]+:\s*(.+)/i)?.[1] : null;
      if (ref) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'inspect-jump';
        button.tabIndex = jumpTabStop ? -1 : 0;
        jumpTabStop = true;
        button.dataset.ref = ref;
        const alias = source.view === 'functions' && aliasFor(text.match(/^\s*0x[\da-f]+\s+-\s+(\S+)/i)?.[1]);
        button.textContent = alias ? `${text}  → ${alias}` : text;
        button.title = `Inspect ${ref}`;
        code.append(button);
      } else {
        code.textContent = text;
        if (highlight && text.length < 2000) {
          code.className = `language-${language}`;
          try { window.Prism.highlightElement(code); } catch { code.textContent = text; }
        }
      }
      row.append(number, code);
      const mention = chatReference(text, source);
      if (mention) {
        const marker = document.createElement('button');
        marker.className = 'inspect-mentioned';
        marker.type = 'button';
        marker.title = `Show ${mention.link.textContent} in chat`;
        marker.setAttribute('aria-label', marker.title);
        marker.onclick = () => showInChat(mention.message, mention.link);
        row.append(marker);
      }
      fragment.append(row);
    }
    viewer.append(fragment);
    viewer.scrollLeft = 0;
    viewer.scrollTop = Math.max(0, viewer.children[focus].offsetTop - viewer.clientHeight / 3);
    selection.textContent = 'Select text or click a line number. Shift extends the selection.';
  }

  const attach = question => {
    if (!range || !selected) return;
    if (selected.length > 12000) return notify('Select up to 12,000 characters to ask REVA.');
    onAttach(selectionContext(source, range.start, range.end, selected), question);
  };
  $('inspectAsk').onclick = () => attach('');
  $('inspectExplain').onclick = () => attach('Explain the selected code.');
  $('inspectSummarize').onclick = () => attach('Summarize what this selection does.');
  $('inspectCopy').onclick = async () => {
    const message = await copyText(selected) ? 'Selection copied.' : 'Could not access the clipboard.';
    selection.textContent = message;
  };
  $('inspectBookmark').onclick = () => onBookmark(range.start);
  $('inspectMore').onclick = event => onMenu(event.currentTarget);
  return { render, hasSelection: () => Boolean(range), selection: () => range && ({ ...range, selected, source }) };
}

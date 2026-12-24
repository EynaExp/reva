const hexAddress = /^0x[\da-f]{1,16}$/i;
const identifier = /^[a-z_$?.][\w.$@:?~-]*$/i;
const functionLine = /^\s*(0x[\da-f]+)\s+-\s+(\S+)/i;
const stringLine = /^\s*(0x[\da-f]+):\s*(.+)/i;
const header = /^FUNCTION (\S+) at (0x[\da-f]+):/im;
const definition = /^[ \t]*(?:[\w:*]+[ \t]+)+\**([\w.$@:?~]+)\s*\([^;{}]*\)\s*\{/m;
const noCode = /^(?:no (?:matching )?function|function not found|no binary|error:|failed to )/i;
const textOf = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2);
const views = { decompile_function: 'pseudocode', zword_decompile: 'pseudocode', disasm_function: 'assembly',
  leanrea_disasm: 'assembly', list_functions: 'functions', search_strings: 'strings', leanrea_strings: 'strings' };

export function canonical(value) {
  return hexAddress.test(value) ? `0x${BigInt(value).toString(16)}` : value;
}

export function matchLine(text, term) {
  if (!term) return -1;
  const query = canonical(term);
  if (hexAddress.test(query)) {
    const rx = new RegExp(`\\b0x0*${query.slice(2)}\\b`, 'i');
    const entry = new RegExp(`^\\s*0x0*${query.slice(2)}(?:\\s|:)`, 'i');
    let first = -1;
    for (const [index, line] of text.split('\n').entries()) {
      if (entry.test(line)) return index;
      if (first < 0 && rx.test(line)) first = index;
    }
    return first;
  }
  const pos = text.toLowerCase().indexOf(query.toLowerCase());
  return pos < 0 ? -1 : text.slice(0, pos).split('\n').length - 1;
}

// A quoted reference denotes a literal. Keep partial matches for typed searches.
export function matchLiteralLine(text, value) {
  const double = `"${value}"`;
  const single = `'${value}'`;
  return text.split('\n').findIndex(line => line.includes(double) || line.includes(single)
    || line.trim() === value || stringLine.exec(line)?.[2] === value);
}

export function toolSource(item, file, message, live = false) {
  const text = String(item.text || '').trimEnd();
  const view = Object.hasOwn(views, item.tool) ? views[item.tool]
    : header.test(text) ? 'assembly' : definition.test(text) ? 'pseudocode' : 'hex';
  const args = item.args || {};
  return {
    id: item.id, view, file, message, text, live, unavailable: noCode.test(text),
    symbol: String(args.symbol || args.address || header.exec(text)?.[1] || definition.exec(text)?.[1] || ''),
    title: `${live ? 'Live preview' : 'Evidence'} · ${item.tool}`,
  };
}

// Index only the selected answer versions. Keep paths relative to the session
// manifest, including the full directory for files with the same base name.
export function buildCatalog(session, files) {
  const byPath = new Map(files.flatMap(f => [[f.path, f.relPath], [f.relPath, f.relPath]]));
  const primary = byPath.get(session.analysis?.targetPath || session.container?.targetPath) || files[0]?.relPath;
  const sources = new Map();
  const symbols = new Set();
  const messageFiles = new Map();
  const functions = [];
  const strings = [];
  const literals = new Set();

  function add(source) {
    if (!source.text || source.unavailable || sources.has(source.id)) return;
    sources.set(source.id, source);
    const { file, view, text, symbol } = source;
    if (symbol && identifier.test(symbol)) symbols.add(symbol);
    const addFunction = (name, address, line) => {
      symbols.add(name);
      functions.push({ name, address: canonical(address), file, source, line });
    };
    if (view === 'functions' || view === 'strings') {
      const pattern = view === 'functions' ? functionLine : stringLine;
      text.split('\n').forEach((line, index) => {
        const match = pattern.exec(line);
        if (!match) return;
        if (view === 'functions') addFunction(match[2], match[1], index);
        else {
          literals.add(match[2]);
          strings.push({ value: match[2], address: canonical(match[1]), source, file, line: index });
        }
      });
    } else if (view === 'assembly') {
      const m = header.exec(text);
      if (m) addFunction(m[1], m[2], 0);
    } else if (view === 'pseudocode') {
      const name = definition.exec(text)?.[1];
      if (name) addFunction(name, hexAddress.test(symbol) ? symbol : '', 0);
    }
  }

  for (const view of ['functions', 'strings', 'regions']) {
    const value = session.analysis?.[view];
    if (value) add({ id: `initial:${view}`, file: primary, view: view === 'regions' ? 'hex' : view,
      title: `Initial analysis · ${view}`, text: textOf(value).trimEnd() });
  }
  let active = primary;
  for (const [index, message] of (session.chatHistory || []).entries()) {
    if (message.role !== 'assistant') continue;
    let file = active;
    for (const item of message.evidence || []) {
      if (item.ok === false) continue;
      const requested = item.args?.path;
      const recorded = typeof item.targetPath === 'string' && item.targetPath;
      if (item.tool === 'open_binary' && requested) active = byPath.get(requested) || String(requested).replace(/^\/workspace\/input\//, '');
      if (recorded) active = byPath.get(recorded) || recorded.replace(/^\/workspace\/input\//, '');
      file = byPath.get(requested) || active;
      add(toolSource(item, file, index));
    }
    messageFiles.set(index, file);
  }

  function addBlock(code, message, block) {
    const text = code.textContent.replace(/\n$/, '');
    const language = code.className.match(/\blanguage-([\w+-]+)/)?.[1] || '';
    const view = /^(asm|nasm|x86asm|assembly)$/.test(language) || header.test(text) ? 'assembly'
      : /^(json|hex|text|plaintext|output)$/.test(language) && !definition.test(text) ? 'hex' : 'pseudocode';
    const answer = session.chatHistory?.[message];
    const id = `block:${answer?.id || message}:${answer?.selectedVersion || 0}:${block}`;
    add({ id, view, message, language, text, file: messageFiles.get(message) || primary,
      title: `Chat code${language ? ` · ${language}` : ''}`, answer: true,
      symbol: header.exec(text)?.[1] || definition.exec(text)?.[1] || '' });
    return id;
  }

  function resolve(value, { message, file, view, data = false } = {}) {
    const query = data ? value : canonical(value);
    const target = file || messageFiles.get(message) || primary;
    const matches = item => item.file === target || (!file && message != null && (item.message ?? item.source?.message) === message);
    const priority = item => (message != null && item.source.message === message ? 8 : 0) + (item.file === target ? 4 : 0);
    const best = (rows, test) => rows.reduce((winner, item) => matches(item) && test(item) && (!winner || priority(item) > priority(winner)) ? item : winner, null);
    const fn = !data && best(functions, item => item.name === query || item.address === query);
    const str = best(strings, item => item.value === query || (!data && item.address === query));
    let result, score = 0;
    for (const source of sources.values()) {
      if (!matches(source) || (view && source.view !== view)) continue;
      const code = ['pseudocode', 'assembly'].includes(source.view);
      const entry = !data && code && (canonical(source.symbol) === query || (fn && fn.file === source.file &&
        (source.symbol === fn.name || canonical(source.symbol) === fn.address && fn.address)));
      let line = data ? matchLiteralLine(source.text, query) : matchLine(source.text, query);
      if (line < 0 && str && code && str.file === source.file) line = matchLine(source.text, str.address);
      if (line < 0 && str && code && str.file === source.file && !data) line = matchLiteralLine(source.text, str.value);
      if (line < 0 && !entry) continue;
      const instruction = source.view === 'assembly' && line >= 0 && hexAddress.test(query)
        && canonical(stringLine.exec(source.text.split('\n')[line])?.[1] || '') === query;
      if ((fn || view) && !data && !entry && !instruction) continue;
      const rank = (source.message != null && source.message === message ? 8 : 0) + (source.file === target ? 3 : 0)
        + (entry || instruction ? 60 : code ? 30 : 0) + (source.answer ? 0 : 12) + (source.view === 'pseudocode' ? 2 : 0);
      if (rank >= score) {
        result = { ...source, line: Math.max(0, line), query: value };
        score = rank;
      }
    }
    if (result) return result;
    if (!view && str && !fn) return { ...str.source, line: str.line, query: value };
    if (!view && data) return { view: 'strings', file: target, query: value };
    return { view: view || (fn || !hexAddress.test(query) ? 'pseudocode' : 'assembly'),
      file: fn?.file || target, symbol: query, query: value, message };
  }

  return { primary, sources, symbols, literals, messageFiles, addBlock, resolve };
}

export function selectionContext(source, start, end, selected) {
  const range = start === end ? `Line ${start + 1}` : `Lines ${start + 1}–${end + 1}`;
  const lines = source.text.split('\n');
  const address = lines[start]?.match(/^\s*(0x[\da-f]+)\b/i)?.[1] || (hexAddress.test(source.query) ? source.query : '');
  const location = source.view === 'hex' && source.offset != null ? `file offset 0x${(source.offset + start * 16).toString(16)}`
    : [...new Set([source.symbol, address].filter(Boolean))].join(' · ');
  const label = [source.file, location, range].filter(Boolean).join(' · ');
  const fence = '`'.repeat(Math.max(3, ...Array.from(selected.matchAll(/`+/g), m => m[0].length + 1)));
  const adjacent = [start > 0 && `Before (${start}): ${lines[start - 1].slice(0, 240)}`,
    end + 1 < lines.length && `After (${end + 2}): ${lines[end + 1].slice(0, 240)}`].filter(Boolean);
  return { label, body: [`Inspector selection · ${label}`, `${source.title} · ${source.view}`,
    fence, selected, fence, ...adjacent].join('\n') };
}

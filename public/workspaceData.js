import { canonical } from './inspectSources.js';

const header = /^FUNCTION (\S+) at (0x[\da-f]+):/im;
const definition = /^[ \t]*(?:[\w:*]+[ \t]+)+\**([\w.$@:?~]+)\s*\([^;{}]*\)\s*\{/m;
const address = /^0x[\da-f]{1,16}$/i;
const reserved = /^(?:if|else|for|while|do|switch|case|return|sizeof|break|goto|continue|default|void|int|long|short|char|struct|const|static|unsigned|signed|float|double|bool|true|false|NULL)$/;

export function identity(source) {
  if (!source?.text || !['assembly', 'pseudocode'].includes(source.view)) return null;
  const match = header.exec(source.text);
  const symbol = source.symbol || '';
  const name = match?.[1] || definition.exec(source.text)?.[1] || (!address.test(symbol) && symbol);
  const entry = canonical(match?.[2] || (address.test(symbol) ? symbol : ''));
  return name || entry ? { name: name || entry, address: entry } : null;
}

export function relationships(text) {
  const read = label => (text.match(new RegExp(`^${label}:[ \\t]*(.*)$`, 'im'))?.[1] || '')
    .split(/,\s*/).map(name => name.trim()).filter(name => name && !/^(?:none|\(none\)|\.\.\.)$/i.test(name));
  return { callers: read('CALLERS'), callees: read('CALLEES') };
}

// Only identify code tokens. Quoted data, comments and substrings of other
// identifiers must survive a rename, including multi-line block comments.
const tokens = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[\w$]+/g;
export function codeNames(text) {
  return new Set((text.match(tokens) || []).filter(word => /^[a-z_$]/i.test(word) && !reserved.test(word)));
}
export function applyNames(text, aliases) {
  const names = new Map(aliases.map(item => [item.from, item.to]));
  return text.replace(tokens, word => names.get(word) || word);
}
export function validName(name) {
  return typeof name === 'string' && /^[a-z_$][\w$]{0,99}$/i.test(name) && !reserved.test(name);
}

export function numberFormats(text) {
  const value = text.trim();
  const digits = value.replace(/^[+-]/, '');
  if (!/^(?:0x[\da-f]{1,32}|0b[01]{1,128}|\d{1,39}|[\da-f]{1,32}h)$/i.test(digits)) return null;
  const n = BigInt(/h$/i.test(digits) ? `0x${digits.slice(0, -1)}` : digits);
  const sign = n && value.startsWith('-') ? '-' : '';
  return [`${sign}${n}`, `${sign}0x${n.toString(16)}`, `${sign}0b${n.toString(2)}`];
}

export function functionIndex(sources, visits, names, bookmarks) {
  const rows = [], byAddress = new Map(), byName = new Map();
  function lookup(value) { return byAddress.get(canonical(value)) || byName.get(value); }
  function add({ name, address: entry = '' }) {
    if (!name) return;
    entry = canonical(entry);
    let row = byAddress.get(entry) || byName.get(name);
    if (!row || entry && row.address && row.address !== entry) {
      row = { name, address: entry, reviewed: false, agent: false, bookmarked: false };
      rows.push(row);
    }
    if (entry) { row.address = entry; byAddress.set(entry, row); }
    if (row.name === row.address) row.name = name;
    if (!byName.has(name)) byName.set(name, row);
    return row;
  }
  for (const source of sources) {
    if (source.view !== 'functions') continue;
    for (const [, entry, name] of source.text.matchAll(/^[ \t]*(0x[\da-f]+)[ \t]+-[ \t]+(\S+)/gim)) add({ name, address: entry });
  }
  for (const source of sources) {
    const fn = identity(source);
    if (!fn || source.answer) continue;
    const row = add(fn);
    if (source.message != null) row.agent = true;
    if (source.view === 'assembly') {
      row.assembly = source;
      const { callers, callees } = relationships(source.text);
      for (const name of [...callers, ...callees]) add({ name });
    } else row.pseudocode = source;
  }
  for (const entry of visits) add(entry).reviewed = true;
  for (const item of bookmarks) {
    const source = item.id && sources.find(source => source.id === item.id);
    const label = item.view === 'functions' ? source?.text.split('\n')[item.line]?.match(/^\s*(0x[\da-f]+)/i)?.[1] : item.symbol;
    const row = label && lookup(label);
    if (row) row.bookmarked = true;
  }
  for (const item of names) {
    if (item.owner) continue;
    const row = lookup(item.from);
    if (row) { row.alias = item.to; byName.set(item.to, row); }
  }
  return { rows, lookup };
}

// Search locally first. Rank and bound the evidence before sending candidate
// numbers to the model. A model response can only refer to this local list.
export function featureCandidates(query, rows, sources) {
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])]
    .filter(term => !/^(the|a|an|is|it|find|where|does|and|to|this|how|that|what|for|from|can|file|app|application)$/.test(term)).slice(0, 24);
  const results = [];
  function push(label, detail, target) {
    const lower = label.toLowerCase(), body = detail.toLowerCase();
    const score = terms.reduce((n, word) => n + (lower.includes(word) ? 4 : body.includes(word) ? 1 : 0), 0);
    results.push({ label, detail, target, score });
  }
  for (const row of rows) {
    const label = [row.alias, row.name, row.address].filter(Boolean).join(' · ');
    const code = (row.pseudocode?.text || row.assembly?.text || '').slice(0, 4000);
    const pos = terms.map(term => code.toLowerCase().indexOf(term)).find(i => i >= 0);
    push(label, code.slice(Math.max(0, (pos || 0) - 80)).slice(0, 350), { symbol: row.address || row.name });
  }
  const seen = new Set();
  for (const source of sources) {
    if (source.view !== 'strings') continue;
    for (const [line, value] of source.text.split('\n').entries()) {
      const match = /^\s*(0x[\da-f]+):\s*(.+)/i.exec(value);
      if (!match || seen.has(value)) continue;
      seen.add(value);
      push(match[2].slice(0, 160), `String at ${match[1]}`, { source, line });
    }
  }
  return results.sort((a, b) => b.score - a.score).slice(0, 100);
}

// Keep each pane independent. Never infer a correspondence from line order.
export function instructions(text) {
  const rows = [];
  for (const [line, value] of text.split('\n').entries()) {
    const match = /^\s*(0x[\da-f]+):\s*([^;]+)/i.exec(value);
    if (match) rows.push({ line, address: BigInt(match[1]).toString(16), code: match[2].trim() });
  }
  return rows;
}

export function linePairs(assembly, pseudo) {
  const unique = new Map(), comments = new Map(), pairs = new Map();
  function add(map, text, line) {
    const key = text.trim().replace(/\s*,\s*/g, ',').replace(/\s+/g, ' ');
    map.set(key, map.has(key) ? null : line);
  }
  for (const row of instructions(assembly)) add(unique, row.code, row.line);
  for (const [line, text] of pseudo.split('\n').entries()) {
    const comment = /\/\/\s*([^/]+)$/.exec(text);
    if (comment) add(comments, comment[1], line);
  }
  for (const [code, line] of comments) if (line != null && unique.get(code) != null) pairs.set(line, unique.get(code));
  return pairs;
}

export function blocksFor(assembly) {
  const rows = instructions(assembly);
  const starts = new Set([0]);
  const byAddress = new Map(rows.map((row, i) => [row.address, i]));
  for (const [i, row] of rows.entries()) {
    const [op, ...rest] = row.code.toLowerCase().split(/\s+/);
    if (/^(?:ret[fnq]?|iretq?|br|jr|bx|ud2|hlt|trap)$/.test(op)) row.end = true;
    else if (/^(?:j[a-z]+|b(?:\.[a-z]+)?|cbnz|cbz|tbnz|tbz|loop\w*)$/.test(op)) {
      row.conditional = !/^(?:jmpq?|b)$/.test(op);
      const operand = rest.join(' ').split(',').at(-1).trim().replace(/^(short|near|far) /, '');
      const match = /^(?:0x)?([\da-f]+)h?$/.exec(operand);
      if (match) row.target = byAddress.get(BigInt(`0x${match[1]}`).toString(16));
      if (row.target != null) starts.add(row.target);
    } else continue;
    if (i + 1 < rows.length) starts.add(i + 1);
  }
  const blocks = [];
  for (const [i, row] of rows.entries()) {
    if (starts.has(i)) blocks.push({ address: row.address, rows: [], edges: [] });
    const block = blocks.at(-1);
    block.rows.push(row);
    if (row.conditional != null) block.edges.push({ label: row.conditional ? 'Taken' : 'Jump', address: rows[row.target]?.address });
    if (starts.has(i + 1) && !row.end && row.conditional !== false) block.edges.push({ label: row.conditional ? 'Fall through' : 'Next', address: rows[i + 1].address });
  }
  return blocks;
}

export function segments(text, limit = 18000) {
  const chunks = [];
  while (text.length > limit) {
    const slice = text.slice(0, limit);
    const logical = Math.max(slice.lastIndexOf('\n}'), slice.lastIndexOf('\n\n'), slice.lastIndexOf(';\n'));
    const newline = slice.lastIndexOf('\n');
    const size = logical > limit / 2 ? logical + 2 : newline > 0 ? newline + 1 : limit;
    chunks.push(text.slice(0, size));
    text = text.slice(size);
  }
  if (text) chunks.push(text);
  return chunks;
}

export function ownerOf(source, fn) {
  return fn?.address || fn?.name || source.symbol || source.id || '';
}

export function searchWorkspace(query, sources, marks, messages, aliases) {
  const groups = new Map();
  const term = query.trim().toLowerCase();
  if (!term) return groups;
  function add(group, text, target) {
    const index = text.toLowerCase().indexOf(term);
    if (index < 0) return;
    if (!groups.has(group)) groups.set(group, []);
    const list = groups.get(group);
    if (list.length < 50) list.push({ text: text.slice(Math.max(0, index - 50), index + term.length + 95), ...target });
  }
  for (const source of sources) {
    const group = ({ strings: 'Strings', functions: 'Functions', hex: 'Data' })[source.view] || 'Code';
    for (const [line, text] of source.text.split('\n').entries()) {
      add(/^0x[\da-f]+$/i.test(term) ? 'Addresses' : group, text, { target: { ...source, line } });
    }
  }
  for (const mark of marks) add('Bookmarks and comments', [mark.file, mark.symbol, mark.note].filter(Boolean).join(' · '), { mark });
  for (const [file, names] of aliases) for (const item of names) add('Names', `${item.from} → ${item.to}`, { target: { file, view: 'pseudocode', symbol: item.owner || item.from } });
  messages.forEach((m, message) => { if (typeof m.content === 'string') add('Chat', m.content, { message }); });
  return groups;
}

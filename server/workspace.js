const str = (v, max = 256) => typeof v === 'string' && v.length <= max;
const list = (v, limit, valid) => Array.isArray(v) && v.length <= limit && v.every(valid);
const alias = n => n && [n.from, n.to].every(s => str(s, 100) && /^[a-z_$][\w$]*$/i.test(s))
  && str(n.owner, 512) && str(n.reason, 400);
const mark = m => m && str(m.file, 4096) && ['pseudocode', 'assembly', 'functions', 'strings', 'hex'].includes(m.view)
  && Number.isSafeInteger(m.line) && m.line >= 0 && str(m.note ?? '', 300) && str(m.symbol ?? '')
  && str(m.id ?? '', 512) && (m.offset == null || Number.isSafeInteger(m.offset) && m.offset >= 0);

export function validWorkspace(value, files) {
  const paths = new Set(files.map(f => f.relPath));
  return value && list(value.files, 200, f => f && paths.has(f.path) && list(f.names, 2000, alias)
    && list(f.visits, 10000, v => v && str(v.name, 512) && str(v.address, 32)))
    && list(value.bookmarks, 2000, m => mark(m) && paths.has(m.file))
    && list(value.history, 100, h => h && Number.isSafeInteger(h.time) && typeof h.added === 'boolean'
      && paths.has(h.file) && (h.kind === 'name' ? alias(h.item) : h.kind === 'bookmark' && mark(h.item) && h.item.file === h.file));
}

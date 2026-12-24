import { button, element } from './workspaceViews.js';

export function createJournal({ api, session, files, bookmarks, data, notify, refresh }) {
  const paths = new Set(files.map(file => file.relPath));
  let revision = session.workspace?.revision || 0;
  const saved = session.workspace?.state;
  const history = saved?.history || [];
  let sending = false, queued, conflict = false;
  if (saved) {
    bookmarks.splice(0, bookmarks.length, ...saved.bookmarks.filter(m => paths.has(m.file)));
    for (const file of files) {
      const entry = saved.files.find(item => item.path === file.relPath);
      Object.assign(data(file.relPath), { names: entry?.names || [], visits: entry?.visits || [] });
    }
  }
  async function flush() {
    if (sending || conflict) return;
    sending = true;
    try {
      while (queued) {
        const state = queued;
        queued = null;
        const result = await api(`/api/sessions/${encodeURIComponent(session.id)}/workspace`, {
          method: 'PUT', body: JSON.stringify({ revision, state }), keepalive: JSON.stringify(state).length < 24000,
        });
        revision = result.revision;
      }
    } catch (err) {
      conflict = err.message.includes('another device');
      notify(`Workspace not synced. ${err.message}`);
    } finally { sending = false; }
  }
  function save() {
    queued = {
      files: [...paths].map(path => ({ path, ...data(path) })).filter(f => f.names.length || f.visits.length),
      bookmarks: bookmarks.filter(m => paths.has(m.file)), history: history.filter(h => paths.has(h.file)),
    };
    void flush();
  }
  function record(kind, file, item, added) {
    history.unshift({ time: Date.now(), kind, file, item, added });
    history.length = Math.min(100, history.length);
    save();
  }
  function draw(root) {
    root.replaceChildren(element('h3', 'Workspace history'));
    if (!history.length) root.append(element('p', 'Changes to names and bookmarks will appear here.'));
    const undo = h => {
      const list = h.kind === 'name' ? data(h.file).names : bookmarks;
      const pos = list.findIndex(item => JSON.stringify(item) === JSON.stringify(h.item));
      if (h.added && pos < 0 || !h.added && pos >= 0) return false;
      if (!h.added && h.kind === 'name' && list.some(n => (!n.owner || !h.item.owner || n.owner === h.item.owner) &&
        [n.from, n.to].some(name => name === h.item.from || name === h.item.to))) return false;
      if (h.added) list.splice(pos, 1); else list.unshift(h.item);
      return true;
    };
    for (const [i, h] of history.entries()) {
      const label = h.kind === 'name' ? `${h.item.from} → ${h.item.to}` : h.item.note || `Bookmark L${h.item.line + 1}`;
      const row = element('div', '', 'ws-row');
      const desc = element('div', `${h.added ? 'Added' : 'Removed'} ${label}`);
      desc.append(element('small', `${h.file} · ${new Date(h.time).toLocaleString()}`));
      row.append(desc, button('Undo', () => {
        if (!undo(h)) return notify('That change is already undone or conflicts with a newer change.');
        record(h.kind, h.file, h.item, !h.added);
        refresh(); draw(root);
      }));
      if (i) row.append(button('Restore here', () => {
        const newer = history.slice(0, i);
        for (const change of newer) if (undo(change)) history.unshift({ ...change, added: !change.added, time: Date.now() });
        history.length = Math.min(history.length, 100);
        save(); refresh(); draw(root);
      }));
      root.append(row);
    }
  }
  if (!revision && (bookmarks.length || [...paths].some(path => data(path).names.length || data(path).visits.length))) save();
  return { record, draw, save, updateFiles(files) {
    paths.clear();
    for (const file of files) paths.add(file.relPath);
  } };
}

function draftStore(storage) {
  const pending = new Map();
  return {
    get(id) {
      if (pending.has(id)) return pending.get(id);
      try { return storage.getItem(id) || ''; } catch { return ''; }
    },
    set(id, value) {
      try {
        if (value) storage.setItem(id, value);
        else storage.removeItem(id);
        pending.delete(id);
      } catch { pending.set(id, value); }
    },
  };
}

export function createChatDrafts(storage, tabStorage) {
  const key = (account, session) => `reva_draft_${encodeURIComponent(account)}_${encodeURIComponent(session)}`;
  const drafts = draftStore(storage);
  const selections = draftStore(tabStorage);
  return {
    get(account, session) {
      return account && session ? drafts.get(key(account, session)) : '';
    },
    getSelection(account, session) {
      if (!account || !session) return null;
      const id = key(account, session);
      // Never attach a snippet to a question changed in another tab.
      try {
        const saved = JSON.parse(selections.get(id) || 'null');
        if (saved?.text === drafts.get(id) && typeof saved.label === 'string' && typeof saved.body === 'string') {
          return { label: saved.label, body: saved.body };
        }
      } catch { /* Skip unreadable selections and keep the question. */ }
      return null;
    },
    set(account, session, text, selection = null) {
      if (!account || !session) return;
      const id = key(account, session);
      drafts.set(id, text);
      selections.set(id, selection ? JSON.stringify({ text, label: selection.label, body: selection.body }) : '');
    },
  };
}

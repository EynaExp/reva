// Folder-aware file collection for the upload view and the file panel.
//
// Browsers expose a dropped folder through three different APIs, newest first:
//   - DataTransferItem.webkitGetAsEntry()  (Chrome, Edge, Safari, Firefox)
//   - DataTransferItem.getAsFileSystemHandle() (Chromium, File System Access)
//   - DataTransfer.files                    (a flat list, no folder structure)
// Older browsers only provide the last one, so a folder drop degrades to its
// top-level files there. A folder picker (`<input webkitdirectory>`) needs none
// of this: it already reports relative paths through webkitRelativePath.

export const MAX_UPLOAD_FILES = 1000;

function readAllEntries(reader) {
  return new Promise((resolve, reject) => {
    const all = [];
    const read = () => reader.readEntries((batch) => {
      if (!batch.length) return resolve(all);
      all.push(...batch);
      read();
    }, reject);
    read();
  });
}

function readAllDirectoryEntries(directory) {
  // FileSystemDirectoryReader.readEntries() may return entries in several
  // batches; keep reading until it reports an empty batch.
  return readAllEntries(directory);
}

function push(state, file, path) {
  if (state.out.length >= state.limit) {
    state.full = true;
    return;
  }
  state.out.push({ file, path });
  if (state.count) state.count(state.out.length);
}

async function walkEntry(entry, prefix, state) {
  if (state.full) return;
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    push(state, file, `${prefix}${file.name}`);
    return;
  }
  if (!entry.isDirectory) return;
  const children = await readAllDirectoryEntries(entry.createReader());
  const base = `${prefix}${entry.name}/`;
  for (const child of children) {
    if (state.full) return;
    await walkEntry(child, base, state);
  }
}

async function walkHandle(handle, prefix, state) {
  if (state.full) return;
  if (handle.kind === 'file') {
    const file = await handle.getFile();
    push(state, file, `${prefix}${file.name}`);
    return;
  }
  if (handle.kind !== 'directory') return;
  const base = `${prefix}${handle.name}/`;
  for await (const child of handle.values()) {
    if (state.full) return;
    await walkHandle(child, base, state);
  }
}

function fileItems(files, state) {
  for (const file of files || []) {
    if (state.full) break;
    push(state, file, file.webkitRelativePath || file.name);
  }
}

/** Collect a `<input type=file>` selection (single, multiple or webkitdirectory). */
export function collectFileList(files, { limit = MAX_UPLOAD_FILES, count } = {}) {
  const state = { out: [], limit, full: false, count };
  fileItems(files, state);
  const list = Array.from(files || []);
  const relative = list.find((file) => file.webkitRelativePath?.includes('/'));
  return {
    items: state.out,
    truncated: state.full || list.length > state.out.length,
    folder: relative ? relative.webkitRelativePath.split('/')[0] : '',
    total: list.length,
  };
}

/**
 * Collect everything in a drop, expanding folders recursively. Returns
 * `{ items, truncated, folder, total }` where `items` are `{ file, path }`.
 * `folder` fires once with a directory's name so the UI can show progress
 * while a large tree is being read.
 */
export async function collectDrop(dataTransfer, { limit = MAX_UPLOAD_FILES, count, folder: onFolder } = {}) {
  const state = { out: [], limit, full: false, count };
  const items = Array.from(dataTransfer?.items || []);

  // webkitGetAsEntry must be called while the drop event is still being
  // dispatched; do it synchronously before any await.
  const entries = [];
  for (const item of items) {
    if (item.kind && item.kind !== 'file') continue;
    try {
      const entry = item.webkitGetAsEntry?.();
      if (entry) entries.push(entry);
    } catch { /* fall back below */ }
  }

  let folder = '';
  if (entries.length) {
    for (const entry of entries) {
      if (state.full) break;
      if (entry.isDirectory && !folder) {
        folder = entry.name;
        onFolder?.(folder);
      }
      await walkEntry(entry, '', state);
    }
  } else {
    const pending = [];
    for (const item of items) {
      if (item.kind && item.kind !== 'file') continue;
      try {
        const promise = item.getAsFileSystemHandle?.();
        if (promise) pending.push(promise.catch(() => null));
      } catch { /* fall back below */ }
    }
    const handles = pending.length ? (await Promise.all(pending)).filter(Boolean) : [];
    if (handles.length) {
      for (const handle of handles) {
        if (state.full) break;
        if (handle.kind === 'directory' && !folder) {
          folder = handle.name;
          onFolder?.(folder);
        }
        await walkHandle(handle, '', state);
      }
    } else {
      fileItems(dataTransfer?.files, state);
    }
  }

  return { items: state.out, truncated: state.full, folder, total: state.out.length };
}

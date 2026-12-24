import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

export function snapshotSessionDb(directory) {
  const snapshot = fs.mkdtempSync('/tmp/reva-db-backup-');
  try {
    const db = new DatabaseSync(path.join(directory, 'sessions.sqlite'), { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout=5000');
      db.prepare('VACUUM INTO ?').run(path.join(snapshot, 'sessions.sqlite'));
    } finally { db.close(); }
    fs.chmodSync(path.join(snapshot, 'sessions.sqlite'), 0o600);
    return snapshot;
  } catch (err) { fs.rmSync(snapshot, { recursive: true, force: true }); throw err; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(snapshotSessionDb(process.env.REVA_DATA_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data')));
}

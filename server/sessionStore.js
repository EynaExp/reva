import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const DATA = process.env.REVA_DATA_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');

export function createSessionStore(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'sessions.sqlite');
  const db = new DatabaseSync(file);
  fs.chmodSync(file, 0o600);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT);');
  const put = db.prepare('INSERT INTO sessions(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data');
  const get = db.prepare('SELECT data FROM sessions WHERE id=?');
  db.exec(`CREATE TABLE IF NOT EXISTS workspaces (
    session TEXT, account TEXT, revision INTEGER NOT NULL, data TEXT NOT NULL,
    PRIMARY KEY(session,account));
    CREATE TRIGGER IF NOT EXISTS clear_workspaces AFTER DELETE ON sessions
    BEGIN DELETE FROM workspaces WHERE session=old.id; END;`);
  const read = db.prepare('SELECT revision,data FROM workspaces WHERE session=? AND account=?');
  const insert = db.prepare('INSERT OR IGNORE INTO workspaces VALUES (?,?,1,?)');
  const update = db.prepare('UPDATE workspaces SET data=?,revision=revision+1 WHERE session=? AND account=? AND revision=?');
  const legacy = path.join(directory, 'sessions.json');
  if (!db.prepare("SELECT 1 FROM metadata WHERE key='json_migrated'").get()) {
    // Keep the original JSON as a recovery copy; malformed data must stop migration rather than erase it.
    const records = fs.existsSync(legacy) ? JSON.parse(fs.readFileSync(legacy, 'utf8')) : [];
    if (!Array.isArray(records)) throw new Error('Invalid legacy sessions.json; migration stopped.');
    db.exec('BEGIN');
    try {
      for (const record of records) db.prepare('INSERT OR IGNORE INTO sessions(id,data) VALUES(?,?)').run(record.id, JSON.stringify(record));
      db.prepare("INSERT INTO metadata(key,value) VALUES('json_migrated','1')").run();
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  }
  return {
    workspace(id, account) {
      const row = read.get(id, account);
      return row ? { revision: row.revision, state: JSON.parse(row.data) } : { revision: 0 };
    },
    saveWorkspace(id, account, revision, json) {
      return (revision ? update.run(json, id, account, revision) : insert.run(id, account, json)).changes === 1;
    },
    listRecords: () => db.prepare('SELECT data FROM sessions ORDER BY rowid').all().map(row => JSON.parse(row.data)),
    findRecord: id => { const row = get.get(id); return row ? JSON.parse(row.data) : null; },
    saveRecord(record) {
      if (record.deleted) return null;
      const { busy, mcp, extraMcps, deleted, ...persisted } = record;
      const next = { ...persisted, updatedAt: new Date().toISOString() };
      put.run(record.id, JSON.stringify(next));
      return next;
    },
    removeRecord: id => db.prepare('DELETE FROM sessions WHERE id=?').run(id),
    close: () => db.close(),
  };
}

let store;
const current = () => store ||= createSessionStore(DATA);
export const listRecords = () => current().listRecords();
export const findRecord = id => current().findRecord(id);
export const saveRecord = record => current().saveRecord(record);
export const removeRecord = id => current().removeRecord(id);
export const workspaceFor = (id, account) => current().workspace(id, account);
export const saveWorkspace = (...args) => current().saveWorkspace(...args);

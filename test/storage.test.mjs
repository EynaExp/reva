import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSessionStore } from '../server/sessionStore.js';
import { appendLog, readLogTail } from '../server/boundedLog.js';
import { snapshotSessionDb } from '../server/backupStore.js';
import { DatabaseSync } from 'node:sqlite';

test('SQLite migrates JSON once, preserves metadata, and excludes runtime clients', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-store-test-'));
  let store;
  try {
    fs.writeFileSync(path.join(dir, 'sessions.json'), JSON.stringify([{ id: 'old', chatHistory: [{ role: 'assistant', content: 'Legacy' }] }]));
    store = createSessionStore(dir);
    assert.equal(store.findRecord('old').chatHistory[0].content, 'Legacy');
    const cycle = {}; cycle.self = cycle;
    store.saveRecord({ id: 'new', busy: true, mcp: cycle, extraMcps: [cycle], chatHistory: [{ model: 'real', usage: { total_tokens: 4 } }] });
    assert.equal(store.findRecord('new').mcp, undefined);
    store.removeRecord('old');
    store.close(); store = createSessionStore(dir);
    assert.equal(store.findRecord('old'), null, 'deleted legacy sessions must not reappear');
    assert.equal(store.findRecord('new').chatHistory[0].model, 'real');
    const snapshot = snapshotSessionDb(dir);
    try {
      const copy = new DatabaseSync(path.join(snapshot, 'sessions.sqlite'), { readOnly: true });
      assert.equal(JSON.parse(copy.prepare('SELECT data FROM sessions WHERE id=?').get('new').data).chatHistory[0].model, 'real');
      assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      copy.close();
    } finally { fs.rmSync(snapshot, { recursive: true, force: true }); }
    store.saveRecord({ id: 'new', deleted: true });
    assert.equal(store.findRecord('new').chatHistory[0].usage.total_tokens, 4);
    assert.ok(fs.existsSync(path.join(dir, 'sessions.json')));
  } finally { store?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('log rotation retains a bounded history and tails across a rotation', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-log-test-'));
  try {
    const file = path.join(dir, 'audit.log');
    for (let i = 0; i < 20; i++) appendLog(file, { index: i, text: 'x'.repeat(50) }, 200, 2);
    assert.ok(fs.statSync(file).size <= 200);
    assert.equal(fs.existsSync(file + '.3'), false);
    const tail = readLogTail(file, 3);
    assert.deepEqual(tail.map(e => e.index), [19, 18, 17]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

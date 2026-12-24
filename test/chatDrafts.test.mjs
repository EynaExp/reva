import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatDrafts } from '../public/chatDrafts.js';

test('Inspector selections follow their own draft across reloads, edits, tabs and removal', () => {
  function store() {
    const data = new Map();
    return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  }
  const local = store(), tab = store();
  const selection = { label: 'example.c · Line 2', body: 'return 0;' };
  const drafts = createChatDrafts(local, tab);
  drafts.set('alice', 'one', '', selection);
  assert.deepEqual(createChatDrafts(local, tab).getSelection('alice', 'one'), selection);
  drafts.set('alice', 'one', 'What is returned?', selection);
  assert.equal(drafts.getSelection('bob', 'one'), null);
  assert.equal(drafts.getSelection('alice', 'two'), null);
  const secondTab = createChatDrafts(local, store());
  assert.equal(secondTab.getSelection('alice', 'one'), null);
  secondTab.set('alice', 'one', 'Another question');
  assert.equal(drafts.getSelection('alice', 'one'), null);
  drafts.set('alice', 'one', 'A new question', selection);
  drafts.set('alice', 'one', 'A new question');
  assert.equal(createChatDrafts(local, tab).getSelection('alice', 'one'), null);
});

test('drafts survive reopening, stay isolated by account/session and tolerate unavailable storage', () => {
  const data = new Map();
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  const drafts = createChatDrafts(storage);
  drafts.set('alice', 'first', 'unfinished A');
  drafts.set('alice', 'second', 'unfinished B');
  drafts.set('bob', 'first', 'private draft');
  assert.equal(createChatDrafts(storage).get('alice', 'first'), 'unfinished A');
  drafts.set('alice', 'first', '');
  assert.equal(drafts.get('alice', 'first'), '');
  assert.equal(drafts.get('alice', 'second'), 'unfinished B');
  assert.equal(drafts.get('bob', 'first'), 'private draft');
  const unavailable = createChatDrafts({ getItem() { throw Error(); }, setItem() { throw Error(); }, removeItem() { throw Error(); } });
  unavailable.set('a', 'b', 'still here');
  assert.equal(unavailable.get('a', 'b'), 'still here');
});

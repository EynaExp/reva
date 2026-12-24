import test from 'node:test';
import assert from 'node:assert/strict';
import { createSandboxQuota } from '../server/sandboxQuota.js';

test('concurrent starts reserve capacity, count live sessions once, and release failed starts', async () => {
  const sessions = new Map();
  const quota = createSandboxQuota(sessions, () => 1);
  const release = quota.reserve('alice', 'first');
  assert.throws(() => quota.reserve('alice', 'second'), { status: 409, code: 'SANDBOX_LIMIT_REACHED' });
  assert.throws(() => quota.reserve('alice', 'first'), /already in progress/);
  const other = quota.reserve('bob', 'independent');
  other();
  sessions.set('first', { id: 'first', ownerId: 'alice', mcp: {} });
  assert.equal(quota.usage('alice').online, 1);
  release();
  assert.throws(() => quota.reserve('alice', 'second'), /limit reached/);
  sessions.get('first').mcp = null;
  sessions.get('first').stopping = true;
  assert.throws(() => quota.reserve('alice', 'first'), /already in progress/);
  assert.throws(() => quota.reserve('alice', 'second'), /limit reached/);
  sessions.get('first').stopping = false;
  const failed = quota.reserve('alice', 'second');
  await Promise.resolve(); // simulate a start that yields then fails
  failed();
  const retried = quota.reserve('alice', 'third');
  retried();
  assert.equal(quota.usage('alice').online, 0);
});

test('lowering a cap blocks starts without blocking a live sandbox upgrade; zero is unlimited', () => {
  let max = 1;
  const sessions = new Map([['live', { id: 'live', ownerId: 'alice', mcp: {} }]]);
  const quota = createSandboxQuota(sessions, () => max);
  const upgrade = quota.reserve('alice', 'live');
  sessions.get('live').mcp = null;
  assert.throws(() => quota.reserve('alice', 'new'), /limit reached/);
  sessions.get('live').mcp = {};
  upgrade();
  max = 0;
  const release = quota.reserve('alice', 'new');
  assert.deepEqual(quota.usage('alice'), { online: 2, max: 0 });
  release();
});

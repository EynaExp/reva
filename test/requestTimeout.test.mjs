import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequestTimeout } from '../server/qa.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('provider activity resets the idle timeout', async () => {
  const timeout = createRequestTimeout(undefined, { idleMs: 200, maxMs: 5_000 });
  try {
    for (let index = 0; index < 8; index++) {
      await sleep(50);
      timeout.touch();
    }
    assert.equal(timeout.signal.aborted, false, 'streaming activity must keep the request alive');
    assert.equal(timeout.reason(), '');
  } finally {
    timeout.cleanup();
  }
});

test('a silent provider is aborted after the idle window', async () => {
  const timeout = createRequestTimeout(undefined, { idleMs: 80, maxMs: 5_000 });
  try {
    await sleep(160);
    assert.equal(timeout.signal.aborted, true);
    assert.equal(timeout.reason(), 'idle');
  } finally {
    timeout.cleanup();
  }
});

test('the absolute cap still ends a request that keeps streaming', async () => {
  const timeout = createRequestTimeout(undefined, { idleMs: 5_000, maxMs: 80 });
  try {
    await sleep(160);
    assert.equal(timeout.signal.aborted, true);
    assert.equal(timeout.reason(), 'max');
  } finally {
    timeout.cleanup();
  }
});

test('the caller can still abort an active request', () => {
  const controller = new AbortController();
  const timeout = createRequestTimeout(controller.signal, { idleMs: 5_000, maxMs: 5_000 });
  try {
    controller.abort();
    assert.equal(timeout.signal.aborted, true);
    assert.equal(timeout.reason(), 'caller');
  } finally {
    timeout.cleanup();
  }
});

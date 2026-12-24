import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { ENTROPY_SCRIPT, entropyChart } from '../server/entropy.js';

function fixture(t, bytes, windowSize = 4096) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-entropy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, 'sample.bin');
  fs.writeFileSync(target, bytes);
  const run = (file = target) => JSON.parse(execFileSync('python3', ['-I', '-S', '-c', ENTROPY_SCRIPT, file, String(windowSize), root], { encoding: 'utf8', cwd: root, env: { ...process.env, PYTHONPATH: root }, stdio: ['ignore', 'pipe', 'pipe'] }));
  return { root, target, run };
}

test('entropy computes zero for uniform bytes and eight for a balanced byte distribution', t => {
  const zero = fixture(t, Buffer.alloc(4096));
  assert.equal(zero.run().overallEntropy, 0);
  const bytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 256));
  const result = fixture(t, bytes).run();
  assert.equal(result.overallEntropy, 8);
  assert.deepEqual(result.points, [[0, 8]]);
  assert.equal(result.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
  const chart = entropyChart(result);
  assert.equal(chart.yMin, 0);
  assert.equal(chart.yMax, 8);
  assert.equal(chart.xFormat, 'hex');
});

test('entropy covers every byte, includes the short final window and bounds output', t => {
  const bytes = Buffer.concat([Buffer.alloc(4096), Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 256)), Buffer.alloc(33)]);
  const result = fixture(t, bytes).run();
  assert.deepEqual(result.points, [[0, 0], [4096, 8], [8192, 0]]);
  assert.equal(result.size, bytes.length);
  assert.equal(result.windowSize, 4096);
  const large = fixture(t, Buffer.alloc(256 * 300), 256).run();
  assert.equal(large.points.length, 128);
  assert.equal(large.windowSize, 600);
  assert.equal(large.requestedWindowSize, 256);
  assert.equal(entropyChart(large).series[0].points.length, 128);
});

test('entropy never imports Python modules supplied alongside the sample', t => {
  const { root, run } = fixture(t, Buffer.alloc(4096));
  for (const name of ['hashlib.py', 'collections.py', 'json.py', 'sitecustomize.py']) fs.writeFileSync(path.join(root, name), 'raise RuntimeError("Uploaded code must not run")');
  assert.equal(run().overallEntropy, 0);
});

test('entropy rejects empty files, escaping symlinks, directories and invalid windows', t => {
  const { root, target, run } = fixture(t, Buffer.alloc(0));
  assert.throws(() => run(), /entropy is undefined/);
  assert.throws(() => run(root), /regular file/);
  const link = path.join(root, 'outside.bin');
  fs.symlinkSync('/etc/passwd', link);
  assert.throws(() => run(link), /must remain inside/);
  const self = path.join(root, 'alias.bin');
  fs.symlinkSync(target, self);
  assert.throws(() => run(self), /symbolic links/);
  assert.throws(() => fixture(t, Buffer.alloc(8), 1).run(), /windowSize/);
});

test('entropy refuses oversized or inconsistent results rather than plotting them', t => {
  const { target, run } = fixture(t, Buffer.alloc(1));
  fs.truncateSync(target, 268435457);
  assert.throws(() => run(), /up to 256 MiB/);
  const base = { size: 4096, windowSize: 4096, overallEntropy: 8, points: [[0, 8]] };
  for (const result of [{ ...base, overallEntropy: 9 }, { ...base, points: [[0, 10]] }, { ...base, points: [[1, 8]] }, { ...base, size: 8192 }, { ...base, points: [] }]) assert.throws(() => entropyChart(result));
});

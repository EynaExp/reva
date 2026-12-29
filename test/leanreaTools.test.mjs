import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-leanrea-tools-'));
const bin = path.join(root, 'bin');
fs.mkdirSync(bin);
const callsFile = path.join(root, 'calls.jsonl');
const outputFile = path.join(root, 'output.txt');
fs.writeFileSync(outputFile, '');
fs.writeFileSync(path.join(bin, 'docker'), `#!/usr/bin/env node
const fs=require('node:fs');const args=process.argv.slice(2);
fs.appendFileSync(process.env.LEANREA_FAKE_CALLS,JSON.stringify(args)+'\\n');
process.stdout.write(fs.readFileSync(process.env.LEANREA_FAKE_OUTPUT,'utf8'));
`);
fs.chmodSync(path.join(bin, 'docker'), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.LEANREA_FAKE_CALLS = callsFile;
process.env.LEANREA_FAKE_OUTPUT = outputFile;
const { runLeanreaTool, safeInputTarget, leanreaToolDefinitions, sandboxInstallArgs } = await import('../server/leanreaTools.js');
const session = {
  container: { sandbox: 'reva-sbx-tools', mcp: 'reva-mcp-tools' },
  analysis: { activeTarget: '/workspace/input/sample.bin' },
};
const calls = () => fs.readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
const reset = (output) => { fs.writeFileSync(callsFile, ''); fs.writeFileSync(outputFile, output); };

test('leanrea_entropy reads the active file in the sandbox and returns an inline graph', async () => {
  reset(JSON.stringify({ size: 4096, windowSize: 4096, overallEntropy: 8, sha256: 'a'.repeat(64), points: [[0, 8]] }));
  const result = await runLeanreaTool(session, 'leanrea_entropy');
  assert.equal(result.ok, true);
  assert.match(result.text, /Overall Shannon entropy: 8 bits\/byte/);
  assert.match(result.text, /```reva-chart/);
  assert.match(result.text, /High entropy alone does not prove/);
  const args = calls()[0];
  assert.equal(args[1], 'reva-sbx-tools');
  assert.equal(args[2], 'python3');
  assert.deepEqual(args.slice(3, 6), ['-I', '-S', '-c']);
  assert.equal(args.at(-3), '/workspace/input/sample.bin');
  assert.equal(args.at(-2), '4096');
  assert.equal(args.at(-1), '/workspace/input');
  assert.ok(leanreaToolDefinitions.some(tool => tool.name === 'leanrea_entropy'));
});

test('leanrea_entropy rejects unsafe paths and windows without launching a command', async () => {
  for (const args of [{ path: '/etc/passwd' }, { path: '../outside.bin' }, { windowSize: 1 }, { windowSize: 4096.5 }, { windowSize: '4096' }]) {
    reset('');
    assert.equal((await runLeanreaTool(session, 'leanrea_entropy', args)).ok, false);
    assert.equal(calls().length, 0);
  }
  reset('not valid JSON');
  assert.equal((await runLeanreaTool(session, 'leanrea_entropy')).ok, false);
});

test('leanrea_grep defaults to a valid numeric context', async () => {
  reset('1:REVA_TEST_42\n');
  const result = await runLeanreaTool(session, 'leanrea_grep', { pattern: 'REVA_TEST_42' });
  assert.equal(result.ok, true);
  assert.ok(calls().some(args => String(args.at(-1)).includes('-C 2')), 'default context is -C 2');
  assert.ok(!calls().some(args => String(args.at(-1)).includes('NaN')), 'no NaN context reaches grep');
});

test('sandbox_install installs pip and apt packages as root so they survive sandbox restarts', () => {
  const pip = sandboxInstallArgs('pip', 'dnfile dncil', 'reva-sbx-tools');
  assert.deepEqual(pip.slice(0, 6), ['exec', '-u', 'root', '-w', '/workspace/work', 'reva-sbx-tools']);
  const pipCommand = pip.at(-1);
  assert.match(pipCommand, /python3 -m pip install --quiet --break-system-packages dnfile dncil/);
  assert.doesNotMatch(pipCommand, /--user/);
  const apt = sandboxInstallArgs('apt', 'mono-utils', 'reva-sbx-tools');
  assert.deepEqual(apt.slice(0, 6), ['exec', '-u', 'root', '-w', '/workspace/work', 'reva-sbx-tools']);
  assert.match(apt.at(-1), /apt-get .*install -y -qq --no-install-recommends mono-utils/);
});
test('leanrea_disasm reports a failed dump instead of a fake success', async () => {
  reset('1 /workspace/input/sample.bin.leanrea-dis.txt\nobjdump: /workspace/input/sample.bin: Permission denied\n');
  const result = await runLeanreaTool(session, 'leanrea_disasm', {});
  assert.equal(result.ok, false);
  assert.match(result.text, /Permission denied|Disassembly failed/);
});

test('leanrea_checksec reports ELF hardening indicators without executing the target', async () => {
  reset([
    '--- ELF HEADER ---',
    '  Type: DYN (Position-Independent Executable file)',
    '  Machine: Advanced Micro Devices X86-64',
    '--- PROGRAM HEADERS ---',
    '  INTERP 0x000318 0x0000000000000318 0x0000000000000318 0x00001c 0x00001c R 0x1',
    '      [Requesting program interpreter: /lib64/ld-linux-x86-64.so.2]',
    '  GNU_STACK 0x000000 0x0000000000000000 0x0000000000000000 0x000000 0x000000 RW 0x10',
    '  GNU_RELRO 0x002df0 0x0000000000003df0 0x0000000000003df0 0x000210 0x000210 R 0x1',
    '--- DYNAMIC FLAGS ---',
    ' 0x000000006ffffffb (FLAGS_1) Flags: NOW PIE',
    '--- PROTECTOR SYMBOLS ---',
    '  1: 0000000000000000     0 FUNC GLOBAL DEFAULT UND __stack_chk_fail@GLIBC_2.4 (2)',
    '  2: 0000000000000000     0 FUNC GLOBAL DEFAULT UND __printf_chk@GLIBC_2.3.4 (3)',
  ].join('\n'));

  const result = await runLeanreaTool(session, 'leanrea_checksec', {});
  assert.equal(result.ok, true);
  assert.match(result.text, /PIE: Likely yes/);
  assert.match(result.text, /NX: Enabled/);
  assert.match(result.text, /RELRO: Full/);
  assert.match(result.text, /Stack canary: Detected/);
  assert.match(result.text, /__printf_chk/);
  assert.match(result.text, /binary was not executed/);
  assert.ok(leanreaToolDefinitions.some((tool) => tool.name === 'leanrea_checksec'));
  assert.ok(calls()[0].some((arg) => String(arg).includes('readelf -hW')));
  assert.ok(calls()[0].includes('/workspace/input/sample.bin'));
});

test('leanrea_checksec distinguishes executable stack and handles non-ELF targets', async () => {
  reset([
    '--- ELF HEADER ---',
    '  Type: EXEC (Executable file)',
    '  Machine: Advanced Micro Devices X86-64',
    '--- PROGRAM HEADERS ---',
    '  GNU_STACK 0x000000 0x0000000000000000 0x0000000000000000 0x000000 0x000000 RWE 0x10',
  ].join('\n'));
  const unsafe = await runLeanreaTool(session, 'leanrea_checksec', {});
  assert.equal(unsafe.ok, true);
  assert.match(unsafe.text, /PIE: No/);
  assert.match(unsafe.text, /NX: Disabled/);
  assert.match(unsafe.text, /RELRO: None detected/);
  assert.match(unsafe.text, /Stack canary: Not detected/);

  reset('readelf: Error: Not an ELF file - it has the wrong magic bytes at the start');
  const nonElf = await runLeanreaTool(session, 'leanrea_checksec', {});
  assert.equal(nonElf.ok, false);
  assert.match(nonElf.text, /require an ELF file/);
});

test('active targets are revalidated before shell-backed local tools use them', () => {
  assert.equal(safeInputTarget('/workspace/input/ok.bin'), '/workspace/input/ok.bin');
  assert.equal(safeInputTarget('/workspace/input/../work/escape'), null);
  assert.equal(safeInputTarget('/workspace/input/ok;id'), null);
});

test('leanrea_ropgadget passes validated options and bounds gadget output', async () => {
  reset('0x401000 : pop rdi ; ret\n0x401002 : ret\n');
  const result = await runLeanreaTool(session, 'leanrea_ropgadget', {
    only: 'pop|ret', depth: 5, limit: 10, range: '0x401000-0x402000',
  });
  assert.equal(result.ok, true);
  assert.match(result.text, /pop rdi ; ret/);
  assert.ok(leanreaToolDefinitions.some((tool) => tool.name === 'leanrea_ropgadget'));
  const call = calls().find((args) => args.includes('reva-rop'));
  assert.ok(call, 'ROPgadget command was launched');
  assert.equal(call[1], 'reva-sbx-tools');
  assert.ok(call.includes('--binary'));
  assert.ok(call.includes('/workspace/input/sample.bin'));
  assert.ok(call.includes('--only'));
  assert.ok(call.includes('pop|ret'));
  assert.ok(call.includes('--range'));
  assert.ok(call.includes('0x401000-0x402000'));
  assert.ok(call.some((arg) => String(arg).includes('head -n 10')));

  for (const args of [{ depth: 0 }, { depth: 31 }, { limit: 501 }, { range: '0x2000-0x1000' }, { range: 'main' }]) {
    reset('');
    assert.equal((await runLeanreaTool(session, 'leanrea_ropgadget', args)).ok, false);
    assert.equal(calls().length, 0);
  }
  reset('');
  await assert.rejects(runLeanreaTool(session, 'leanrea_ropgadget', { path: '../escape' }));
  assert.equal(calls().length, 0);
});

test('leanrea_one_gadget runs the one_gadget CLI on a libc target', async () => {
  reset('0xebcf1 execve("/bin/sh", r10, [rbp-0x70])\nconstraints:\n  [r10] == NULL\n');
  const result = await runLeanreaTool(session, 'leanrea_one_gadget', { limit: 30 });
  assert.equal(result.ok, true);
  assert.match(result.text, /0xebcf1/);
  assert.match(result.text, /constraints:/);
  assert.ok(leanreaToolDefinitions.some((tool) => tool.name === 'leanrea_one_gadget'));
  const call = calls().find((args) => args.includes('reva-one-gadget'));
  assert.ok(call);
  assert.equal(call[1], 'reva-sbx-tools');
  assert.equal(call[2], 'sh');
  assert.ok(call.some((arg) => String(arg).includes('one_gadget "$1"')));
  assert.ok(call.some((arg) => String(arg).includes('head -n 30')));
  assert.equal(call.at(-1), '/workspace/input/sample.bin');

  for (const args of [{ limit: 0 }, { limit: 401 }, { limit: 2.5 }]) {
    reset('');
    assert.equal((await runLeanreaTool(session, 'leanrea_one_gadget', args)).ok, false);
    assert.equal(calls().length, 0);
  }
});

test('leanrea_binwalk scans and optionally extracts under the persistent work volume', async () => {
  reset('DECIMAL       HEXADECIMAL     DESCRIPTION\n0             0x0             gzip compressed data\n');
  const scan = await runLeanreaTool(session, 'leanrea_binwalk', {});
  assert.equal(scan.ok, true);
  assert.match(scan.text, /gzip compressed data/);
  assert.ok(calls().some((args) => args[1] === 'reva-sbx-tools' && args.includes('binwalk') && args.includes('/workspace/input/sample.bin')));

  const extractSession = { ...session, container: { ...session.container, volume: 'vol', workVolume: 'wvol' } };
  reset('/workspace/work\n--- EXTRACTED FILES ---\n12\t./squashfs-root/etc/passwd\n');
  const extracted = await runLeanreaTool(extractSession, 'leanrea_binwalk', { extract: true });
  assert.equal(extracted.ok, true);
  assert.match(extracted.text, /Extraction directory: \/workspace\/work\/binwalk\/binwalk-/);
  const extractCall = calls().find((args) => args.includes('reva-binwalk'));
  assert.ok(extractCall, 'binwalk extract command was launched');
  assert.ok(extractCall.some((arg) => String(arg).includes('binwalk -e')));
  assert.ok(extractCall.includes('/workspace/input/sample.bin'));
  assert.ok(extractCall.some((arg) => String(arg).startsWith('/workspace/work/binwalk/binwalk-')));
});

test('leanrea_xxd dumps bounded byte ranges with parsed offsets', async () => {
  reset('00000010: 7f45 4c46 0201 0100 0000 0000 0000 0000  .ELF............\n');
  const result = await runLeanreaTool(session, 'leanrea_xxd', { offset: '0x10', length: 64 });
  assert.equal(result.ok, true);
  assert.match(result.text, /@ 0x10, 64 bytes/);
  assert.match(result.text, /7f45 4c46/);
  const call = calls().find((args) => args.includes('xxd'));
  assert.deepEqual(call, ['exec', 'reva-sbx-tools', 'xxd', '-s', '16', '-l', '64', '/workspace/input/sample.bin']);
  assert.ok(leanreaToolDefinitions.some((tool) => tool.name === 'leanrea_xxd'));

  for (const args of [{ offset: -1 }, { offset: 'abc' }, { length: 0 }, { length: 9000 }, { length: 1.5 }]) {
    reset('');
    assert.equal((await runLeanreaTool(session, 'leanrea_xxd', args)).ok, false);
    assert.equal(calls().length, 0);
  }
});

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

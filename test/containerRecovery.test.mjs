import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-container-recovery-'));
const bin = path.join(root, 'bin');
fs.mkdirSync(bin);
const stateFile = path.join(root, 'docker-state.json');
const callsFile = path.join(root, 'docker-calls.jsonl');
fs.writeFileSync(stateFile, JSON.stringify({ volumes: [], containers: {} }));
fs.writeFileSync(path.join(bin, 'docker'), `#!/usr/bin/env node
const fs=require('node:fs');
const args=process.argv.slice(2);const state=JSON.parse(fs.readFileSync(process.env.DOCKER_FAKE_STATE,'utf8'));
fs.appendFileSync(process.env.DOCKER_FAKE_CALLS,JSON.stringify(args)+'\\n');
const out=s=>process.stdout.write(s);const fail=s=>{process.stderr.write(s+'\\n');process.exit(1)};
if(args[0]==='volume'&&args[1]==='inspect'){if(!state.volumes.includes(args.at(-1)))fail('no such volume');out('[]\\n');}
else if(args[0]==='volume'&&args[1]==='create'){if(!state.volumes.includes(args[2]))state.volumes.push(args[2]);fs.writeFileSync(process.env.DOCKER_FAKE_STATE,JSON.stringify(state));out(args[2]+'\\n');}
else if((args[0]==='container'&&args[1]==='inspect')||args[0]==='inspect'){const name=args.at(-1);if(!state.containers[name])fail('no such container');const fmt=args.includes('-f')?args[args.indexOf('-f')+1]:'';out(fmt.includes('State.Running')?String(state.containers[name].running)+'\\n':fmt.includes('HostConfig.NetworkMode')?'none\\n':'{}\\n');}
else if(args[0]==='run'){const name=args[args.indexOf('--name')+1];state.containers[name]={running:true,args};fs.writeFileSync(process.env.DOCKER_FAKE_STATE,JSON.stringify(state));out('container-id\\n');}
else if(args[0]==='rm'){const name=args.at(-1);delete state.containers[name];fs.writeFileSync(process.env.DOCKER_FAKE_STATE,JSON.stringify(state));}
else if(args[0]==='exec'){if(args[2]==='test'&&args[3]==='-r'&&Array.isArray(state.unreadable)&&state.unreadable.includes(args.at(-1)))fail('permission denied');}
else if(args[0]==='cp'){const src=args[1],dst=args[2];if(src.includes(':')){fs.writeFileSync(dst,'restored bytes');}else if(dst.includes(':')){if(!fs.existsSync(src))fail('no such file');}else fail('unexpected cp');}
else if(args[0]==='start'){const name=args.at(-1);if(!state.containers[name])fail('No such container: '+name);state.containers[name].running=true;fs.writeFileSync(process.env.DOCKER_FAKE_STATE,JSON.stringify(state));out(name+'\\n');}
else fail('unexpected docker command: '+args.join(' '));
`);
fs.chmodSync(path.join(bin, 'docker'), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.DOCKER_FAKE_STATE = stateFile;
process.env.DOCKER_FAKE_CALLS = callsFile;
process.env.REVA_DATA_DIR = path.join(root, 'data');
const { startSandbox } = await import('../server/container.js');

const fixture = () => ({
  sandbox: 'reva-sbx-restore1', mcp: 'reva-mcp-restore1',
  volume: 'reva-vol-restore1', workVolume: 'reva-work-restore1',
  sandboxImage: 'reva-sandbox:test', network: false,
});
const calls = () => fs.readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
const saveState = value => { fs.writeFileSync(stateFile, JSON.stringify(value)); fs.writeFileSync(callsFile, ''); };

test('resume recreates both missing containers when the persistent file volume survives', async () => {
  saveState({ volumes: ['reva-vol-restore1'], containers: {} });
  const info = fixture();
  const status = await startSandbox(info);
  assert.equal(status.running, true);
  assert.deepEqual(status.recreated, { sandbox: true, mcp: true });
  assert.equal(info.workVolume, 'reva-work-restore1');
  const dockerCalls = calls();
  const sandboxRun = dockerCalls.find(args => args[0] === 'run' && args[args.indexOf('--name') + 1] === info.sandbox);
  const mcpRun = dockerCalls.find(args => args[0] === 'run' && args[args.indexOf('--name') + 1] === info.mcp);
  assert.ok(sandboxRun, 'sandbox container is recreated');
  assert.ok(sandboxRun.includes(`${info.volume}:/workspace/input`));
  assert.ok(sandboxRun.includes(`${info.workVolume}:/workspace/work`));
  assert.ok(sandboxRun.includes('--network=none'));
  assert.ok(mcpRun, 'MCP container is recreated');
  assert.ok(mcpRun.includes(`${info.volume}:/workspace/input`));
});

test('resume reports a missing file volume instead of starting an empty session', async () => {
  saveState({ volumes: [], containers: {} });
  await assert.rejects(startSandbox(fixture()), error => error.code === 'SESSION_VOLUME_MISSING' && /file volume .* is missing/i.test(error.message));
  assert.equal(calls().some(args => args[0] === 'volume' && args[1] === 'create' && args[2] === 'reva-vol-restore1'), false);
});

test('resume repairs only the missing sandbox when the MCP container still exists', async () => {
  saveState({ volumes: ['reva-vol-restore1'], containers: { 'reva-mcp-restore1': { running: true } } });
  const status = await startSandbox(fixture());
  assert.equal(status.running, true);
  assert.deepEqual(status.recreated, { sandbox: true, mcp: false });
  const dockerCalls = calls();
  assert.equal(dockerCalls.some(args => args[0] === 'run' && args[args.indexOf('--name') + 1] === 'reva-sbx-restore1'), true);
  assert.equal(dockerCalls.some(args => args[0] === 'run' && args[args.indexOf('--name') + 1] === 'reva-mcp-restore1'), false);
});

test('resume repairs unreadable 0600 files from older volumes before analysis', async () => {
  const file = { path: '/workspace/input/crackme0x00', relPath: 'crackme0x00' };
  saveState({
    volumes: ['reva-vol-restore1'],
    containers: { 'reva-sbx-restore1': { running: true }, 'reva-mcp-restore1': { running: true } },
    unreadable: [file.path],
  });
  const info = fixture();
  info.files = [file];
  const status = await startSandbox(info);
  assert.equal(status.running, true);
  const dockerCalls = calls();
  const copiedOut = dockerCalls.find(args => args[0] === 'cp' && String(args[1]).includes('reva-sbx-restore1:') && String(args[2]).includes('/tmp/reva-perm-'));
  const copiedBack = dockerCalls.find(args => args[0] === 'cp' && String(args[1]).includes('/tmp/reva-perm-') && String(args[2]).includes('reva-sbx-restore1:'));
  assert.ok(copiedOut && copiedBack, 'unreadable file is round-tripped through a host temp file with a readable mode');
});

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

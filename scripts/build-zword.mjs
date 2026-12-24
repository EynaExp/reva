import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const commit = '13399e63690f8a15fdede1657a841b2aa420dcf6';
const source = process.env.REVA_ZWORD_SOURCE || `https://github.com/sai2fast/zword.git#${commit}`;
const image = process.env.REVA_ZWORD_IMAGE || 'reva-zword:latest';
console.log(`Building ${image} from Zword ${commit}`);
const run = args => new Promise((resolve, reject) => {
  const child = spawn('docker', args, { cwd: root, stdio: 'inherit' });
  child.on('error', reject);
  child.on('exit', code => code === 0 ? resolve() : reject(new Error(`Docker exited with status ${code}.`)));
});
let temp;
try {
  let context = source;
  let dockerfile = path.join(root, 'Dockerfile.zword');
  if (process.env.REVA_ZWORD_BINARY) {
    if (!process.env.REVA_ZWORD_SOURCE) throw new Error('Set REVA_ZWORD_SOURCE to the matching source checkout for its license files.');
    temp = await fs.mkdtemp(path.join(os.tmpdir(), 'reva-zword-build-'));
    await fs.copyFile(process.env.REVA_ZWORD_BINARY, path.join(temp, 'zword'));
    await fs.chmod(path.join(temp, 'zword'), 0o755);
    await fs.copyFile(path.join(source, 'LICENSE'), path.join(temp, 'LICENSE'));
    await fs.cp(path.join(source, 'licenses'), path.join(temp, 'licenses'), { recursive: true });
    context = temp;
    dockerfile = path.join(root, 'Dockerfile.zword.runtime');
  }
  await run(['build', '--build-arg', `ZWORD_COMMIT=${commit}`, '-f', dockerfile, '-t', image, context]);
  await run(['run', '--rm', '--network=none', '--read-only', '--entrypoint', '/bin/sh', image, '-c', `zword --version | grep -F 'commit ${commit.slice(0, 12)}'`]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (temp) await fs.rm(temp, { recursive: true, force: true });
}

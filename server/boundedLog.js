import fs from 'node:fs';
import path from 'node:path';

export function appendLog(file, entry, maxBytes = 5 * 1024 * 1024, backups = 3) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const line = JSON.stringify(entry) + '\n';
  if (fs.existsSync(file) && fs.statSync(file).size + Buffer.byteLength(line) > maxBytes) {
    for (let i = backups; i >= 1; i--) {
      const previous = i === 1 ? file : `${file}.${i - 1}`;
      if (fs.existsSync(previous)) fs.renameSync(previous, `${file}.${i}`);
    }
  }
  fs.appendFileSync(file, line, { mode: 0o600 });
}

export function readLogTail(file, limit = 200) {
  const count = Math.min(500, Math.max(1, Number(limit) || 200));
  let text = '';
  // Bounded reads include the last rotated file when the active file is short.
  for (const current of [file, `${file}.1`]) {
    if (!fs.existsSync(current)) continue;
    const fd = fs.openSync(current, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - 1024 * 1024);
      const buffer = Buffer.alloc(size - start);
      fs.readSync(fd, buffer, 0, buffer.length, start);
      let chunk = buffer.toString('utf8');
      if (start) chunk = chunk.slice(chunk.indexOf('\n') + 1);
      text = chunk + text;
    } finally { fs.closeSync(fd); }
    if (text.trim().split('\n').length >= count) break;
  }
  return text.trim().split('\n').filter(Boolean).slice(-count).reverse().map(line => {
    try { return JSON.parse(line); } catch { return { raw: line.slice(0, 300) }; }
  });
}

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const [source, target] of [
  ['marked/lib/marked.umd.js', 'marked.js'],
  ['dompurify/dist/purify.min.js', 'purify.min.js'],
  ['marked/LICENSE.md', 'marked-LICENSE.md'],
  ['dompurify/LICENSE', 'dompurify-LICENSE'],
]) fs.copyFileSync(path.join(root, 'node_modules', source), path.join(root, 'public/vendor', target));
console.log('Markdown parser and sanitizer vendored.');

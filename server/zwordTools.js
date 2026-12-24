import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ensureZwordContainer, removeZwordContainer } from './container.js';

const execFileAsync = promisify(execFile);
const queues = new Map();
const pathProperty = { path: { type: 'string', description: 'Optional uploaded file path inside /workspace/input; defaults to the active file.' } };
const paging = {
  offset: { type: 'integer', minimum: 0, description: 'Page offset (default 0). For decompilation this is a line offset.' },
  limit: { type: 'integer', minimum: 1, maximum: 32, description: 'Results per page (default 16, max 32).' },
};
const schema = properties => ({ type: 'object', properties: { ...pathProperty, ...properties } });

export const zwordToolDefinitions = [
  { name: 'zword_inspect', description: 'Inspect an uploaded executable or archive using the independent Zword engine. Returns paged JSON format metadata without running the sample.', inputSchema: schema(paging) },
  { name: 'zword_find_function', description: 'Find functions/imports by name with Zword. Results include addresses and provenance; use the returned address or exact name for zword_decompile.', inputSchema: { ...schema({ ...paging, name: { type: 'string', description: 'Function name or substring.' }, contains: { type: 'boolean', description: 'Substring matching instead of exact matching.' } }), required: ['name'] } },
  { name: 'zword_decompile', description: 'Get a second decompilation from Zword by function name or hexadecimal address. Returns bounded pseudocode with status and byte evidence. Preserve partial/unsupported/preparing status and inferred fields; cross-check important claims with REA and disassembly.', inputSchema: { ...schema({ offset: paging.offset, symbol: { type: 'string', description: 'Exact function name or 0x-prefixed address.' } }), required: ['symbol'] } },
  { name: 'zword_xrefs', description: 'Find callers, callees or all references to a function using Zword. Returns paged JSON; may report preparing while indexes are built.', inputSchema: { ...schema({ ...paging, symbol: { type: 'string', description: 'Function name or hexadecimal address.' }, direction: { type: 'string', enum: ['callers', 'callees', 'all'], description: 'Default: callers.' } }), required: ['symbol'] } },
  { name: 'zword_find_string', description: 'Find strings and the functions referencing them using Zword. Returns bounded pages with references and evidence, without running the sample.', inputSchema: { ...schema({ ...paging, text: { type: 'string', description: 'Literal text to find, not a regular expression.' } }), required: ['text'] } },
];

export const isZwordTool = name => zwordToolDefinitions.some(tool => tool.name === name);

export function formatZwordOutput(stdout, stderr = '') {
  let text = stdout.trim();
  try {
    const data = JSON.parse(text);
    // Token-coloring spans are for editors; retain actual pseudocode and byte
    // evidence, along with completeness warnings, in the chat tool budget.
    text = JSON.stringify(data, (key, value) => key === 'tokens' ? undefined : value);
    if (text.length > 16000) text = JSON.stringify({
      status: data.status, analysis_status: data.analysis_status, inferred: data.inferred,
      partial: data.partial, partial_reasons: data.partial_reasons, truncated: true,
      message: 'Output truncated; request a smaller page or continue at the next offset.',
      output: text.slice(0, 12000),
    });
  } catch { text = text.slice(0, 16000); }
  if (stderr.trim()) text += `\n[stderr] ${stderr.trim().slice(0, 1200)}`;
  return text || '(no output)';
}

function integer(value, fallback, max) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 0 || value > max) throw new Error(`Expected an integer between 0 and ${max}.`);
  return value;
}

function query(value, name) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)) throw new Error(`${name} must be nonempty text of at most 256 characters.`);
  return value.trim();
}

export function zwordArguments(name, args, target) {
  if (typeof target !== 'string' || !target.startsWith('/workspace/input/') || target.length > 4096 || /[\x00-\x1f\x7f]/.test(target) || target.split('/').includes('..')) throw new Error('Zword only reads uploaded files inside /workspace/input.');
  const offset = integer(args.offset, 0, 1_000_000);
  const limit = integer(args.limit, 16, 32);
  if (limit < 1) throw new Error('limit must be between 1 and 32.');
  if (name === 'zword_inspect') return ['inspect', '--offset', String(offset), '--limit', String(limit), '--', target];
  const options = ['--store', '/workspace/work/.zword', '--budget-ms', '3000', '--max-input-bytes', '268435456'];
  switch (name) {
    case 'zword_find_function': return ['find-function', ...options, '--offset', String(offset), '--limit', String(limit), ...(args.contains === true ? ['--contains'] : []), '--', target, query(args.name, 'name')];
    case 'zword_decompile': return ['decompile', ...options, '--max-bytes', '10000', '--offset', String(offset), '--evidence', '--', target, query(args.symbol, 'symbol')];
    case 'zword_xrefs': {
      const direction = args.direction ?? 'callers';
      if (!['callers', 'callees', 'all'].includes(direction)) throw new Error('direction must be callers, callees or all.');
      return [direction === 'all' ? 'xrefs' : direction, ...options, '--offset', String(offset), '--limit', String(limit), '--', target, query(args.symbol, 'symbol')];
    }
    case 'zword_find_string': return ['find-string', ...options, '--offset', String(offset), '--limit', String(limit), '--max-references', '8', '--', target, query(args.text, 'text')];
    default: throw new Error('Unknown Zword tool.');
  }
}

export async function runZwordTool(session, name, args, target) {
  let command;
  try { command = zwordArguments(name, args, target); } catch (error) { return { ok: false, text: error.message }; }
  const info = session?.container;
  if (!info?.sandbox || !info.volume) return { ok: false, text: 'No file sandbox is available for Zword.' };
  // Serialize store updates within a session, without delaying other sessions.
  const previous = queues.get(info.volume) || Promise.resolve();
  const pending = previous.catch(() => {}).then(() => executeZword(info, command));
  queues.set(info.volume, pending);
  try { return await pending; }
  finally { if (queues.get(info.volume) === pending) queues.delete(info.volume); }
}

async function executeZword(info, command) {
  try {
    let result;
    for (let attempt = 0; attempt < 2; attempt++) {
      const container = await ensureZwordContainer(info);
      try {
        result = await execFileAsync('docker', ['exec', container, '/usr/local/bin/zword', ...command], { maxBuffer: 1024 * 1024, timeout: 60_000 });
        break;
      } catch (error) {
        // An externally stopped/deleted worker can be recreated once. A timed
        // out exec must remove its container so the analyzer cannot run on.
        if (error.killed || error.code === 137) await removeZwordContainer(info);
        if (attempt === 0 && /(?:No such container|is not running)/i.test(error.stderr || error.message)) {
          await removeZwordContainer(info);
          continue;
        }
        throw error;
      }
    }
    const { stdout, stderr } = result;
    return { ok: true, text: formatZwordOutput(stdout, stderr) };
  } catch (error) {
    const detail = String(error.stderr || error.message).trim();
    return { ok: false, text: `Zword failed${error.killed ? ' (60-second time limit)' : ''}: ${detail.slice(-1800)}. Use REA tools if Zword reports unsupported or is unavailable.` };
  }
}

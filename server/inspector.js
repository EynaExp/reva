import { McpClient } from './mcpClient.js';
import { readPreservedBytes } from './sessionFiles.js';

const views = new Set(['pseudocode', 'assembly', 'functions', 'strings', 'hex']);
const running = new WeakSet();
const address = /^0x[0-9a-f]{1,16}$/i;
const missing = /^(?:no (?:matching )?function|function not found|no binary|error:|failed to )/i;

// REA resolves entry points. For an instruction inside a function, verify that
// the candidate's listing actually contains the requested instruction address.
async function findEntry(call, location) {
  const target = BigInt(location);
  const functions = await call('list_functions');
  let entry;
  for (const [, value] of functions.matchAll(/^\s*(0x[\da-f]+)\s+-\s+/gim)) {
    const n = BigInt(value);
    if (n < target && (entry === undefined || n > entry)) entry = n;
  }
  if (entry === undefined) return null;
  const symbol = `0x${entry.toString(16)}`;
  const listing = await call('disasm_function', { address: symbol });
  for (const [, value] of listing.matchAll(/^\s*(0x[\da-f]+):/gim)) {
    if (BigInt(value) === target) return { symbol, listing };
  }
  return null;
}

async function readView(mcp, path, view, location) {
  const call = async (tool, args = {}) => {
    const result = await mcp.callTool(tool, args, 20000);
    if (result.isError) throw new Error('REA could not read this location.');
    return result.text.trimEnd();
  };
  const opened = await call('open_binary', { path });
  if (missing.test(opened)) throw new Error('REA could not open this file.');
  if (view === 'functions') return { text: await call('list_functions') };
  if (view === 'strings') return { text: await call('search_strings', { query: location }) };
  const assembly = view === 'assembly';
  let symbol = address.test(location) ? `0x${BigInt(location).toString(16)}` : location;
  let text = assembly ? await call('disasm_function', { address: symbol }) : await call('decompile_function', { symbol });
  if (missing.test(text) && address.test(symbol)) {
    const entry = await findEntry(call, symbol);
    if (entry) {
      symbol = entry.symbol;
      text = assembly ? entry.listing : await call('decompile_function', { symbol });
    }
  }
  if (!text || missing.test(text)) return null;
  return { text, symbol };
}

export async function inspectSession(session, files, req, res) {
  const { view, relPath, location = '', offset = 0 } = req.body || {};
  const file = files.find(item => item.relPath === relPath);
  if (!file?.path || typeof relPath !== 'string' || !views.has(view) || typeof location !== 'string'
      || location.length > 256 || /[\x00-\x1f]/.test(location) || !Number.isSafeInteger(offset) || offset < 0
      || (['pseudocode', 'assembly'].includes(view) && !location.trim())) {
    return res.status(400).json({ error: 'Choose a session file, view and valid location.' });
  }
  if (view === 'hex') {
    const entry = session.recoveryFiles?.find(item => item.relPath === relPath);
    if (!entry) return res.status(404).json({ error: 'This session has no original bytes for this file.' });
    if (offset >= entry.size) return res.status(416).json({ error: 'That offset is outside the file.' });
    try {
      const hex = await readPreservedBytes(session.id, entry, offset);
      return res.json({ view, relPath, offset, size: entry.size, hex });
    } catch {
      return res.status(404).json({ error: 'The original file is no longer available.' });
    }
  }
  if (!session.container?.mcp || !session.mcp || session.stopping) {
    return res.status(409).json({ error: 'Reopen this session to start REA.' });
  }
  if (running.has(session)) return res.status(409).json({ error: 'Another Inspector lookup is running. Try again shortly.' });

  // A separate, short-lived REA process keeps open_binary local to the viewer.
  // The chat agent can continue working on a different file in this session.
  const mcp = new McpClient('docker', ['exec', '-i', session.container.mcp, '/usr/local/bin/rea', 'mcp']);
  const close = () => mcp.close();
  running.add(session);
  res.once('close', close);
  try {
    await mcp.connect();
    const result = await readView(mcp, file.path, view, location.trim());
    if (!result) return res.status(404).json({ error: 'REA found no matching function. Try another address or choose a function.' });
    const limit = 128 * 1024;
    res.json({ view, relPath, symbol: result.symbol, text: result.text.slice(0, limit), truncated: result.text.length > limit });
  } catch {
    if (!res.destroyed) res.status(422).json({ error: 'REA could not read this view for the selected file.' });
  } finally {
    res.off('close', close);
    close();
    running.delete(session);
  }
}

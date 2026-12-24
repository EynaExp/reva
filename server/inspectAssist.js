import { inspectorCompletion } from './qa.js';

const instructions = {
  rename: 'Suggest clear identifiers for the enclosing function and its local variables, prioritizing the selection. Only rename identifiers present in the source. Exclude imports, keywords and uncertain guesses. Reply only with a JSON array of up to 12 objects {"from":"old","to":"new","reason":"brief supporting observation"}.',
  readable: 'Rewrite the pseudocode for readability. Keep the function signature, behavior, constants and control flow, use the accepted names, format blocks and add short comments where helpful. Mark uncertainties. Output only the revised pseudocode.',
  explanation: 'Explain each logical block of the pseudocode in order. Refer to the original line numbers, input, output, and side effects. Distinguish observations from uncertainty. Plain text, no Markdown.',
  feature: 'Find the requested application feature among the numbered candidates. Rank up to eight candidates. Use evidence from names, strings, code and call relationships. Explain how candidates relate. Return only a JSON array of {"index":0,"reason":"specific evidence"}, using supplied zero-based indices. Return [] when unsupported.',
};
const active = new WeakSet();

export async function assistInspector(session, files, req, res, getConfig) {
  const { action, relPath, source, selection = '' } = req.body || {};
  if (typeof action !== 'string' || !Object.hasOwn(instructions, action) || typeof relPath !== 'string'
      || !files.some(file => file.relPath === relPath) || typeof source !== 'string' || !source.trim() || source.length > 24000
      || typeof selection !== 'string' || selection.length > 1000 || (action === 'feature' && !selection.trim())) {
    return res.status(400).json({ error: 'Choose a valid file, action and up to 24,000 characters of evidence.' });
  }
  if (active.has(session)) return res.status(409).json({ error: 'Another Inspector request is finishing. Try again shortly.' });
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  active.add(session);
  try {
    const text = await inspectorCompletion(getConfig(), instructions[action], { relPath, source, selection }, controller.signal);
    if (controller.signal.aborted || session.deleted) return res.status(409).end();
    if (action === 'readable' || action === 'explanation') return res.json({ text: text.slice(0, 48000) });
    const rows = JSON.parse(text);
    if (!Array.isArray(rows)) throw new Error('Expected a list');
    const items = [];
    for (const row of rows.slice(0, 12)) {
      if (typeof row?.reason !== 'string' || !row.reason.trim()) continue;
      const reason = row.reason.trim().slice(0, 400);
      if (action === 'feature') {
        if (Number.isInteger(row.index) && row.index >= 0 && row.index < 200) items.push({ index: row.index, reason });
      } else if ([row.from, row.to].every(name => typeof name === 'string' && /^[a-z_$][\w$]{0,99}$/i.test(name))
          && row.from !== row.to && source.includes(row.from)) {
        items.push({ from: row.from, to: row.to, reason });
      }
    }
    res.json({ items });
  } catch (error) {
    if (!controller.signal.aborted && error.status === 403 && error.message.startsWith('Client restricted (403)')) {
      return res.status(502).json({ error: error.message });
    }
    if (!controller.signal.aborted) res.status(502).json({ error: error.message === 'Configure a model in Settings first.'
      ? error.message : 'The model did not return a usable result. Try again or choose another model.' });
  } finally {
    res.off('close', cancel);
    active.delete(session);
  }
}

/**
 * Recovery for models that print tool calls as text instead of using the
 * tool-calling API (seen with DeepSeek-V4.1-Flash and older Claude prompts).
 *
 * Keeping this in its own module makes it testable without booting the app.
 */

/** Coerce an XML parameter body into the JSON type the tool expects. */
export function coerceXmlArg(raw) {
  const value = String(raw ?? '').trim();
  if (/^-?\d+$/.test(value)) return Number(value);
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null') return null;
  if (/^[{[]/.test(value)) {
    try {
      return JSON.parse(value);
    } catch {
      // fall through and keep it as text
    }
  }
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Recover `<invoke name="tool"><parameter name="x">value</parameter></invoke>`
 * blocks (optionally `antml:`-prefixed) into OpenAI-style tool calls.
 */
export function recoverXmlToolCalls(text) {
  if (typeof text !== 'string' || !/<(?:antml:)?invoke\s+name=/i.test(text)) return [];

  const calls = [];
  const invokeRe = /<(?:antml:)?invoke\s+name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:antml:)?invoke>/gi;
  const paramRe = /<(?:antml:)?parameter\s+name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:antml:)?parameter>/gi;

  for (const match of text.matchAll(invokeRe)) {
    const name = String(match[1] || '').trim();
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) continue;
    const body = match[2] || '';
    const args = {};

    for (const param of body.matchAll(paramRe)) {
      args[param[1]] = coerceXmlArg(param[2]);
    }

    if (!Object.keys(args).length && body.trim()) {
      try {
        const parsed = JSON.parse(body.trim());
        if (parsed && typeof parsed === 'object') Object.assign(args, parsed);
      } catch {
        // body was not JSON; nothing else we can recover
      }
    }

    calls.push({
      id: `call_recovered_${calls.length}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    });
  }

  return calls;
}

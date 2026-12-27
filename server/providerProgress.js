import { randomUUID } from 'node:crypto';

// Observe a provider's SSE stream while retaining the complete response for the
// existing parser. Only explicit public summaries and activity labels are sent
// to the UI; private reasoning deltas and partial tool arguments stay internal.
export async function readProviderText(response, onProgress, onActivity) {
  const onChunk = typeof onActivity === 'function' ? onActivity : () => {};
  if (!onProgress || !response.body) return response.text();
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    // Read non-SSE bodies chunk by chunk too: a slow but active JSON response
    // should not trip the idle timeout while it is still arriving.
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        onChunk();
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
      return text;
    } finally {
      reader.releaseLock();
    }
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const summaries = new Map();
  const stages = new Set();
  let text = '', pending = '';
  const activity = (key, label) => {
    if (stages.has(key)) return;
    stages.add(key);
    onProgress({ type: 'progress', text: label });
  };
  const frame = source => {
    const data = source.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return;
    let event;
    try { event = JSON.parse(data); } catch { return; }
    if (event.type === 'response.reasoning_summary_text.delta' && typeof event.delta === 'string') {
      const key = `${event.item_id || event.output_index || 0}:${event.summary_index || 0}`;
      const summary = summaries.get(key) || { progressId: randomUUID(), text: '', emittedAt: 0 };
      summary.text = (summary.text + event.delta).slice(0, 2000);
      summaries.set(key, summary);
      if (Date.now() - summary.emittedAt >= 1000) {
        summary.emittedAt = Date.now();
        onProgress({ type: 'progress', progressId: summary.progressId, text: summary.text });
      }
    } else if (event.type === 'response.output_item.added' && event.item?.type === 'function_call') {
      activity('tools', 'The model is preparing the next tool check.');
    } else if (event.type === 'response.output_text.delta' || event.choices?.some(choice => typeof choice.delta?.content === 'string')) {
      activity('answer', 'The model is drafting a response; verification follows.');
    } else if (event.type === 'response.reasoning.delta' || event.choices?.some(choice => choice.delta?.reasoning_content || choice.delta?.reasoning)) {
      activity('analysis', 'The model is analyzing the request.');
    } else if (event.choices?.some(choice => choice.delta?.tool_calls?.length)) {
      activity('tools', 'The model is preparing the next tool check.');
    }
  };
  const consume = chunk => {
    text += chunk;
    pending += chunk;
    const frames = pending.split(/\r?\n\r?\n/);
    pending = frames.pop();
    for (const source of frames) frame(source);
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      onChunk();
      consume(decoder.decode(value, { stream: true }));
    }
    consume(decoder.decode());
    if (pending.trim()) frame(pending);
    for (const summary of summaries.values()) {
      onProgress({ type: 'progress', progressId: summary.progressId, text: summary.text });
    }
    return text;
  } finally {
    reader.releaseLock();
  }
}

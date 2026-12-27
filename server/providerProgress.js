import { randomUUID } from 'node:crypto';

// Observe a provider's SSE stream while retaining the complete response for the
// existing parser. Reasoning text and public summaries are sent to the thinking
// card so users can see the model working; partial tool arguments stay internal.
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
  const reasoning = new Map();
  const stages = new Set();
  let text = '', pending = '';
  const activity = (key, label) => {
    if (stages.has(key)) return;
    stages.add(key);
    onProgress({ type: 'progress', text: label });
  };
  // Thinking text streams into one updating step per reasoning stream. Chunks
  // are throttled to keep the SSE stream small, and the tail is kept so the
  // card always shows the current thought rather than the beginning.
  const pushReasoning = (key, delta) => {
    if (!delta) return;
    const entry = reasoning.get(key) || { progressId: randomUUID(), text: '', emittedAt: 0 };
    entry.text = (entry.text + delta).slice(-8000);
    reasoning.set(key, entry);
    if (Date.now() - entry.emittedAt >= 300) {
      entry.emittedAt = Date.now();
      onProgress({ type: 'progress', progressId: entry.progressId, thinking: true, text: entry.text });
    }
  };
  const flushReasoning = () => {
    for (const entry of reasoning.values()) {
      onProgress({ type: 'progress', progressId: entry.progressId, thinking: true, text: entry.text });
    }
    reasoning.clear();
  };
  const frame = source => {
    const data = source.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return;
    let event;
    try { event = JSON.parse(data); } catch { return; }
    const chatDelta = event.choices?.find(choice => choice?.delta)?.delta || null;
    const chatReasoning = chatDelta
      ? [chatDelta.reasoning_content, chatDelta.reasoning].find(value => typeof value === 'string' && value)
        || (Array.isArray(chatDelta.reasoning) ? chatDelta.reasoning.map(part => part?.text || '').join('') : '')
      : '';
    if (event.type === 'response.reasoning_summary_text.delta' && typeof event.delta === 'string') {
      const key = `summary:${event.item_id || event.output_index || 0}:${event.summary_index || 0}`;
      const summary = summaries.get(key) || { progressId: randomUUID(), text: '', emittedAt: 0 };
      summary.text = (summary.text + event.delta).slice(-2000);
      summaries.set(key, summary);
      if (Date.now() - summary.emittedAt >= 1000) {
        summary.emittedAt = Date.now();
        onProgress({ type: 'progress', progressId: summary.progressId, thinking: true, text: summary.text });
      }
    } else if ((event.type === 'response.reasoning.delta' || event.type === 'response.reasoning_text.delta')
      && typeof event.delta === 'string') {
      pushReasoning('responses', event.delta);
      activity('analysis', 'The model is thinking.');
    } else if (chatReasoning) {
      pushReasoning('chat', chatReasoning);
      activity('analysis', 'The model is thinking.');
    } else if (event.type === 'response.output_item.added' && event.item?.type === 'function_call') {
      activity('tools', 'The model is preparing the next tool check.');
    } else if (event.type === 'response.output_text.delta' || chatDelta?.content) {
      activity('answer', 'The model is drafting a response; verification follows.');
    } else if (chatDelta?.tool_calls?.length) {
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
      onProgress({ type: 'progress', progressId: summary.progressId, thinking: true, text: summary.text });
    }
    flushReasoning();
    return text;
  } finally {
    reader.releaseLock();
  }
}

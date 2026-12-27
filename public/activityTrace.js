// Pure helpers for the chat activity card (live "thinking" state and saved history).

export function engineForTool(tool = '') {
  const name = String(tool || '');
  if (name.startsWith('zword_')) return 'ZWORD';
  if (name.startsWith('leanrea_')) return 'Local';
  if (name.startsWith('sandbox_')) return 'Sandbox';
  return 'REA';
}

export function formatActivityDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return `${minutes}m ${String(remainder).padStart(2, '0')}s`;
}

function safeJson(value) {
  try {
    return JSON.stringify(value ?? {});
  } catch {
    return '{}';
  }
}

function compactResult(text, limit = 400) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

export function describeActivityLog(event = {}) {
  if (event.type === 'tool') {
    return {
      tone: 'tool',
      text: `→ ${event.tool || 'tool'} ${safeJson(event.args || {})}`,
    };
  }
  if (event.type === 'result') {
    return {
      tone: event.ok === false ? 'error' : 'result',
      text: `← ${event.tool || 'tool'} ${event.ok === false ? 'error' : 'ok'}: ${compactResult(event.text)}`,
    };
  }
  if (event.type === 'error') {
    return { tone: 'error', text: String(event.text || 'Analysis failed') };
  }
  if (event.thinking) {
    return { tone: 'note', text: String(event.text || '').slice(0, 800) };
  }
  return {
    tone: 'note',
    text: String(event.text || ''),
  };
}

function eventTime(event, fallback) {
  const value = Number(event?.at);
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Collapse raw ask-job events into a compact list of thinking and tool steps.
 * `live: true` keeps the last activity open; saved history renders as finished.
 */
export function buildActivityTrace(events = [], options = {}) {
  const list = Array.isArray(events) ? events : [];
  const live = options.live === true;
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
  const items = [];
  const byCallId = new Map();
  const progressSteps = new Map();
  let thinking = null;
  let thinkingActiveSince = null;
  let clock = now;
  let firstAt = Infinity;
  let lastAt = -Infinity;
  let answerReadyAt = null;
  let failedEvent = false;

  const touchClock = (value) => {
    if (Number.isFinite(value)) {
      firstAt = Math.min(firstAt, value);
      lastAt = Math.max(lastAt, value);
      clock = Math.max(clock, value);
    }
  };

  const closeThinking = (at) => {
    if (!thinking || thinking.state !== 'running') return;
    thinking.state = 'done';
    if (Number.isFinite(at) && Number.isFinite(thinkingActiveSince)) {
      thinking.durationMs = (thinking.durationMs || 0) + Math.max(0, at - thinkingActiveSince);
    }
    thinkingActiveSince = null;
    progressSteps.clear();
  };

  // Each thinking phase is one expandable "AI thinking" row, interleaved with tool rows.
  const pushThinking = (event, at) => {
    const text = String(event.text || '').trim();
    if (!text) return;
    if (thinking?.state === 'running' && event.progressId && progressSteps.has(event.progressId)) {
      const step = progressSteps.get(event.progressId);
      step.text = text;
      step.at = at;
      step.updatedAt = at;
      thinking.updatedAt = at;
      return;
    }
    if (!thinking || thinking.state !== 'running') {
      thinking = {
        id: `thinking-${items.length}`,
        kind: 'thinking',
        engine: 'AI',
        steps: [],
        state: 'running',
        startedAt: at,
        at,
        updatedAt: at,
        durationMs: 0,
      };
      thinkingActiveSince = at;
      progressSteps.clear();
      items.push(thinking);
    }
    const previous = thinking.steps.at(-1);
    if (
      /^Model request still running/i.test(text)
      && previous
      && /^Model request still running/i.test(previous.text)
    ) {
      previous.text = text;
      previous.at = at;
      previous.updatedAt = at;
      thinking.updatedAt = at;
      return;
    }
    if (previous && previous.text === text && !event.progressId) {
      previous.at = at;
      previous.updatedAt = at;
      thinking.updatedAt = at;
      return;
    }
    const step = {
      text,
      at,
      updatedAt: at,
      ...(event.progressId ? { progressId: event.progressId } : {}),
    };
    thinking.steps.push(step);
    if (event.progressId) progressSteps.set(event.progressId, step);
    thinking.updatedAt = at;
  };

  for (const event of list) {
    const at = eventTime(event, clock);
    if (Number.isFinite(Number(event?.at))) touchClock(at);
    else clock = Math.max(clock, at);

    if (event.type === 'tool') {
      closeThinking(at);
      const tool = String(event.tool || 'tool');
      const engine = engineForTool(tool);
      let item = items.at(-1)?.kind === 'tool' && items.at(-1).engine === engine
        ? items.at(-1)
        : null;
      if (!item) {
        item = {
          id: String(event.callId || `tool-${items.length}`),
          kind: 'tool',
          tool,
          tools: [],
          engine,
          state: 'running',
          startedAt: at,
          at,
          updatedAt: at,
          args: event.args || {},
          durationMs: null,
          resultText: '',
          ok: true,
          pendingCalls: 0,
          failedCalls: 0,
        };
        items.push(item);
      }
      item.tools.push({
        callId: event.callId ? String(event.callId) : null,
        tool,
        args: event.args || {},
        startedAt: at,
        state: 'running',
      });
      item.pendingCalls += 1;
      item.state = 'running';
      item.updatedAt = at;
      if (event.callId) byCallId.set(String(event.callId), item);
      continue;
    }

    if (event.type === 'result') {
      const tool = String(event.tool || 'tool');
      let item = event.callId ? byCallId.get(String(event.callId)) : null;
      if (!item) {
        for (let index = items.length - 1; index >= 0; index -= 1) {
          const candidate = items[index];
          if (candidate.kind !== 'tool' || candidate.state !== 'running') continue;
          if (candidate.tool === tool || candidate.tools?.some(call => call.tool === tool && call.state === 'running')) {
            item = candidate;
            break;
          }
        }
      }
      if (!item) {
        item = {
          id: String(event.callId || `tool-${items.length}`),
          kind: 'tool',
          tool,
          tools: [],
          engine: engineForTool(tool),
          state: 'running',
          startedAt: at,
          at,
          args: {},
          durationMs: null,
          resultText: '',
          ok: true,
          pendingCalls: 1,
          failedCalls: 0,
        };
        item.tools.push({
          callId: event.callId ? String(event.callId) : null,
          tool,
          args: {},
          startedAt: at,
          state: 'running',
        });
        items.push(item);
        if (event.callId) byCallId.set(String(event.callId), item);
      }
      const call = event.callId
        ? item.tools.find(entry => entry.callId === String(event.callId))
        : [...item.tools].reverse().find(entry => entry.tool === tool && entry.state === 'running') || item.tools.at(-1);
      if (call) {
        call.state = event.ok === false ? 'failed' : 'done';
        call.endedAt = at;
        if (Number.isFinite(at) && Number.isFinite(call.startedAt)) {
          call.durationMs = Math.max(0, at - call.startedAt);
        }
      }
      item.pendingCalls = Math.max(0, item.pendingCalls - 1);
      if (event.ok === false) {
        item.failedCalls += 1;
        item.ok = false;
      }
      item.resultText = String(event.text || '');
      item.updatedAt = at;
      item.state = item.pendingCalls > 0 ? 'running' : (item.failedCalls > 0 ? 'failed' : 'done');
      if (Number.isFinite(at) && Number.isFinite(item.startedAt)) {
        item.durationMs = Math.max(0, at - item.startedAt);
      }
      continue;
    }

    if (event.type === 'error') {
      closeThinking(at);
      failedEvent = true;
      continue;
    }

    if (event.type === 'progress' || event.type === 'status') {
      const text = String(event.text || '').trim();
      if (event.type === 'status' && /^Answer ready\.?$/i.test(text)) {
        answerReadyAt = at;
        closeThinking(at);
        continue;
      }
      pushThinking(event, at);
    }
  }

  if (!live) {
    closeThinking(Number.isFinite(lastAt) ? lastAt : now);
    for (const item of items) {
      if (item.kind === 'tool' && item.state === 'running') item.state = 'done';
    }
  }

  for (const item of items) {
    if (item.kind === 'tool') {
      item.title = `Using ${item.engine}`;
      item.detail = '';
      item.callCount = item.tools?.length || 1;
    } else {
      item.title = 'AI thinking';
      item.detail = '';
      item.steps ||= [];
      item.stepCount = item.steps.length;
    }
  }

  const lastItem = items.at(-1) || null;
  let active = null;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (items[index].state === 'running') {
      active = items[index];
      break;
    }
  }
  if (!active) active = lastItem;

  const toolItems = items.filter((item) => item.kind === 'tool');
  const errorCount = items.filter((item) => item.state === 'failed').length;
  const totalMs = Number.isFinite(firstAt) && Number.isFinite(lastAt)
    ? Math.max(0, lastAt - firstAt)
    : 0;

  let title;
  let detail;
  let state;
  let headerState;

  if (live) {
    state = 'running';
    if (active) {
      title = active.title;
      detail = active.kind === 'thinking' && active.steps?.length
        ? String(active.steps.at(-1).text || '').replace(/\s+/g, ' ').trim().slice(0, 400)
        : '';
      headerState = active.state;
    } else {
      title = 'AI thinking';
      detail = '';
      headerState = 'running';
    }
  } else if (items.length || failedEvent) {
    const failed = failedEvent || errorCount > 0 || items.some(item => item.state === 'failed');
    title = failed ? 'Analysis failed' : 'Analysis completed';
    detail = `${items.length} step${items.length === 1 ? '' : 's'}${errorCount ? ` · ${errorCount} failed` : ''}`;
    state = failed ? 'failed' : 'done';
    headerState = state;
  } else {
    title = 'Analysis completed';
    detail = '';
    state = 'done';
    headerState = 'done';
  }

  return {
    items,
    active,
    title,
    detail,
    state,
    headerState,
    toolCount: toolItems.length,
    errorCount,
    stepCount: items.length,
    totalMs,
    startedAt: Number.isFinite(firstAt) ? firstAt : null,
    endedAt: Number.isFinite(lastAt) ? lastAt : null,
    answerReadyAt,
  };
}

/** Rebuild events for older saved messages that predate event persistence. */
export function activityEventsForMessage({ events, thinking, toolCalls } = {}) {
  if (Array.isArray(events) && events.length) return events;
  const output = [];
  const thoughtSteps = Array.isArray(thinking?.steps) ? thinking.steps : [];
  let cursor = Date.now();
  for (const step of thoughtSteps) {
    if (!step?.text) continue;
    output.push({
      type: step.kind === 'progress' ? 'progress' : 'status',
      text: step.text,
      at: cursor,
      ...(step.progressId ? { progressId: step.progressId } : {}),
    });
    cursor += 1;
  }
  for (const call of Array.isArray(toolCalls) ? toolCalls : []) {
    const tool = String(call?.tool || call?.function?.name || 'tool');
    const duration = Number.isFinite(Number(call?.durationMs)) ? Math.max(0, Number(call.durationMs)) : 0;
    const id = call?.id || call?.callId || `legacy-${output.length}`;
    const args = call?.args || {};
    output.push({ type: 'tool', tool, args, callId: id, at: cursor });
    cursor += duration;
    output.push({
      type: 'result',
      tool,
      ok: call?.ok !== false,
      text: call?.text || call?.error || '',
      callId: id,
      at: cursor,
    });
    cursor += 1;
  }
  return output;
}

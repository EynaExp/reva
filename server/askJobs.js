import { randomUUID } from 'node:crypto';
import { commitFailedAnswer } from './analysisRecords.js';

export function jobPayload(job) {
  const payload = {
    id: job.id, status: job.status, events: job.events || [], question: job.question,
    createdAt: job.createdAt, updatedAt: job.updatedAt, replaceIndex: job.replaceIndex,
    decisionMode: job.decisionMode === true,
  };
  if (job.status === 'done') Object.assign(payload, job.result || {});
  if (job.error) payload.error = job.error;
  return payload;
}

export function createJobManager({ answer, save, audit = () => {}, isLive = s => !s.deleted }) {
  const jobs = new Map();
  function persist(session, job) {
    if (!isLive(session)) return;
    const record = { ...jobPayload(job), result: undefined };
    // The answer lives in chatHistory; the job points to it rather than duplicating versions/evidence.
    for (const key of ['answer', 'toolCalls', 'thinking', 'usage', 'model', 'mode', 'evidence', 'message', 'diagnostics', 'completion']) delete record[key];
    record.messageId = job.result?.message?.id || job.messageId;
    const answer = job.result?.message;
    record.versionId = answer?.versions?.[answer.selectedVersion]?.id || answer?.id || job.versionId;
    session.jobs = [...(session.jobs || []).filter(j => j.id !== job.id), record].slice(-20);
    save(session);
  }
  function notify(job, message) {
    for (const listener of job.listeners) {
      try { listener(message); } catch { /* a dropped stream must not break the job */ }
    }
  }
  function start(session, question, config, options = {}) {
    if (session.busy || session.deleted) throw new Error('This session is unavailable or already processing a question.');
    const controller = new AbortController();
    const job = {
      id: randomUUID(), sessionId: session.id, status: 'running', question,
      replaceIndex: options.replaceIndex, decisionMode: options.decisionMode === true,
      createdAt: new Date().toISOString(),
      events: [], sequence: 0, listeners: new Set(), controller,
    };
    jobs.set(job.id, job);
    session.busy = true;
    session.activeJobId = job.id;
    persist(session, job);
    const restoreChatHistory = Array.isArray(options.restoreChatHistory) ? options.restoreChatHistory : null;
    let checkpoint;
    const emit = event => {
      if (job.status !== 'running') return;
      const envelope = { ...event, at: Date.now(), id: `${job.id}:${++job.sequence}` };
      job.events.push(envelope);
      if (job.events.length > 200) job.events.shift();
      job.updatedAt = new Date().toISOString();
      if (event.type === 'tool') audit(options.auditUser, event, session);
      notify(job, { type: 'log', event: envelope });
      if (!checkpoint) checkpoint = setTimeout(() => {
        checkpoint = null;
        persist(session, job);
      }, 300);
    };
    job.done = Promise.resolve().then(async () => {
      const result = await answer(session, question, config, emit, controller.signal, options);
      controller.signal.throwIfAborted();
      if (!isLive(session)) return;
      job.status = 'done';
      job.result = result;
      if (result.message) result.message.events = [...job.events];
    }).catch(err => {
      if (job.status !== 'running') return;
      job.status = controller.signal.aborted || err?.name === 'AbortError' ? 'cancelled' : 'error';
      job.error = job.status === 'cancelled' ? 'Stopped by user' : (err.message || 'Analysis failed');
      job.events.push({
        type: 'error',
        text: job.error,
        at: Date.now(),
        id: `${job.id}:${++job.sequence}`,
      });
      job.updatedAt = new Date().toISOString();
      if (restoreChatHistory) {
        session.chatHistory = restoreChatHistory;
      } else if (job.status === 'error' && !Number.isInteger(options.replaceIndex) && isLive(session)) {
        // Keep the question and a failed assistant turn in the conversation so
        // the UI can render the failure after its post-job refresh.
        try {
          job.result = {
            message: commitFailedAnswer(session, question, {
              error: job.error,
              events: [...job.events],
              model: options.model,
              provider: options.provider,
            }, options),
          };
        } catch {
          // The job payload still carries the error and events for the UI.
        }
      }
    }).finally(() => {
      clearTimeout(checkpoint);
      session.busy = false;
      if (session.activeJobId === job.id) session.activeJobId = null;
      job.controller = null;
      job.updatedAt = new Date().toISOString();
      if (isLive(session)) persist(session, job);
      notify(job, { type: 'final', job });
      job.listeners.clear();
      const expiry = setTimeout(() => jobs.delete(job.id), 10 * 60 * 1000);
      expiry.unref?.();
    });
    return job;
  }
  function cancelSession(session, reason = 'Session deleted') {
    session.deleted = true;
    for (const [id, job] of jobs) {
      if (job.sessionId !== session.id) continue;
      job.controller?.abort();
      if (job.status === 'running') {
        job.status = 'cancelled';
        job.error = reason;
        notify(job, { type: 'final', job });
        job.listeners.clear();
      }
      jobs.delete(id);
    }
  }
  function get(session, id) {
    const live = jobs.get(id);
    if (live?.sessionId === session.id) return live;
    const stored = session.jobs?.find(j => j.id === id);
    if (!stored) return null;
    const message = session.chatHistory?.find(m => m.id === stored.messageId);
    const version = message?.versions?.find(v => v.id === stored.versionId) || message;
    return { ...stored, sessionId: session.id, listeners: new Set(),
      result: version ? { ...version, answer: version.content, message: version } : undefined };
  }
  function restore(session) {
    let changed = false;
    for (const job of session.jobs || []) {
      if (job.status !== 'running') continue;
      job.status = 'interrupted';
      job.error = 'Analysis interrupted by a server restart. The previous answer is preserved; retry to continue.';
      changed = true;
    }
    session.activeJobId = null;
    if (changed) save(session);
  }
  return { jobs, start, get, cancelSession, restore };
}

import { randomUUID } from 'node:crypto';

export function answerSnapshot(result) {
  return {
    id: result.id || randomUUID(), role: 'assistant', content: result.answer ?? result.content ?? '',
    model: result.model || '', provider: result.provider || '', mode: result.mode || '',
    decisionMode: result.decisionMode === true,
    usage: result.usage || null, toolCalls: result.toolCalls || [],
    thinking: result.thinking || null, evidence: result.evidence || [],
    diagnostics: result.diagnostics || [], events: result.events || [],
    completion: result.completion || null,
    createdAt: result.createdAt || new Date().toISOString(),
  };
}

export function commitAnswer(session, question, result, options = {}) {
  const history = session.chatHistory ||= [];
  const next = answerSnapshot(result);
  if (Number.isInteger(options.replaceIndex)) {
    const previous = history[options.replaceIndex];
    if (previous?.role !== 'assistant') throw new Error('The answer to regenerate no longer exists.');
    const versions = previous.versions?.length ? [...previous.versions] : [answerSnapshot(previous)];
    versions.push(next);
    history[options.replaceIndex] = { ...next, id: previous.id || next.id, versions, selectedVersion: versions.length - 1 };
    return history[options.replaceIndex];
  }
  if (options.appendUser !== false) {
    history.push({
      id: randomUUID(), role: 'user', content: question,
      ...(Array.isArray(options.selectedSkills) && options.selectedSkills.length ? { selectedSkills: [...options.selectedSkills] } : {}),
    });
  }
  history.push(next);
  return next;
}

/**
 * Persist a failed turn so the question and the failure stay in the
 * conversation instead of disappearing when the provider errors out.
 */
export function commitFailedAnswer(session, question, result = {}, options = {}) {
  const history = session.chatHistory ||= [];
  const message = {
    id: result.id || randomUUID(), role: 'assistant',
    content: String(result.error || 'Analysis failed'),
    model: result.model || '', provider: result.provider || '', mode: 'error',
    error: String(result.error || 'Analysis failed'),
    events: Array.isArray(result.events) ? result.events : [],
    toolCalls: [], thinking: null, evidence: [], diagnostics: [], usage: null,
    createdAt: new Date().toISOString(),
  };
  if (Number.isInteger(options.replaceIndex)) {
    const previous = history[options.replaceIndex];
    if (previous?.role === 'assistant') {
      const versions = previous.versions?.length ? [...previous.versions] : [answerSnapshot(previous)];
      versions.push(message);
      history[options.replaceIndex] = { ...message, id: previous.id || message.id, versions, selectedVersion: versions.length - 1 };
      return history[options.replaceIndex];
    }
    history.push(message);
    return message;
  }
  if (options.appendUser !== false) {
    history.push({
      id: randomUUID(), role: 'user', content: question,
      ...(Array.isArray(options.selectedSkills) && options.selectedSkills.length
        ? { selectedSkills: [...options.selectedSkills] } : {}),
    });
  }
  history.push(message);
  return message;
}

export function selectAnswerVersion(message, index) {
  if (!Number.isInteger(index) || !message?.versions?.[index]) throw new Error('Answer version not found.');
  return { ...message.versions[index], id: message.id, versions: message.versions, selectedVersion: index };
}

export function findEvidence(session, id) {
  for (const message of session.chatHistory || []) {
    for (const version of [message, ...(message.versions || [])]) {
      const item = version.evidence?.find(e => e.id === id);
      if (item) return item;
    }
  }
  return null;
}

export function findingsContext(session) {
  return (session.findings || []).slice(-30).map(f => {
    const source = findEvidence(session, f.evidenceId);
    return `${f.status === 'verified' ? 'User-verified finding' : 'User hypothesis'}: ${f.text}\n` +
      (source ? `Evidence [evidence:${source.id}] (${source.tool}): ${source.text.slice(0, 1800)}` : 'No saved tool evidence.');
  }).join('\n\n');
}

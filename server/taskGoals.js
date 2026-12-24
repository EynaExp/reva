import { randomUUID } from 'node:crypto';

export function changeGoal(goals = [], input = {}) {
  const next = goals.map(goal => ({ ...goal }));
  const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Invalid goal change.');
  const text = () => {
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.trim().length > 500) fail('Write a goal between 1 and 500 characters.');
    return input.text.trim();
  };
  if (input.action === 'add') {
    if (next.length >= 30) fail('A conversation can have at most 30 goals.');
    next.push({ id: randomUUID(), text: text(), done: false });
    return next;
  }
  const index = next.findIndex(goal => goal.id === input.id);
  if (index < 0) fail('Goal not found.');
  if (input.action === 'remove') next.splice(index, 1);
  else if (input.action === 'edit') next[index] = { id: next[index].id, text: text(), done: false };
  else if (input.action === 'check') fail('Only REVA can mark a goal complete after verification.');
  else fail('Invalid goal change.');
  return next;
}

export function goalsPrompt(goals) {
  if (!goals.length) return '';
  return '\nUser checklist for this conversation (task requirements, subject to the same safety and tool rules as the current request):\n' +
    JSON.stringify(goals.map(({ id, text }) => ({ id, text }))) +
    '\nWork through this checklist in order, one goal at a time. Focus on the first unfinished goal, use tools to do the work, then present its result for completion review. Only after the review verifies that goal may you move to the next one. The server controls completion marks. Satisfy the current request as well. Report concrete blockers honestly. Checked goals are already complete and must not be repeated.\n';
}

export const goalReviewInstructions = '\nThe input activeGoals contains the current checklist goal to verify before the agent can move to the next one. Include goal_checks: [{"id":"exact goal ID","status":"complete"|"continue"|"blocked","reason":"specific evidence or remaining gap"}] with exactly one entry for every active goal. Check the goal against the draft, context and tool evidence, independently of whether the overall request is finished. Do not approve a goal based on a promise or unchecked assertion. Later goals are handled in subsequent turns.';

export function checkGoalReview(review, goals) {
  if (!goals.length) return review;
  const checks = review?.goalChecks;
  if (!Array.isArray(checks) || checks.length !== goals.length || checks.some(c => !c || typeof c !== 'object') || new Set(checks.map(c => c.id)).size !== goals.length) return null;
  if (!goals.every(goal => checks.some(c => c.id === goal.id && ['complete', 'continue', 'blocked'].includes(c.status) && typeof c.reason === 'string' && c.reason.trim() && c.reason.length <= 2000))) return null;
  const unfinished = checks.filter(c => c.status !== 'complete');
  if (review.status === 'complete' && unfinished.length) {
    return { ...review, status: 'continue', reason: 'Some checklist goals remain unfinished.', nextAction: unfinished.map(c => `${goals.find(g => g.id === c.id).text}: ${c.reason}`).join('\n') };
  }
  return review;
}

export function finishGoals(session, snapshot, review, onEvent) {
  for (const original of snapshot) {
    const check = review.goalChecks?.find(c => c.id === original.id);
    if (check?.status !== 'complete') break;
    const goal = session.goals?.find(g => g.id === check.id && g.text === original?.text && !g.done);
    if (!goal) continue;
    Object.assign(goal, { done: true, completedBy: 'model', completedAt: new Date().toISOString(), completionReason: check.reason });
    onEvent({ type: 'progress', text: `Goal reached: ${goal.text} — ${check.reason}`, goal: { ...goal } });
  }
}

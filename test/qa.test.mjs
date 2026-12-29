import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
const skillDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-qa-skills-'));
process.env.REVA_DATA_DIR = skillDataDir;
const { answerQuestion, listModels, setServerLlmDefaults, testConnection, inspectorCompletion } = await import('../server/qa.js');
const { addSkill, deleteSkill } = await import('../server/auth.js');
test.after(() => fs.rmSync(skillDataDir, { recursive: true, force: true }));

async function provider(t, respond, { autoReview = true } = {}) {
  const requests = [];
  const reviews = [];
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : null;
    const isReview = JSON.stringify(body).includes('REVA_COMPLETION_REVIEW');
    if (isReview) reviews.push(body);
    // Existing protocol fixtures focus on the execution turn. New goal-loop
    // scenarios disable this default and exercise the reviewer explicitly.
    let response;
    if (isReview && autoReview) {
      const text = JSON.stringify({ status: 'complete', reason: 'The fixture answer satisfies the fixture request.', next_action: '' });
      if (req.url.endsWith('/responses')) response = { output_text: text };
      else if (req.url.endsWith('/messages')) response = { content: [{ type: 'text', text }] };
      else if (req.url.includes(':generateContent')) response = { candidates: [{ content: { parts: [{ text }] } }] };
      else if (req.url.endsWith('/api/chat')) response = { message: { content: text } };
      else response = { choices: [{ message: { content: text } }] };
    } else {
      requests.push(body);
      response = respond(body, requests.length, req);
    }
    res.writeHead(response.status || 200, { 'Content-Type': response.sse ? 'text/event-stream' : 'application/json' });
    res.end(response.sse || JSON.stringify(response));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { requests, reviews, config: { provider: 'custom', model: 'primary', apiKey: '', baseUrl: `http://127.0.0.1:${server.address().port}/v1` } };
}
const session = () => ({ analysis: { filename: 'fixture', files: [] }, availableTools: [], mcp: {}, chatHistory: [] });

test('admin-assigned skills are injected only into their target agents when enabled', async t => {
  const created = [
    addSkill({ name: 'Chat guide', description: 'Chat only', instructions: 'CHAT_SKILL_MARKER: cite exact addresses.', agents: ['chat'] }),
    addSkill({ name: 'Inspector guide', instructions: 'INSPECTOR_SKILL_MARKER: keep names minimal.', agents: ['inspector'] }),
    addSkill({ name: 'MITRE guide', instructions: 'MITRE_SKILL_MARKER: prefer sub-techniques.', agents: ['mitre'] }),
    addSkill({ name: 'Disabled guide', instructions: 'DISABLED_SKILL_MARKER', agents: ['chat'], enabled: false }),
    addSkill({ name: 'User selected guide', instructions: 'USER_SELECTED_MARKER: apply only when picked.', agents: ['inspector'] }),
  ];
  t.after(() => {
    for (const skill of created) {
      try { deleteSkill(skill.id); } catch { /* already removed */ }
    }
  });
  const p = await provider(t, () => textReply('Done.'));
  const s = session();
  await answerQuestion(s, 'Check the fixture.', p.config);
  const chatSystem = p.requests[0].messages[0].content;
  assert.match(chatSystem, /CHAT_SKILL_MARKER/);
  assert.match(chatSystem, /Chat guide/);
  assert.doesNotMatch(chatSystem, /INSPECTOR_SKILL_MARKER|MITRE_SKILL_MARKER|DISABLED_SKILL_MARKER|USER_SELECTED_MARKER/);

  const selectedSession = session();
  await answerQuestion(selectedSession, 'Use the selected skill.', p.config, () => {}, undefined, { selectedSkills: [created.at(-1).id] });
  const selectedSystem = p.requests.at(-1).messages[0].content;
  assert.match(selectedSystem, /USER_SELECTED_MARKER/);
  assert.match(selectedSystem, /explicitly selected/);
  assert.match(selectedSystem, /CHAT_SKILL_MARKER/);
  assert.doesNotMatch(selectedSystem, /DISABLED_SKILL_MARKER/);

  await inspectorCompletion(p.config, 'Explain the selected block.', { source: 'int main(void) {}' });
  const inspectorSystem = p.requests.at(-1).messages[0].content;
  assert.match(inspectorSystem, /INSPECTOR_SKILL_MARKER/);
  assert.match(inspectorSystem, /USER_SELECTED_MARKER/);
  assert.doesNotMatch(inspectorSystem, /CHAT_SKILL_MARKER|MITRE_SKILL_MARKER|DISABLED_SKILL_MARKER/);

  await inspectorCompletion(p.config, 'Map this finding.', { finding: { text: 'fixture' } }, undefined, 'mitre');
  const mitreSystem = p.requests.at(-1).messages[0].content;
  assert.match(mitreSystem, /MITRE_SKILL_MARKER/);
  assert.doesNotMatch(mitreSystem, /CHAT_SKILL_MARKER|INSPECTOR_SKILL_MARKER|DISABLED_SKILL_MARKER|USER_SELECTED_MARKER/);
});

test('Responses identifies REVA and distinguishes client restrictions from key errors', async t => {
  const agents = [];
  const { config } = await provider(t, (_, count, req) => {
    agents.push(req.headers['user-agent']);
    return { status: count === 3 ? 401 : 403, error: { message: count === 1 ? '仅支持最新交互式官方编程客户端使用' : 'Permission denied' } };
  });
  const probe = () => testConnection({ ...config, apiMode: 'responses' });
  await assert.rejects(probe(), /Client restricted .*direct API/);
  await assert.rejects(probe(), /Access denied .*permissions/);
  await assert.rejects(probe(), /Authentication failed .*API key/);
  assert.equal(agents[0], 'REVA');
});

const textReply = (content, finish_reason = 'stop') => ({ choices: [{ message: { content }, finish_reason }] });
const reviewReply = (status, reason, next_action = '') => textReply(JSON.stringify({ status, reason, next_action }));
const toolReply = (name, args = '{}', id = 'call_fixture') => ({ choices: [{ message: {
  tool_calls: [{ id, type: 'function', function: { name, arguments: args } }],
} }] });

test('saved checklist goals drive the prompt and keep the loop running until every goal is reviewed', async t => {
  let reviews = 0;
  const p = await provider(t, body => {
    if (body.messages[0].content.startsWith('REVA_COMPLETION_REVIEW')) {
      const payload = JSON.parse(body.messages.at(-1).content);
      assert.deepEqual(payload.activeGoals, [{ id: 'key', text: 'Find and verify the key' }]);
      reviews++;
      return textReply(JSON.stringify({ status: 'complete', reason: 'Answer supplied.', next_action: '', goal_checks: [
        { id: 'key', status: reviews === 1 ? 'continue' : 'complete', reason: reviews === 1 ? 'The key has not been checked.' : 'Tool fixture_tool verified CANDIDATE.' },
      ] }));
    }
    assert.match(body.messages[0].content, /Find and verify the key/);
    assert.doesNotMatch(body.messages[0].content, /ALREADY_DONE/);
    if (reviews === 0) return textReply('CANDIDATE is likely the key.');
    if (!body.messages.some(message => message.role === 'tool')) return toolReply('fixture_tool');
    return textReply('CANDIDATE is the key; fixture_tool verified it.');
  }, { autoReview: false });
  const s = session();
  s.goals = [{ id: 'key', text: 'Find and verify the key', done: false }, { id: 'old', text: 'ALREADY_DONE', done: true }];
  s.availableTools = [{ name: 'fixture_tool' }];
  s.mcp.callTool = async () => ({ text: 'CANDIDATE verified against validation logic' });
  const events = [];
  const result = await answerQuestion(s, 'Work on my checklist.', p.config, event => events.push(event));
  assert.equal(reviews, 2);
  assert.equal(result.completion.status, 'complete');
  assert.equal(s.goals[0].done, true);
  assert.equal(s.goals[0].completedBy, 'model');
  assert.match(s.goals[0].completionReason, /verified CANDIDATE/);
  assert.ok(events.some(event => event.text?.startsWith('Goal reached:')));
  assert.ok(result.thinking.steps.some(step => step.text?.startsWith('Goal reached:')));
});

test('a missing or malformed goal review cannot mark goals complete', async t => {
  const p = await provider(t, body => body.messages[0].content.startsWith('REVA_COMPLETION_REVIEW')
    ? textReply(JSON.stringify({ status: 'complete', reason: 'Claimed complete.', next_action: '', goal_checks: [null] }))
    : textReply('An unverified answer.'), { autoReview: false });
  const s = session(); s.goals = [{ id: 'key', text: 'Verify the key', done: false }];
  const result = await answerQuestion(s, 'Do my goal.', p.config);
  assert.equal(result.completion.status, 'incomplete');
  assert.equal(s.goals[0].done, false);
});

test('blocked goals stay open after preceding goals are verified in order', async t => {
  const p = await provider(t, body => {
    if (!body.messages[0].content.startsWith('REVA_COMPLETION_REVIEW')) return textReply('Here is the explanation; accessing the external service requires a credential.');
    const goal = JSON.parse(body.messages.at(-1).content).activeGoals[0];
    return textReply(JSON.stringify({ status: goal.id === 'a' ? 'continue' : 'blocked', reason: 'An external credential is required.', next_action: 'Supply the credential.', goal_checks: [
      { id: goal.id, status: goal.id === 'a' ? 'complete' : 'blocked', reason: goal.id === 'a' ? 'The explanation covers the supplied context.' : 'An external credential is required.' },
    ] }));
  }, { autoReview: false });
  const s = session(); s.goals = [{ id: 'a', text: 'Explain the context', done: false }, { id: 'b', text: 'Access the service', done: false }];
  const result = await answerQuestion(s, 'Do the checklist.', p.config);
  assert.equal(result.completion.status, 'blocked');
  assert.equal(s.goals[0].done, true);
  assert.equal(s.goals[1].done, false);
});

test('the agent verifies each goal and emits its completion before starting the next', async t => {
  const s = session();
  s.goals = [{ id: 'a', text: 'Explain the first result', done: false }, { id: 'b', text: 'Explain the second result', done: false }];
  let turns = 0;
  const reviews = [];
  const events = [];
  const p = await provider(t, body => {
    if (body.messages[0].content.startsWith('REVA_COMPLETION_REVIEW')) {
      const goals = JSON.parse(body.messages.at(-1).content).activeGoals;
      assert.equal(goals.length, 1);
      reviews.push(goals[0].id);
      return textReply(JSON.stringify({ status: 'complete', reason: 'The current explanation is supported.', next_action: '', goal_checks: [
        { id: goals[0].id, status: 'complete', reason: 'The supplied context supports this explanation.' },
      ] }));
    }
    turns++;
    if (turns === 1) assert.equal(s.goals[0].done, false);
    else {
      assert.equal(s.goals[0].done, true, 'first goal completed before second generation');
      assert.equal(s.goals[1].done, false);
      assert.ok(events.some(event => event.goal?.id === 'a' && event.goal.done));
      assert.match(body.messages.at(-1).content, /next unfinished goal: Explain the second result/);
    }
    return textReply(turns === 1 ? 'The first result is explained.' : 'Both results have now been explained.');
  }, { autoReview: false });
  const result = await answerQuestion(s, 'Do my checklist.', p.config, event => events.push(event));
  assert.equal(result.completion.status, 'complete');
  assert.equal(turns, 2);
  assert.deepEqual(reviews, ['a', 'b']);
  assert.ok(s.goals.every(goal => goal.done && goal.completedBy === 'model'));
  assert.deepEqual(events.filter(event => event.goal).map(event => event.goal.id), ['a', 'b']);
});

test('goal loop keeps tools after eight turns and checks the final deliverable before saving', async t => {
  const p = await provider(t, (body, count) => {
    const response = count <= 14 ? toolReply('fixture_tool', JSON.stringify({ probe: count }), `probe_${count}`)
      : count === 15 ? textReply('Recovered key CANDIDATE; the final probe verified it.')
      : reviewReply('complete', 'A concrete key and its verification are present in the tool evidence.');
    return { ...response, usage: { total_tokens: 3 } };
  }, { autoReview: false });
  const s = session();
  s.availableTools = [{ name: 'fixture_tool' }];
  let executed = 0;
  s.mcp.callTool = async (_name, { probe }) => { executed++; return { text: `Probe ${probe}: ${probe === 14 ? 'CANDIDATE verified against validation logic' : 'additional constraint found'}` }; };
  const events = [];
  const result = await answerQuestion(s, 'Recover and verify the key.', p.config, e => events.push(e));
  assert.equal(executed, 14);
  assert.ok(p.requests.slice(0, 15).every(body => body.tools?.some(tool => tool.function.name === 'fixture_tool')));
  assert.equal(result.completion.status, 'complete');
  assert.equal(result.message.completion.status, 'complete');
  assert.equal(result.evidence.length, 14);
  assert.equal(result.usage.total_tokens, 48, 'review usage is included');
  assert.equal(p.reviews.length, 1);
  const review = JSON.parse(p.reviews[0].messages.at(-1).content);
  assert.equal(review.question, 'Recover and verify the key.');
  assert.equal(review.evidence.results.at(-1).text, 'Probe 14: CANDIDATE verified against validation logic');
  assert.equal(events.at(-1).text, 'Answer ready');
});

test('a premature plan is rejected, malformed arguments do not run, and failed tools are repaired', async t => {
  const p = await provider(t, (body, count) => {
    if (count === 1) return textReply('I will inspect the check and find the password.');
    if (count === 2) return reviewReply('continue', 'The answer is only a plan; no password has been recovered.', 'Call fixture_tool to inspect the validation logic.');
    if (count === 3) return toolReply('fixture_tool', '{broken');
    if (count === 4) {
      assert.match(body.messages.at(-1).content, /correct arguments/);
      return toolReply('fixture_tool', '{"offset":"0x2038"}');
    }
    if (count === 5) return toolReply('fixture_tool', '{"offset":8248}');
    if (count === 6) return textReply('The verified password is CANDIDATE.');
    return reviewReply('complete', 'The candidate was recovered and checked against the validation logic.');
  }, { autoReview: false });
  const s = session();
  s.availableTools = [{ name: 'fixture_tool', inputSchema: { type: 'object', properties: { offset: { type: 'integer' } } } }];
  const offsets = [];
  s.mcp.callTool = async (_name, { offset }) => {
    offsets.push(offset);
    if (typeof offset !== 'number') return { isError: true, text: 'offset must be an integer, not a hexadecimal string' };
    return { text: 'CANDIDATE recovered from bytes at offset 8248 and verified against the check' };
  };
  const result = await answerQuestion(s, 'Find and verify the password.', p.config);
  assert.deepEqual(offsets, ['0x2038', 8248], 'malformed JSON never executes as empty arguments');
  assert.deepEqual(result.toolCalls.map(call => call.ok), [false, false, true]);
  assert.equal(result.answer, 'The verified password is CANDIDATE.');
  assert.equal(s.chatHistory.length, 2, 'intermediate drafts stay out of saved answers');
  assert.equal(result.diagnostics.filter(d => d.kind === 'completion_review').length, 2);
  assert.match(p.requests[2].messages.at(-1).content, /not yet met/);
});

test('identical failed attempts get a change-of-approach prompt and stop with honest partial results', async t => {
  const p = await provider(t, body => body.tools ? toolReply('fixture_tool') : textReply('No password was recovered; the lookup failed.'));
  const s = session();
  s.availableTools = [{ name: 'fixture_tool' }];
  let executed = 0;
  s.mcp.callTool = async () => { executed++; return { isError: true, text: 'Function not found' }; };
  const result = await answerQuestion(s, 'Find the password.', p.config);
  assert.equal(executed, 4);
  assert.ok(p.requests.some(body => body.messages.some(m => /Change approach now/.test(m.content))));
  assert.equal(result.completion.status, 'incomplete');
  assert.match(result.answer, /^\*\*Task incomplete:\*\* Repeated tool attempts/);
  assert.equal(result.evidence.length, 4);
});

test('tool budget bounds execution inside a batch and an unmet goal stays incomplete', async t => {
  const previous = process.env.REVA_AGENT_MAX_TOOL_CALLS;
  process.env.REVA_AGENT_MAX_TOOL_CALLS = '2';
  t.after(() => { if (previous === undefined) delete process.env.REVA_AGENT_MAX_TOOL_CALLS; else process.env.REVA_AGENT_MAX_TOOL_CALLS = previous; });
  const p = await provider(t, (body, count) => {
    if (count === 1) return { choices: [{ message: { tool_calls: Array.from({ length: 5 }, (_, n) => ({ id: `batch_${n}`, type: 'function', function: { name: 'fixture_tool', arguments: JSON.stringify({ n }) } })) } }] };
    assert.equal(body.tools, undefined, 'tools are removed only when their actual budget is exhausted');
    if (count === 2) return textReply('There is still work to do.');
    if (count === 3) return reviewReply('continue', 'The key is still missing.', 'Inspect the remaining constraints.');
    return textReply('Two probes completed, but the key is not recovered.');
  }, { autoReview: false });
  const s = session();
  s.availableTools = [{ name: 'fixture_tool' }];
  let executed = 0;
  s.mcp.callTool = async (_name, { n }) => { executed++; return { text: `Constraint ${n}` }; };
  const result = await answerQuestion(s, 'Recover the key.', p.config);
  assert.equal(executed, 2);
  assert.equal(result.evidence.filter(e => e.ok).length, 2);
  assert.equal(result.evidence.filter(e => !e.ok).length, 3);
  assert.equal(result.completion.status, 'incomplete');
  assert.match(result.answer, /tool-call limit/);
});

test('invalid completion checks never silently certify a draft', async t => {
  const p = await provider(t, () => textReply('Everything is solved.'), { autoReview: false });
  const result = await answerQuestion(session(), 'Solve this task.', p.config);
  assert.equal(p.reviews.length, 2);
  assert.equal(result.completion.status, 'incomplete');
  assert.match(result.answer, /^\*\*Task incomplete:/);
  assert.equal(result.diagnostics.filter(d => d.kind === 'invalid_completion_review').length, 2);
});

test('truncated drafts continue even if a reviewer tries to approve them', async t => {
  const p = await provider(t, (_body, count) => count === 1 ? textReply('The answer is', 'length')
    : count === 3 ? textReply('The complete explanation.') : reviewReply('complete', 'The draft is sufficient.'), { autoReview: false });
  const result = await answerQuestion(session(), 'Explain the result.', p.config);
  assert.equal(p.requests.length, 4);
  assert.equal(result.answer, 'The complete explanation.');
  assert.equal(result.completion.status, 'complete');
  assert.equal(result.diagnostics[0].status, 'continue');
});

test('concrete external blockers are saved as blocked with a way to continue', async t => {
  const p = await provider(t, (_body, count) => count === 1 ? textReply('The encrypted archive requires a password.')
    : reviewReply('blocked', 'The encrypted archive cannot be opened with the supplied files.', 'Provide the archive password or an unencrypted copy.'), { autoReview: false });
  const result = await answerQuestion(session(), 'Analyze the files in this encrypted archive.', p.config);
  assert.equal(result.completion.status, 'blocked');
  assert.match(result.answer, /^\*\*Task blocked:/);
  assert.match(result.answer, /To continue:.*Provide the archive password/s);
});

test('stopping during completion review cannot commit a late answer', async t => {
  const controller = new AbortController();
  const p = await provider(t, (_body, count) => {
    if (count === 1) return textReply('Draft result.');
    controller.abort();
    return reviewReply('complete', 'Approved too late.');
  }, { autoReview: false });
  const s = session();
  await assert.rejects(answerQuestion(s, 'Complete this task.', p.config, () => {}, controller.signal));
  assert.equal(s.chatHistory.length, 0);
});

test('long tool loops get a progress checkpoint and continue from reviewer guidance', async t => {
  const previousReviews = process.env.REVA_AGENT_MAX_REVIEWS;
  process.env.REVA_AGENT_MAX_REVIEWS = '1';
  t.after(() => { if (previousReviews === undefined) delete process.env.REVA_AGENT_MAX_REVIEWS; else process.env.REVA_AGENT_MAX_REVIEWS = previousReviews; });
  let toolTurns = 0;
  let checkpointDraft = false;
  let reviewCalls = 0;
  let continued = false;
  const p = await provider(t, body => {
    if (body.messages[0].content.startsWith('REVA_COMPLETION_REVIEW')) {
      reviewCalls++;
      const payload = JSON.parse(body.messages.at(-1).content);
      if (payload.draft.includes('Draft after 24 turns')) {
        assert.equal(payload.checkpoint, true);
        assert.equal(payload.turnsUsed, 24);
        assert.match(body.messages[0].content, /Checkpoint review/);
        assert.match(body.messages[0].content, /genuinely different approach/);
        return reviewReply('continue', 'Only a progress draft was produced.', 'Run fixture_tool with the final verification target.');
      }
      return reviewReply('complete', 'The final answer is verified.');
    }
    if (!body.tools) {
      checkpointDraft = true;
      return textReply('Draft after 24 turns: the patch is not finished.');
    }
    if (continued) return textReply('Final verified answer.');
    if (toolTurns >= 24) {
      const guidance = body.messages.find(message => message.role === 'system' && /Progress check after 24 turns/.test(message.content || ''));
      assert.match(guidance?.content || '', /Run fixture_tool with the final verification target/);
      continued = true;
      return textReply('Final verified answer.');
    }
    toolTurns++;
    return toolReply('fixture_tool', JSON.stringify({ n: toolTurns }), `call_${toolTurns}`);
  }, { autoReview: false });
  const s = session();
  s.availableTools = [{ name: 'fixture_tool' }];
  s.mcp.callTool = async (_name, { n }) => ({ text: `Probe ${n} completed` });
  const result = await answerQuestion(s, 'Recover and verify the key.', p.config);
  assert.equal(toolTurns, 24);
  assert.equal(checkpointDraft, true);
  assert.equal(reviewCalls, 2);
  assert.equal(result.answer, 'Final verified answer.');
  assert.equal(result.completion.status, 'complete');
  assert.ok(p.requests.some(body => body.messages.some(message => message.role === 'system'
    && /Run fixture_tool with the final verification target/.test(message.content || ''))));
});

test('follow-up questions carry saved tool evidence from the previous answer', async t => {
  let checked = false;
  const p = await provider(t, body => {
    const saved = body.messages.find(message => message.role === 'system' && /Recent tool evidence saved/.test(message.content || ''));
    assert.ok(saved, 'prior evidence context is included in follow-up requests');
    assert.match(saved.content, /\[evidence:e_saved1234567890\] fixture_tool/);
    assert.match(saved.content, /verified key material/);
    checked = true;
    return textReply('Follow-up answer.');
  });
  const s = session();
  s.chatHistory = [
    { role: 'user', content: 'Recover the key.' },
    { role: 'assistant', content: 'Recovered [evidence:e_saved1234567890].', evidence: [
      { id: 'e_saved1234567890', tool: 'fixture_tool', args: { probe: 1 }, ok: true, text: 'Probe 1: verified key material found in bytes.' },
    ] },
  ];
  const result = await answerQuestion(s, 'Continue from what you found.', p.config);
  assert.equal(checked, true);
  assert.equal(result.answer, 'Follow-up answer.');
  assert.equal(result.completion.status, 'complete');
});

test('fallback models share the analysis budget instead of restarting an unlimited loop', async t => {
  const previous = process.env.REVA_AGENT_MAX_TURNS;
  process.env.REVA_AGENT_MAX_TURNS = '3';
  t.after(() => { if (previous === undefined) delete process.env.REVA_AGENT_MAX_TURNS; else process.env.REVA_AGENT_MAX_TURNS = previous; });
  const p = await provider(t, body => {
    if (body.model === 'primary') return textReply(null);
    return body.tools ? toolReply('fixture_tool') : textReply('One constraint was recovered; the key is still missing.');
  });
  const s = session();
  s.availableTools = [{ name: 'fixture_tool' }];
  let executed = 0;
  s.mcp.callTool = async () => { executed++; return { text: 'One constraint' }; };
  const result = await answerQuestion(s, 'Recover the key.', p.config, () => {}, undefined, { fallbackConfigs: [{ ...p.config, model: 'fallback' }] });
  assert.equal(executed, 1);
  assert.equal(p.requests.length, 4);
  assert.equal(result.completion.turns, 3);
  assert.equal(result.completion.status, 'incomplete');
  assert.equal(result.model, 'fallback');
  assert.match(result.answer, /analysis turn limit/);
});

test('tool progress streams before execution and reasoning reaches the thinking card', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (body.messages[0].content.startsWith('REVA_COMPLETION_REVIEW')) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(reviewReply('complete', 'The fixture result is verified.')));
    } else if (body.messages.some(m => m.role === 'tool')) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(textReply('Verified fixture result.')));
    } else {
      assert.equal(body.stream, true);
      res.setHeader('content-type', 'text/event-stream');
      res.write('data: '+JSON.stringify({ choices: [{ delta: { reasoning_content: 'PRIVATE_REASONING_FIXTURE' } }] })+'\n\n');
      res.write('data: '+JSON.stringify({ choices: [{ delta: { content: 'I am checking the validation function.', tool_calls: [{ index: 0, id: 'live_call', type: 'function', function: { name: 'fixture_tool', arguments: '{}' } }] } }] })+'\n\n');
      await gate;
      res.end('data: '+JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })+'\n\ndata: [DONE]\n\n');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const s = session();
  s.availableTools = [{ name: 'fixture_tool' }];
  s.mcp.callTool = async () => { calls++; return { text: 'VERIFIED_RESULT' }; };
  const events = [];
  const result = await answerQuestion(s, 'Inspect and verify the fixture.', {
    provider: 'custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
  }, event => {
    events.push(event);
    if (event.type === 'progress' && (event.thinking || /thinking|analyzing/i.test(event.text))) {
      assert.equal(calls, 0, 'stream activity precedes completed tool execution');
      release();
    }
  });
  assert.equal(calls, 1);
  assert.ok(events.some(e => e.type === 'progress' && e.text === 'I am checking the validation function.'));
  assert.ok(events.some(e => e.thinking === true && String(e.text).includes('PRIVATE_REASONING_FIXTURE')), 'reasoning reaches the thinking stream');
  assert.match(JSON.stringify(result.thinking), /PRIVATE_REASONING_FIXTURE/);
  assert.ok(result.thinking.steps.some(step => step.kind === 'progress'));
  assert.equal(result.completion.status, 'complete');
});

test('providers that reject streaming still complete with status updates', async t => {
  const p = await provider(t, body => body.stream ? { status: 400, error: { message: 'stream is not supported' } } : textReply('Compatible answer.'));
  const events = [];
  const result = await answerQuestion(session(), 'Explain the fixture.', p.config, e => events.push(e));
  assert.equal(result.answer, 'Compatible answer.');
  assert.deepEqual(p.requests.map(body => body.stream), [true, false]);
  assert.ok(events.some(e => e.type === 'status' && e.text.includes('does not support streaming')));
});

test('an interrupted chat stream never executes partial tools or commits an answer', async t => {
  const p = await provider(t, () => ({ sse: 'data: '+JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'partial', type: 'function', function: { name: 'fixture_tool', arguments: '{}' } }] } }] })+'\n\n' }));
  const s = session();
  s.availableTools = [{ name: 'fixture_tool' }];
  let calls = 0;
  s.mcp.callTool = async () => { calls++; return { text: 'Must not execute' }; };
  await assert.rejects(answerQuestion(s, 'Inspect the fixture.', p.config), /stream ended before a completed response/);
  assert.equal(calls, 0);
  assert.equal(s.chatHistory.length, 0);
});

test('model receives inline chart instructions and chart replies survive saved history', async t => {
  const answer = 'Measured file entropy.\n\n```reva-chart\n' + JSON.stringify({ type: 'line', title: 'Entropy', yMin: 0, yMax: 8, series: [{ name: 'Entropy', points: [[0, 0], [4096, 8]] }] }) + '\n```';
  const p = await provider(t, () => ({ choices: [{ message: { content: answer } }] }));
  const s = session();
  const result = await answerQuestion(s, 'Show an entropy graph.', p.config);
  assert.equal(result.answer, answer);
  assert.equal(s.chatHistory.at(-1).content, answer);
  assert.match(p.requests[0].messages[0].content, /Use leanrea_entropy/);
  assert.match(p.requests[0].messages[0].content, /fenced reva-chart/);
  assert.match(p.requests[0].messages[0].content, /never invent data/);
  assert.ok(p.requests[0].tools.some(tool => tool.function.name === 'leanrea_entropy'));
});

test('model context includes 50 recent session messages without discarding saved history', async t => {
  const previous = process.env.REVA_CHAT_HISTORY_MESSAGES;
  delete process.env.REVA_CHAT_HISTORY_MESSAGES;
  t.after(() => {
    if (previous === undefined) delete process.env.REVA_CHAT_HISTORY_MESSAGES;
    else process.env.REVA_CHAT_HISTORY_MESSAGES = previous;
  });
  const p = await provider(t, () => ({ choices: [{ message: { content: 'Context received' } }] }));
  const s = session();
  const history = Array.from({ length: 60 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `Saved message ${i}` }));
  s.chatHistory = history.map(message => ({ ...message }));
  await answerQuestion(s, 'Continue this session', p.config);
  assert.deepEqual(p.requests[0].messages.slice(1, -1), history.slice(-50));
  assert.deepEqual(p.requests[0].messages.at(-1), { role: 'user', content: 'Continue this session' });
  assert.deepEqual(s.chatHistory.slice(0, 60), history);
  assert.equal(s.chatHistory.length, 62);
  const other = session();
  await answerQuestion(other, 'Start another session', p.config);
  assert.deepEqual(p.requests[1].messages.slice(1), [{ role: 'user', content: 'Start another session' }]);
});

test('model history limit supports configuration and bounds invalid or excessive values', async t => {
  const previous = process.env.REVA_CHAT_HISTORY_MESSAGES;
  t.after(() => {
    if (previous === undefined) delete process.env.REVA_CHAT_HISTORY_MESSAGES;
    else process.env.REVA_CHAT_HISTORY_MESSAGES = previous;
  });
  const p = await provider(t, () => ({ choices: [{ message: { content: 'Configured context received' } }] }));
  const history = Array.from({ length: 208 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `History ${i}` }));
  for (const [value, expected] of [['100', 100], ['2', 2], ['500', 200], ['', 50], ['0', 50], ['-2', 50], ['invalid', 50], ['Infinity', 50], ['2.5', 50]]) {
    process.env.REVA_CHAT_HISTORY_MESSAGES = value;
    const s = session();
    s.chatHistory = history.map(message => ({ ...message }));
    await answerQuestion(s, 'Current question', p.config);
    assert.deepEqual(p.requests.at(-1).messages.slice(1, -1), history.slice(-expected), `History limit ${JSON.stringify(value)}`);
    assert.deepEqual(s.chatHistory.slice(0, history.length), history);
  }
});

for (const [name, response] of [
  ['missing message', { choices: [{ finish_reason: 'content_filter' }] }],
  ['null content', { choices: [{ message: { content: null }, finish_reason: 'stop' }] }],
  ['empty content', { choices: [{ message: { content: '' }, finish_reason: 'stop' }] }],
]) test(`${name} retries once and preserves an honest diagnostic`, async t => {
  setServerLlmDefaults({});
  const p = await provider(t, () => response);
  const result = await answerQuestion(session(), 'q', p.config);
  assert.equal(p.requests.length, 2);
  assert.equal(result.mode, 'provider-diagnostic');
  assert.doesNotMatch(result.answer, /usually.*safety|tools.*disabled/i);
  assert.ok(result.diagnostics.length >= 2);
});

test('fallback continues from completed tool evidence and totals usage across models', async t => {
  const p = await provider(t, (body, count) => {
    const usage = { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 };
    if (count === 1) return { usage, choices: [{ message: { tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'fixture_tool', arguments: '{}' } }] } }] };
    if (body.model === 'primary') return { usage, choices: [{ message: { content: null } }] };
    const evidence = body.messages.find(m => m.role === 'tool').content.match(/\[evidence:[^\]]+\]/)[0];
    return { usage, choices: [{ message: { content: `Verified ${evidence}` } }] };
  });
  const s = session();
  let calls = 0;
  s.availableTools = [{ name: 'fixture_tool' }];
  s.mcp.callTool = async () => { calls++; return { text: 'EXACT_TOOL_PROOF' }; };
  const result = await answerQuestion(s, 'q', p.config, () => {}, undefined, { fallbackConfigs: [{ ...p.config, model: 'fallback' }] });
  assert.equal(calls, 1);
  assert.equal(result.model, 'fallback');
  assert.equal(result.evidence[0].text, 'EXACT_TOOL_PROOF');
  assert.equal(result.usage.total_tokens, 48);
  assert.equal(result.message.model, 'fallback');
  assert.equal(result.message.toolCalls[0].evidenceId, result.evidence[0].id);
  assert.ok(p.requests.at(-1).messages.some(m => m.role === 'tool' && m.content.includes('EXACT_TOOL_PROOF')));
});

test('failed regeneration preserves the answer; abort cannot commit a late answer', async t => {
  const p = await provider(t, () => ({ choices: [{ message: { content: null } }] }));
  const s = session();
  s.chatHistory = [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'Keep original' }];
  await assert.rejects(answerQuestion(s, 'q', p.config, () => {}, undefined, { replaceIndex: 1, appendUser: false }));
  assert.equal(s.chatHistory[1].content, 'Keep original');
  await assert.rejects(answerQuestion(s, 'q', p.config, () => {}, AbortSignal.abort()));
  assert.equal(s.chatHistory.length, 2);
});

test('SSE provider usage and finish reason survive parsing', async t => {
  const p = await provider(t, () => ({ sse: 'data: {"choices":[{"delta":{"content":"SSE answer"}}]}\n\ndata: {"choices":[{"finish_reason":"stop"}],"usage":{"total_tokens":15}}\n\ndata: [DONE]\n\n' }));
  const result = await answerQuestion(session(), 'q', p.config);
  assert.equal(result.answer, 'SSE answer');
  assert.equal(result.usage.total_tokens, 15);
});

const responsesStream = (...events) => events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');

test('Responses streaming supports connection checks, tool continuations and exact usage', async t => {
  const p = await provider(t, (body, count) => {
    if (body.stream !== true) return { status: 400, error: { message: 'Upstream request failed' } };
    const output = count === 2
      ? [{ type: 'function_call', call_id: 'call_stream', name: 'fixture_tool', arguments: '{"arg":"value"}' }]
      : [{ type: 'message', content: [{ type: 'output_text', text: count === 1 ? 'ok' : 'Verified streamed evidence' }] }];
    return { sse: responsesStream(
      { type: 'response.created', response: { status: 'in_progress', output: [] } },
      { type: 'response.output_text.delta', delta: 'Do not duplicate this delta' },
      { type: 'response.completed', response: { status: 'completed', output, usage: { input_tokens: 4, output_tokens: 2 } } },
    ) };
  });
  const config = { ...p.config, provider: 'responses', apiMode: 'responses', model: 'gpt-6.1-sol', apiKey: 'fixture-key' };
  assert.equal((await testConnection(config)).reply, 'ok');
  const s = session();
  s.availableTools = [{ name: 'fixture_tool' }];
  let calls = 0;
  s.mcp.callTool = async (name, args) => {
    calls++;
    assert.equal(name, 'fixture_tool');
    assert.deepEqual(args, { arg: 'value' });
    return { text: 'STREAM_TOOL_PROOF' };
  };
  const result = await answerQuestion(s, 'Inspect the fixture.', config);
  assert.equal(calls, 1);
  assert.equal(result.answer, 'Verified streamed evidence');
  assert.equal(result.model, 'gpt-6.1-sol');
  assert.equal(result.usage.total_tokens, 12);
  assert.equal(result.evidence[0].text, 'STREAM_TOOL_PROOF');
  const continuation = p.requests[2].input.find(item => item.type === 'function_call_output');
  assert.equal(continuation.call_id, 'call_stream');
  assert.match(continuation.output, /STREAM_TOOL_PROOF/);
  assert.equal(s.chatHistory.length, 2);
});

for (const type of ['error', 'response.failed', 'interrupted']) {
  test(`Responses ${type} streams preserve history and never execute partial tools`, async t => {
    const p = await provider(t, () => ({ sse: responsesStream(
      { type: 'response.output_item.added', item: { type: 'function_call', call_id: 'partial', name: 'fixture_tool', arguments: '{}' } },
      ...(type === 'interrupted' ? [] : [{ type, error: { message: 'Rejected fixture-key' }, response: { error: { message: 'Rejected fixture-key' } } }]),
    ) }));
    const config = { ...p.config, provider: 'responses', apiMode: 'responses', apiKey: 'fixture-key' };
    const s = session();
    s.chatHistory = [{ role: 'user', content: 'Earlier question' }, { role: 'assistant', content: 'Keep earlier answer' }];
    const original = structuredClone(s.chatHistory);
    s.availableTools = [{ name: 'fixture_tool' }];
    let calls = 0;
    s.mcp.callTool = async () => { calls++; return { text: 'Must not execute' }; };
    await assert.rejects(answerQuestion(s, 'Continue.', config), error => {
      assert.doesNotMatch(error.message, /fixture-key/);
      assert.match(error.message, type === 'interrupted' ? /stream ended before a completed response/ : /stream failed: Rejected \[redacted\]/);
      return true;
    });
    assert.equal(calls, 0);
    assert.deepEqual(s.chatHistory, original);
  });
}

test('Responses retries a transient upstream failure reported inside the event stream', async t => {
  let attempts = 0;
  const p = await provider(t, () => {
    attempts++;
    if (attempts === 1) {
      return { sse: responsesStream({
        type: 'response.failed',
        response: { id: 'resp_failed', status: 'failed', error: { code: 'upstream_error', message: 'Upstream request failed' } },
      }) };
    }
    return { sse: responsesStream({
      type: 'response.completed',
      response: {
        id: 'resp_recovered',
        status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'READY' }] }],
        usage: { input_tokens: 4, output_tokens: 1, total_tokens: 5 },
      },
    }) };
  });
  const config = { ...p.config, provider: 'responses', apiMode: 'responses', model: 'gpt-6.3-astra', apiKey: 'fixture-key' };
  const result = await answerQuestion(session(), 'Say ready.', config);
  assert.equal(attempts, 2);
  assert.equal(result.answer, 'READY');
});

test('decision helper requests structured choices and persists the mode', async t => {
  setServerLlmDefaults({});
  const content = 'Compare the options.\n\n```reva-decision\n{"question":"Which direction?","options":[{"label":"Patch","description":"Apply the fix","reply":"Review the patch."},{"label":"Keygen","description":"Test locally","reply":"Test the keygen."}]}\n```';
  const p = await provider(t, () => ({ choices: [{ message: { content } }] }));
  const s = session();
  const result = await answerQuestion(s, 'Should I review a patch or test the keygen?', p.config, () => {}, undefined, { decisionMode: true });
  assert.match(p.requests[0].messages[0].content, /DECISION_HELP_MODE:.*reva-decision/s);
  assert.equal(result.decisionMode, true);
  assert.equal(result.message.decisionMode, true);
  assert.equal(s.chatHistory[1].decisionMode, true);
  assert.equal(result.answer, content);
});

const fixtureAnswer = 'Native provider answer';
const nativeFixtures = {
  anthropic: {
    basePath: '/v1',
    chat: '/messages',
    list: '/models',
    headers: { 'x-api-key': 'fixture-key', 'anthropic-version': '2023-06-01' },
    models: { data: [{ id: 'fixture-model' }] },
    answer: { content: [{ type: 'text', text: fixtureAnswer }], usage: { input_tokens: 4, output_tokens: 2 } },
    call: { content: [{ type: 'tool_use', id: 'toolu_fixture', name: 'fixture_tool', input: { arg: 'value' } }] },
    instructions: body => body.system,
    declaration: body => body.tools[0].input_schema,
    evidence: body => body.messages.at(-1).content.find(part => part.type === 'tool_result').content,
  },
  gemini: {
    basePath: '/v1beta',
    chat: '/models/fixture-model:generateContent',
    list: '/models',
    headers: { 'x-goog-api-key': 'fixture-key' },
    models: { models: [
      { name: 'models/fixture-model', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/embeddings', supportedGenerationMethods: ['embedContent'] },
    ] },
    answer: {
      candidates: [{ content: { parts: [{ text: 'Private fixture text', thought: true }, { text: fixtureAnswer }] } }],
      usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 },
    },
    call: {
      candidates: [{ content: { parts: [
        { functionCall: { id: 'gemini-id', name: 'fixture_tool', args: { arg: 'value' } }, thoughtSignature: 'fixture-signature' },
      ] } }],
    },
    instructions: body => body.systemInstruction.parts[0].text,
    declaration: body => body.tools[0].functionDeclarations[0].parametersJsonSchema,
    evidence: body => {
      const call = body.contents.at(-2).parts[0];
      assert.equal(call.thoughtSignature, 'fixture-signature');
      const result = body.contents.at(-1).parts[0].functionResponse;
      assert.equal(result.id, call.functionCall.id);
      assert.equal(result.name, 'fixture_tool');
      return result.response.output;
    },
  },
  ollama: {
    basePath: '/api',
    chat: '/chat',
    list: '/tags',
    headers: {},
    models: { models: [{ name: 'fixture-model' }] },
    answer: { message: { content: fixtureAnswer }, prompt_eval_count: 4, eval_count: 2 },
    call: { message: { tool_calls: [{ function: { name: 'fixture_tool', arguments: { arg: 'value' } } }] } },
    instructions: body => body.messages[0].content,
    declaration: body => body.tools[0].function.parameters,
    evidence: body => {
      assert.equal(body.messages.at(-1).tool_name, 'fixture_tool');
      return body.messages.at(-1).content;
    },
  },
};

for (const [type, fixture] of Object.entries(nativeFixtures)) {
  test(type + ' lists models, tests connectivity, and continues a tool turn', async t => {
    const routes = [];
    const p = await provider(t, (body, count, req) => {
      routes.push({ path: req.url, headers: req.headers });
      if (req.method === 'GET') return fixture.models;
      if (count === 3) return fixture.call;
      return fixture.answer;
    });
    const config = {
      ...p.config, apiMode: type, apiKey: type === 'ollama' ? '' : 'fixture-key',
      baseUrl: p.config.baseUrl.replace(/\/v1$/, ''), model: 'fixture-model',
    };
    assert.deepEqual((await listModels(config)).models, ['fixture-model']);
    assert.equal((await testConnection(config)).reply, fixtureAnswer);
    const s = session();
    s.availableTools = [{ name: 'fixture_tool' }];
    s.mcp.callTool = async (name, args) => ({ text: 'Tool output from ' + name + ' ' + args.arg });
    const result = await answerQuestion(s, 'Reply after using the fixture tool.', config);
    assert.equal(result.answer, fixtureAnswer);
    assert.equal(result.usage.total_tokens, 6);
    assert.equal(result.evidence[0].text, 'Tool output from fixture_tool value');
    assert.deepEqual(routes.map(({ path }) => path), [fixture.basePath + fixture.list, ...Array(3).fill(fixture.basePath + fixture.chat)]);
    for (const { headers } of routes) {
      for (const [header, value] of Object.entries(fixture.headers)) assert.equal(headers[header], value);
      assert.equal(headers.authorization, undefined);
    }
    assert.match(fixture.instructions(p.requests[1]), /Reply with the single word/);
    assert.equal(fixture.declaration(p.requests[2]).type, 'object');
    assert.match(fixture.evidence(p.requests[3]), /Tool output from fixture_tool value/);
  });
}

for (const [mode, path, response] of [
  ['azure-chat', '/v1/chat/completions', { choices: [{ message: { content: fixtureAnswer } }] }],
  ['azure-responses', '/v1/responses', { output: [{ type: 'message', content: [{ type: 'output_text', text: fixtureAnswer }] }] }],
]) test(mode + ' uses the Azure resource key header', async t => {
  const requests = [];
  const p = await provider(t, (_body, _count, req) => {
    requests.push({ url: req.url, key: req.headers['api-key'], authorization: req.headers.authorization });
    return response;
  });
  const tested = await testConnection({ ...p.config, apiMode: mode, apiKey: 'azure-fixture-key' });
  assert.equal(tested.reply, fixtureAnswer);
  assert.deepEqual(requests, [{ url: path, key: 'azure-fixture-key', authorization: undefined }]);
});

test('a different native endpoint never inherits the workspace API key', async t => {
  let sentRequests = 0;
  const p = await provider(t, () => { sentRequests++; return nativeFixtures.anthropic.answer; });
  setServerLlmDefaults({ baseUrl: 'https://default.example/v1', apiKey: 'workspace-key' });
  t.after(() => setServerLlmDefaults({}));
  const { apiKey, ...config } = p.config;
  await assert.rejects(testConnection({ ...config, apiMode: 'anthropic' }), /No API key configured/);
  assert.equal(sentRequests, 0);
});

test('Responses model switch recovers from an upstream rejection of prior assistant turns', async t => {
  const p = await provider(t, (body) => {
    const hasAssistantTurn = (body.input || []).some(item => item.role === 'assistant');
    if (hasAssistantTurn) return { status: 400, error: { message: 'Upstream request failed' } };
    return {
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'SWITCH_OK' }] }],
    };
  });
  const config = { ...p.config, provider: 'responses', apiMode: 'responses', model: 'gpt-6.1-sol', apiKey: 'fixture-key' };
  const s = session();
  s.chatHistory = [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: 'The first answer came from another model.', model: 'old-model' },
  ];
  const result = await answerQuestion(s, 'Continue after switching models.', config);
  assert.equal(result.answer, 'SWITCH_OK');
  assert.equal(p.requests.length, 2);
  assert.ok(p.requests[0].input.some(item => item.role === 'assistant'));
  assert.ok(!p.requests[1].input.some(item => item.role === 'assistant'));
  assert.ok(p.requests[1].input.some(item => item.content.includes('The first answer came from another model.')));
  assert.equal(p.requests[1].input.length, 1);
  assert.ok(p.requests[1].input[0].content.includes('[Previous conversation]') && p.requests[1].input[0].content.includes('[Current question]'));
});

test('Responses retry recovers from a call_id transcript rejection', async t => {
  const p = await provider(t, (body) => {
    const hasFunctionOutput = (body.input || []).some(item => item.type === 'function_call_output');
    if (hasFunctionOutput) {
      return { status: 400, error: { message: 'function_call_output requires call_id on HTTP requests; continuation via previous_response_id is only supported on Responses WebSocket v2' } };
    }
    return { output: [{ type: 'message', content: [{ type: 'output_text', text: 'CALL_ID_OK' }] }] };
  });
  const config = { ...p.config, provider: 'responses', apiMode: 'responses', model: 'gpt-6.1-sol', apiKey: 'fixture-key' };
  const s = session();
  s.chatHistory = [
    { role: 'user', content: 'Inspect it.' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_old', type: 'function', function: { name: 'fixture_tool', arguments: '{}' } }] },
    { role: 'tool', content: 'FIXTURE_EVIDENCE' },
  ];
  const result = await answerQuestion(s, 'Continue after the model switch.', config);
  assert.equal(result.answer, 'CALL_ID_OK');
  assert.equal(p.requests.length, 2);
  assert.ok(p.requests[0].input.some(item => item.type === 'function_call_output'));
  assert.ok(!p.requests[1].input.some(item => item.type === 'function_call_output' || item.type === 'function_call'));
});

test('Responses retry collapses consecutive user items into one transcript message', async t => {
  const p = await provider(t, (body) => {
    const roles = (body.input || []).map(item => item.role);
    if (roles.filter(role => role === 'user').length > 1) {
      return { status: 400, error: { message: 'Upstream request failed' } };
    }
    return { output: [{ type: 'message', content: [{ type: 'output_text', text: 'COLLAPSED_OK' }] }] };
  });
  const config = { ...p.config, provider: 'responses', apiMode: 'responses', model: 'gpt-6.1-sol', apiKey: 'fixture-key' };
  const s = session();
  s.chatHistory = [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: 'First answer from another model.', model: 'old-model' },
    { role: 'user', content: 'Second question' },
    { role: 'assistant', content: 'Second answer from another model.', model: 'old-model' },
  ];
  const result = await answerQuestion(s, 'Third question after the switch.', config);
  assert.equal(result.answer, 'COLLAPSED_OK');
  assert.equal(p.requests.length, 2);
  assert.equal(p.requests[1].input.length, 1);
  assert.ok(p.requests[1].input[0].content.includes('First answer from another model.'));
  assert.ok(p.requests[1].input[0].content.includes('Third question after the switch.'));
});

test('Responses retries a transient upstream 400 instead of failing immediately', async t => {
  const p = await provider(t, (_body, count) => {
    if (count <= 2) return { status: 400, error: { message: 'Upstream request failed' } };
    return { output: [{ type: 'message', content: [{ type: 'output_text', text: 'TRANSIENT_OK' }] }] };
  });
  const config = { ...p.config, provider: 'responses', apiMode: 'responses', model: 'gpt-6.1-sol', apiKey: 'fixture-key' };
  const s = session();
  s.chatHistory = [{ role: 'user', content: 'First question' }, { role: 'assistant', content: 'First answer.', model: 'old-model' }];
  const result = await answerQuestion(s, 'Continue after switching models.', config);
  assert.equal(result.answer, 'TRANSIENT_OK');
  assert.ok(p.requests.length >= 3);
});

test('tool schemas without properties are normalized for strict OpenAI-compatible providers', async t => {
  const p = await provider(t, () => textReply('ok'), { autoReview: false });
  const s = session();
  s.availableTools = [
    { name: 'binary_session', description: 'no args', inputSchema: { type: 'object' } },
    { name: 'fixture_tool', description: 'has args', inputSchema: { type: 'object', properties: { offset: { type: 'integer' } }, required: ['offset'] } },
    { name: 'missing_schema', description: 'no schema' },
  ];
  await answerQuestion(s, 'Say ok', p.config);
  const sent = p.requests[0].tools;
  assert.deepEqual(sent.find(t => t.function.name === 'binary_session').function.parameters, { type: 'object', properties: {} });
  assert.deepEqual(sent.find(t => t.function.name === 'missing_schema').function.parameters, { type: 'object', properties: {} });
  const withArgs = sent.find(t => t.function.name === 'fixture_tool').function.parameters;
  assert.deepEqual(withArgs.properties, { offset: { type: 'integer' } });
  assert.deepEqual(withArgs.required, ['offset']);
  assert.ok(sent.every(t => t.function.parameters?.type === 'object' && t.function.parameters.properties && typeof t.function.parameters.properties === 'object'));
});

test('Gemini-style prompt blocks are reported clearly instead of as missing messages', async t => {
  const p = await provider(t, () => ({
    response: {
      promptFeedback: {
        blockReason: 'OTHER',
        blockReasonMessage: "This request was blocked by Gemini's filters.",
      },
    },
  }));
  const config = { ...p.config, model: 'ag/gemini-4-hydrogen' };
  const s = session();
  s.chatHistory = [{ role: 'user', content: 'Earlier question' }, { role: 'assistant', content: 'Earlier answer.' }];
  await assert.rejects(
    answerQuestion(s, 'Blocked question', config),
    /provider blocked this request \(OTHER\).*Rephrase the question/s,
  );
  assert.ok(p.requests.length >= 1);
});

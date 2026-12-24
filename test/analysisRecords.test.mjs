import test from 'node:test';
import assert from 'node:assert/strict';
import { commitAnswer, selectAnswerVersion, findingsContext } from '../server/analysisRecords.js';

test('regeneration preserves evidence and old answer versions without duplicating the question', () => {
  const session = { chatHistory: [] };
  commitAnswer(session, 'Question', { answer: 'First', model: 'model-a', evidence: [{ id: 'e_one', tool: 'decompile', text: 'proof' }] });
  commitAnswer(session, 'Question', { answer: 'Second', model: 'model-b', usage: { total_tokens: 42 } }, { replaceIndex: 1, appendUser: false });
  assert.equal(session.chatHistory.length, 2);
  const message = session.chatHistory[1];
  assert.equal(message.versions.length, 2);
  assert.equal(message.selectedVersion, 1);
  const original = selectAnswerVersion(message, 0);
  assert.equal(original.content, 'First');
  assert.equal(original.model, 'model-a');
  assert.equal(original.evidence[0].text, 'proof');
  session.chatHistory[1] = original;
  session.findings = [{ text: 'Saved fact', evidenceId: 'e_one', status: 'verified' }];
  assert.match(findingsContext(session), /Saved fact[\s\S]*proof/);
  assert.throws(() => selectAnswerVersion(message, 99));
});

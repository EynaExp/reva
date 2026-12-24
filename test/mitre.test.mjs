import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mitreVersion, extractTechniqueIds, mapFinding, mapSessionFindings, isMitreMappingRequest, extractAnswerMappings, mapChatRequest } from '../server/mitre.js';

async function provider(t, respond) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    const reply = respond(body, requests.length);
    res.writeHead(reply.status || 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply.body ?? { choices: [{ message: { content: reply.content } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return {
    requests,
    config: { provider: 'custom', model: 'fixture-model', apiKey: '', baseUrl: `http://127.0.0.1:${server.address().port}/v1` },
  };
}

test('MITRE catalogue loads a valid ATT&CK version and extracts trusted technique IDs', () => {
  assert.equal(mitreVersion(), '20.1');
  assert.deepEqual(extractTechniqueIds('Uses T1059.001 and t1059, plus T9999 and T1059.0012.'), ['T1059.001', 'T1059']);
  assert.deepEqual(extractTechniqueIds('No techniques here.'), []);
  assert.deepEqual(
    extractTechniqueIds('T1059 T1059.001 T1027 T1105 T1071.001 T1552.001'),
    ['T1059', 'T1059.001', 'T1027', 'T1105', 'T1071.001'],
    'mapping is bounded to five techniques per finding',
  );
});

test('mapFinding asks the provider with the catalogue and filters invented IDs', async t => {
  const p = await provider(t, () => ({
    content: '```json\n{"techniques":["t1059.001","T1059","T9999","T1059.001"],"rationale":"Fixture rationale."}\n```',
  }));
  const session = {
    chatHistory: [{ role: 'assistant', evidence: [{ id: 'e1', tool: 'decompile_function', text: 'EVIL_EVIDENCE_EXCERPT' }] }],
  };
  const techniques = await mapFinding(session, { text: 'Payload persists after reboot', evidenceId: 'e1' }, p.config);
  assert.deepEqual(techniques, ['T1059.001', 'T1059']);
  assert.equal(p.requests.length, 1);
  const system = p.requests[0].messages[0].content;
  const input = JSON.parse(p.requests[0].messages[1].content);
  assert.match(system, /Map one security finding/);
  assert.match(system, /Return JSON only/);
  assert.equal(input.finding.text, 'Payload persists after reboot');
  assert.equal(input.evidence.excerpt, 'EVIL_EVIDENCE_EXCERPT');
  assert.match(input.catalogue, /^## /);
  assert.match(input.catalogue, /T1059\.001 PowerShell/);
});

test('mapFinding trusts IDs in finding text without calling the provider', async t => {
  const p = await provider(t, () => ({ content: '{"techniques":["T1027"]}' }));
  const techniques = await mapFinding({ chatHistory: [] }, { text: 'Drops a PowerShell stage (T1059.001).' }, p.config);
  assert.deepEqual(techniques, ['T1059.001']);
  assert.equal(p.requests.length, 0);
});

test('mapFinding returns no techniques for unusable or failed replies', async t => {
  const malformed = await provider(t, () => ({ content: 'No JSON mapping available.' }));
  assert.deepEqual(await mapFinding({ chatHistory: [] }, { text: 'Unclear behavior' }, malformed.config), []);
  const failed = await provider(t, () => ({ status: 503, body: { error: { message: 'fixture unavailable' } } }));
  await assert.rejects(mapFinding({ chatHistory: [] }, { text: 'Unclear behavior' }, failed.config), /fixture unavailable|503|Failed/i);
});

test('mapSessionFindings maps only unmapped findings and stops on provider failure', async t => {
  const p = await provider(t, (body) => {
    const finding = JSON.parse(body.messages[1].content).finding;
    if (finding.text.includes('FAIL_ME')) return { status: 503, body: { error: { message: 'fixture unavailable' } } };
    return { content: '{"techniques":["T1027"],"rationale":"Fixture mapping."}' };
  });
  const session = {
    chatHistory: [],
    findings: [
      { id: 'a', text: 'Already mapped T1059.001', techniques: ['T1059.001'] },
      { id: 'b', text: 'Obfuscated payload' },
      { id: 'c', text: 'FAIL_ME' },
      { id: 'd', text: 'Never reached' },
    ],
  };
  const result = await mapSessionFindings(session, p.config);
  assert.equal(result.mapped, 1);
  assert.equal(result.pending, 3);
  assert.match(result.error, /fixture unavailable/);
  assert.deepEqual(session.findings.map(finding => finding.techniques), [['T1059.001'], ['T1027'], undefined, undefined]);
  const sent = p.requests.map(body => JSON.parse(body.messages[1].content).finding.text);
  assert.equal(sent[0], 'Obfuscated payload');
  assert.ok(sent.length >= 2);
  assert.ok(sent.slice(1).every(text => text === 'FAIL_ME'), 'the bulk map stops after the failing finding');
});
test('MITRE mapping requests are detected without treating every MITRE mention as a mapping request', () => {
  for (const question of ['map to mitre', 'Map the findings to ATT&CK', 'tag these TTPs', 'Please annotate findings with MITRE techniques']) {
    assert.equal(isMitreMappingRequest(question), true, question);
  }
  for (const question of ['What is MITRE ATT&CK?', 'Explain T1059.001', 'Show the MITRE tab', 'Summarize this binary']) {
    assert.equal(isMitreMappingRequest(question), false, question);
  }
});
test('extractAnswerMappings parses mapping tables and bullets while skipping negated or fenced mentions', () => {
  const session = { chatHistory: [{ role: 'assistant', evidence: [{ id: 'e_row', tool: 'strings', text: 'ssdp' }] }] };
  const answer = [
    '## Final MITRE ATT&CK Mapping (verified)',
    '| Technique | ID | Evidence | Confidence |',
    '| --- | --- | --- | --- |',
    '| **Network Service Discovery** | T1046 | SSDP `M-SEARCH` broadcast [evidence:e_row] | **High** |',
    '| **Application Layer Protocol** | T1071 | HTTP probe | **Moderate** |',
    '- **Process Discovery** (T1057): reads /proc [evidence:missing]',
    '- **T1027 dropped** — ANSI escapes were radix highlighting.',
    '| **Scheduled Task** | T1053.005, T1053 | fixture | High |',
    '```json',
    '{"technique":"T1105"}',
    '```',
  ].join('\n');
  const mappings = extractAnswerMappings(answer, session);
  assert.deepEqual(mappings.map(entry => entry.techniques), [['T1046'], ['T1071'], ['T1057'], ['T1053.005', 'T1053']]);
  assert.equal(mappings[0].text, 'Network Service Discovery — SSDP M-SEARCH broadcast');
  assert.equal(mappings[0].evidenceId, 'e_row');
  assert.equal(mappings[1].evidenceId, '');
  assert.equal(mappings[1].text, 'Application Layer Protocol — HTTP probe');
  assert.equal(mappings[2].evidenceId, '', 'unknown evidence IDs are not linked');
  assert.equal(mappings[2].text, 'Process Discovery (T1057): reads /proc');
  assert.equal(mappings.some(entry => entry.text.includes('dropped') || entry.techniques.includes('T1027')), false);
  assert.equal(mappings.some(entry => entry.techniques.includes('T1105')), false, 'fenced code is ignored');
});
test('mapChatRequest persists mappings from a chat answer when the session has no findings yet', async () => {
  const session = { chatHistory: [], findings: [] };
  const answer = '- Network Service Discovery (T1046): SSDP broadcast\n- **T1027 dropped** — ANSI highlighting';
  const events = [];
  const result = await mapChatRequest(session, 'map to mitre', { answer }, null, { onStatus: event => events.push(event) });
  assert.equal(result.mapped, 0);
  assert.equal(result.added, 1);
  assert.equal(result.pending, 0);
  assert.equal(result.error, null);
  assert.equal(session.findings.length, 1);
  assert.equal(session.findings[0].status, 'hypothesis');
  assert.deepEqual(session.findings[0].techniques, ['T1046']);
  assert.equal(session.findings[0].text, 'Network Service Discovery (T1046): SSDP broadcast');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'status');
  assert.match(events[0].text, /Mapped 1 finding to MITRE ATT&CK \(saved 1 finding\)/);
  assert.equal(await mapChatRequest(session, 'What is MITRE ATT&CK?', { answer }, null), null);
});
test('mapChatRequest tags existing findings and avoids duplicating techniques listed in the answer', async t => {
  const p = await provider(t, () => ({ content: '{"techniques":["T1027"],"rationale":"Fixture mapping."}' }));
  const session = {
    chatHistory: [{ role: 'assistant', evidence: [{ id: 'e1', tool: 'strings', text: 'evidence' }] }],
    findings: [{ id: 'saved-1', text: 'Obfuscated payload', evidenceId: '', status: 'hypothesis' }],
  };
  const answer = [
    '| Technique | ID | Evidence | Confidence |',
    '| --- | --- | --- | --- |',
    '| **Obfuscation** | T1027 | encoded stage [evidence:e1] | High |',
    '| **Process Discovery** | T1057 | reads /proc | High |',
  ].join('\n');
  const events = [];
  const result = await mapChatRequest(session, 'map findings to ATT&CK', { answer }, p.config, { onStatus: event => events.push(event) });
  assert.deepEqual(result, { mapped: 1, added: 1, pending: 0, error: null, changed: true });
  assert.equal(p.requests.length, 1);
  assert.deepEqual(session.findings.map(finding => [finding.text, finding.techniques]), [
    ['Obfuscated payload', ['T1027']],
    ['Process Discovery — reads /proc', ['T1057']],
  ]);
  assert.equal(events.length, 1);
  assert.match(events[0].text, /Mapped 2 findings to MITRE ATT&CK \(saved 1 finding, tagged 1 existing finding\)/);
  const again = await mapChatRequest(session, 'map findings to ATT&CK', { answer }, p.config);
  assert.equal(again.mapped, 0);
  assert.equal(again.added, 0);
  assert.equal(session.findings.length, 2, 'repeating the request does not duplicate mapped findings');
});

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSandbox, removeSandbox } from '../server/container.js';
import { startMcpAndAnalyze } from '../server/analyzer.js';
import { answerQuestion, setServerLlmDefaults } from '../server/qa.js';
import { getActiveServer } from '../server/aiServers.js';
import { loadOpencodeLlm } from '../server/modelConfig.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync('/tmp/reva-evaluation-');
const output = process.env.REVA_EVAL_OUTPUT || path.join(work, 'results.json');
const report = { startedAt: new Date().toISOString(), cases: [] };
const active = getActiveServer();
const config = active ? { ...active, model: active.defaultModel || active.models[0] } : (loadOpencodeLlm() || {});
setServerLlmDefaults(config);
try {
  for (const stripped of [false, true]) {
    const binary = path.join(work, stripped ? 'argument-check-stripped' : 'argument-check-debug');
    execFileSync('cc', ['-O0', stripped ? '-s' : '-g', '-o', binary, path.join(root, 'test/fixtures/argument-check.c')]);
    const accepted = spawnSync(binary, ['REVA_TEST_42'], { encoding: 'utf8' });
    const rejected = spawnSync(binary, ['wrong'], { encoding: 'utf8' });
    const testCase = { stripped, groundTruth: { accepted: { stdout: accepted.stdout.trim(), exitCode: accepted.status }, rejected: { stdout: rejected.stdout.trim(), exitCode: rejected.status } } };
    let container, mcp;
    try {
      container = await createSandbox({ sessionId: randomUUID(), hostFilePath: binary, filename: path.basename(binary) });
      const analyzed = await startMcpAndAnalyze(container.mcp, container.filename, container.targetPath, container.files);
      mcp = analyzed.mcp;
      const session = { id: randomUUID(), container, ...analyzed, chatHistory: [] };
      const events = [];
      const result = await answerQuestion(session,
        'Inspect this binary with tools. Recover the argument check (even if main is unnamed), the exact accepted input, both output messages, and the success/failure exit codes. Cite tool evidence.',
        config, event => events.push(event), AbortSignal.timeout(90_000));
      testCase.result = result;
      testCase.events = events;
      testCase.passed = result.mode !== 'provider-diagnostic' &&
        ['REVA_TEST_42', 'REVA_VERIFIED_OK', 'REVA_TRY_AGAIN'].every(value => result.answer.includes(value)) &&
        /\b0\b/.test(result.answer) && /\b7\b/.test(result.answer) && Boolean(result.evidence?.some(e => e.ok));
    } catch (err) { testCase.error = err.message; testCase.passed = false; }
    finally { mcp?.close(); if (container) await removeSandbox(container); }
    report.cases.push(testCase);
    fs.writeFileSync(output, JSON.stringify(report, null, 2), { mode: 0o600 });
    console.log(`${stripped ? 'Stripped ELF' : 'Debug ELF'}: ${testCase.passed ? 'PASS' : 'FAIL'}${testCase.error ? ` (${testCase.error})` : ''}`);
  }
} finally { fs.writeFileSync(output, JSON.stringify(report, null, 2), { mode: 0o600 }); }
console.log(`Evaluation report: ${output}`);
if (!report.cases.every(c => c.passed)) process.exitCode = 1;

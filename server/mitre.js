import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { inspectorCompletion } from './qa.js';
import { findEvidence } from './analysisRecords.js';

const DATA_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data', 'mitre-attack.json');
const TECHNIQUE_PATTERN = /^T\d{4}(?:\.\d{3})?$/;
const TECHNIQUE_IN_TEXT = /T\d{4}(?:\.\d{3})?/gi;
const MAX_PER_FINDING = 5;
const MAX_CHAT_FINDINGS = 25;
const MAX_FINDINGS_PER_SESSION = 100;
const FINDING_TEXT_LIMIT = 2000;
const MAP_TIMEOUT_MS = 45_000;
const MITRE_REQUEST = /\b(?:mitre|att&ck|ttps?)\b/i;
const MAPPING_INTENT = /\b(?:map|maps|mapped|mapping|tag|tags|tagged|tagging|label|labels|labelled|labeled|classify|classifying|annotate|annotated|correlate)\b/i;
const NEGATED_MAPPING = /\b(?:dropped|removed|discarded|rejected|not\s+applicable|not\s+mapped|no\s+match|do\s+not\s+use|does\s+not\s+apply)\b/i;
const ID_ONLY_CELL = /^(?:T\d{4}(?:\.\d{3})?)(?:\s*[,/&+]\s*T\d{4}(?:\.\d{3})?)*$/i;
const CONFIDENCE_CELL = /^(?:very\s+)?(?:high|medium|moderate|low|critical|none|unknown|\d{1,3}\s*%)$/i;

let catalogue;

function load() {
  if (catalogue) return catalogue;
  try {
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    const techniques = (Array.isArray(data.techniques) ? data.techniques : []).filter(item => TECHNIQUE_PATTERN.test(item.tid));
    const ids = new Set(techniques.map(item => item.tid));
    catalogue = { version: data.version || '', tactics: data.tactics || [], techniques, ids, promptList: buildPromptList(data.tactics || [], techniques) };
  } catch {
    catalogue = { version: '', tactics: [], techniques: [], ids: new Set(), promptList: '' };
  }
  return catalogue;
}

// A compact ID + name catalogue keeps the mapping prompt bounded (~6k tokens)
// while giving the model every valid identifier it may return.
function buildPromptList(tactics, techniques) {
  const byTactic = new Map(tactics.map(tactic => [tactic.shortname, []]));
  const byId = new Map(techniques.map(technique => [technique.tid, technique]));
  for (const technique of techniques) {
    if (technique.deprecated) continue;
    let anchor = technique;
    while (anchor.sub && anchor.parent && byId.has(anchor.parent)) anchor = byId.get(anchor.parent);
    const primary = anchor.tactics?.[0];
    if (primary && byTactic.has(primary)) byTactic.get(primary).push(technique);
  }
  const lines = [];
  for (const tactic of tactics) {
    const items = (byTactic.get(tactic.shortname) || [])
      .filter(technique => !technique.deprecated)
      .sort((a, b) => a.tid.localeCompare(b.tid));
    if (!items.length) continue;
    lines.push(`## ${tactic.name}`);
    for (const technique of items) lines.push(`${technique.tid} ${technique.name}`);
  }
  return lines.join('\n');
}

export function mitreVersion() {
  return load().version;
}

export function extractTechniqueIds(text) {
  const { ids } = load();
  const found = [];
  for (const match of String(text || '').matchAll(TECHNIQUE_IN_TEXT)) {
    const id = match[0].toUpperCase();
    if (ids.has(id) && !found.includes(id)) found.push(id);
  }
  return found.slice(0, MAX_PER_FINDING);
}

function parseMapping(reply, ids) {
  const match = String(reply || '').match(/\{[\s\S]*\}/);
  if (!match) return [];
  let parsed;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed?.techniques) ? parsed.techniques : [];
  const techniques = [];
  for (const value of list) {
    const id = String(value).trim().toUpperCase();
    if (TECHNIQUE_PATTERN.test(id) && ids.has(id) && !techniques.includes(id)) techniques.push(id);
  }
  return techniques.slice(0, MAX_PER_FINDING);
}

/**
 * Ask the configured model to map one saved finding to ATT&CK techniques.
 * Technique IDs already present in the finding text win, so deterministic
 * answers never cost a model call. Provider failures propagate; callers treat
 * mapping as best-effort.
 */
export async function mapFinding(session, finding, llmConfig) {
  const { techniques, ids, promptList } = load();
  if (!techniques.length) return [];
  const fromText = extractTechniqueIds(finding.text);
  if (fromText.length) return fromText;
  const evidence = finding.evidenceId ? findEvidence(session, finding.evidenceId) : null;
  const instruction = [
    'Map one security finding from reverse engineering or analysis work to MITRE ATT&CK Enterprise techniques.',
    `Use at most ${MAX_PER_FINDING} technique IDs, most specific first (a sub-technique before its parent).`,
    'Use only IDs from the catalogue; never invent or guess an ID.',
    'Return JSON only: {"techniques":["T1234"],"rationale":"one sentence"}.',
    'Return {"techniques":[]} when no catalogue technique fits.',
  ].join(' ');
  const input = {
    finding: {
      text: finding.text,
      status: finding.status,
      severity: finding.severity ?? null,
      cwe: finding.cwe ?? null,
      location: finding.location ?? null,
    },
    evidence: evidence ? { tool: evidence.tool || '', excerpt: String(evidence.text || '').slice(0, 3000) } : null,
    catalogue: promptList,
  };
  let reply;
  try {
    reply = await inspectorCompletion(llmConfig, instruction, input, AbortSignal.timeout(MAP_TIMEOUT_MS), 'mitre');
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return [];
    throw err;
  }
  return parseMapping(reply, ids);
}

/** Map every finding that has no techniques yet. Bounded so one click stays affordable. */
export async function mapSessionFindings(session, llmConfig, limit = 25, signal = null) {
  const pending = (session.findings || []).filter(finding => !(finding.techniques?.length)).slice(0, limit);
  let mapped = 0;
  let error = null;
  for (const finding of pending) {
    if (signal?.aborted) break;
    try {
      const techniques = await mapFinding(session, finding, llmConfig);
      if (techniques.length) {
        finding.techniques = techniques;
        mapped += 1;
      }
    } catch (err) {
      error = err.message || 'Mapping failed.';
      break;
    }
  }
  return { mapped, pending: pending.length, error };
}

/** True when a chat instruction asks REVA to map or tag findings to MITRE ATT&CK/TTPs. */
export function isMitreMappingRequest(question) {
  const text = String(question || '');
  return MITRE_REQUEST.test(text) && MAPPING_INTENT.test(text);
}

function stripMarkdown(value) {
  return String(value || '')
    .replace(/\[evidence:[^\]]+\]/gi, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function cleanMappingLine(rawLine) {
  return stripMarkdown(rawLine)
    .replace(/^(?:>\s*)?(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/^#+\s*/, '')
    .trim();
}
function fitFindingText(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > FINDING_TEXT_LIMIT ? `${clean.slice(0, FINDING_TEXT_LIMIT - 1)}…` : clean;
}
function evidenceFromLine(session, rawLine) {
  for (const match of String(rawLine || '').matchAll(/\[evidence:([A-Za-z0-9_-]+)\]/g)) {
    if (session && findEvidence(session, match[1])) return match[1];
  }
  return '';
}
function tableMapping(rawLine, session) {
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  const rawCells = trimmed.slice(1, -1).split('|').map(cell => cell.trim());
  if (rawCells.every(cell => !cell || /^:?-{2,}:?$/.test(cell))) return null;
  const cells = rawCells.map(stripMarkdown);
  let idIndex = cells.findIndex(cell => ID_ONLY_CELL.test(cell));
  if (idIndex === -1) idIndex = cells.findIndex(cell => extractTechniqueIds(cell).length);
  if (idIndex === -1) return null;
  const techniques = extractTechniqueIds(cells[idIndex]);
  if (!techniques.length) return null;
  const nameIndex = cells.findIndex((cell, index) => index !== idIndex && cell && !ID_ONLY_CELL.test(cell) && !CONFIDENCE_CELL.test(cell));
  const name = nameIndex === -1 ? '' : cells[nameIndex];
  let detail = '';
  for (let index = 0; index < cells.length; index += 1) {
    if (index === idIndex || index === nameIndex) continue;
    const cell = cells[index];
    if (!cell || ID_ONLY_CELL.test(cell) || CONFIDENCE_CELL.test(cell)) continue;
    if (cell.length > detail.length) detail = cell;
  }
  if (name && detail && name.toLowerCase() === detail.toLowerCase()) detail = '';
  const evidenceId = evidenceFromLine(session, rawLine);
  if (name && detail) return { text: fitFindingText(`${name} — ${detail}`), techniques, evidenceId };
  if (name) return { text: fitFindingText(name), techniques, evidenceId };
  return { text: fitFindingText(stripMarkdown(trimmed.replace(/\|/g, ' · '))), techniques, evidenceId };
}
/**
 * Turn technique-tagged rows in a chat answer into finding entries. Markdown
 * tables (Technique | ID | Evidence | Confidence) and plain bullets both work;
 * negated mentions such as "T1027 dropped" and fenced code are ignored.
 */
export function extractAnswerMappings(answer, session = null) {
  const mappings = [];
  const seen = new Set();
  let fence = null;
  for (const rawLine of String(answer || '').split(/\r?\n/)) {
    const marker = rawLine.match(/^\s*(```+|~~~+)/);
    if (marker) {
      const char = marker[1][0];
      if (!fence) fence = char;
      else if (fence === char) fence = null;
      continue;
    }
    if (fence) continue;
    const plain = rawLine.replace(/[*_`~]/g, '');
    const techniques = extractTechniqueIds(plain);
    if (!techniques.length || NEGATED_MAPPING.test(plain)) continue;
    const entry = tableMapping(rawLine, session) || (() => {
      const text = fitFindingText(cleanMappingLine(rawLine));
      return text ? { text, techniques, evidenceId: evidenceFromLine(session, rawLine) } : null;
    })();
    if (!entry?.text || !entry.techniques.length) continue;
    const key = `${entry.techniques.slice().sort().join(',')}|${entry.text.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    mappings.push(entry);
    if (mappings.length >= MAX_CHAT_FINDINGS) break;
  }
  return mappings;
}
/**
 * Fulfil a natural-language MITRE mapping request after the answer is produced:
 * tag saved findings that have no techniques yet, then persist technique rows
 * from the answer itself as new findings so the MITRE workspace reflects the
 * chat result. Best-effort: provider errors never fail the chat answer.
 */
export async function mapChatRequest(session, question, result, llmConfig, options = {}) {
  const { signal = null, onStatus = () => {} } = options;
  if (!isMitreMappingRequest(question) || result?.mode === 'provider-diagnostic') return null;
  if (signal?.aborted) return null;
  const findings = session.findings ||= [];
  const unmapped = findings.filter(finding => !(finding.techniques?.length)).length;
  let mapped = 0;
  let error = null;
  if (unmapped && llmConfig?.baseUrl && llmConfig?.model) {
    try {
      const outcome = await mapSessionFindings(session, llmConfig, MAX_CHAT_FINDINGS, signal);
      mapped = outcome.mapped;
      error = outcome.error;
    } catch (err) {
      error = err.message || 'Mapping failed.';
    }
  }
  if (signal?.aborted) {
    return { mapped, added: 0, pending: findings.filter(finding => !(finding.techniques?.length)).length, error, changed: mapped > 0 };
  }
  const entries = extractAnswerMappings(String(result?.answer ?? result?.content ?? ''), session);
  const existingTechniques = new Set(findings.flatMap(finding => finding.techniques || []));
  const existingText = new Set(findings.map(finding => String(finding.text || '').trim().toLowerCase()));
  let added = 0;
  for (const entry of entries) {
    if (findings.length >= MAX_FINDINGS_PER_SESSION) break;
    if (entry.techniques.every(tid => existingTechniques.has(tid))) continue;
    const text = entry.text.trim();
    const key = text.toLowerCase();
    if (!text || existingText.has(key)) continue;
    findings.push({
      id: randomUUID(), text, evidenceId: entry.evidenceId || '', status: 'hypothesis',
      createdAt: new Date().toISOString(), techniques: entry.techniques,
    });
    existingText.add(key);
    for (const tid of entry.techniques) existingTechniques.add(tid);
    added += 1;
  }
  const total = mapped + added;
  if (total) {
    const parts = [];
    if (added) parts.push(`saved ${added} finding${added === 1 ? '' : 's'}`);
    if (mapped) parts.push(`tagged ${mapped} existing finding${mapped === 1 ? '' : 's'}`);
    onStatus({ type: 'status', text: `Mapped ${total} finding${total === 1 ? '' : 's'} to MITRE ATT&CK (${parts.join(', ')})` });
  } else if (error) {
    onStatus({ type: 'status', text: 'MITRE ATT&CK mapping failed' });
  }
  return { mapped, added, pending: findings.filter(finding => !(finding.techniques?.length)).length, error, changed: total > 0 };
}
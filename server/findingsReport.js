const SEVERITIES = new Set(['info', 'low', 'medium', 'high', 'critical', 'unknown']);
const LOCATION_MAX = 200;
const REPRODUCTION_MAX = 4000;
const CWE_PATTERN = /^CWE-[1-9]\d{0,5}$/i;
const TECHNIQUE_PATTERN = /^T\d{4}(\.\d{3})?$/;
const TECHNIQUES_MAX = 20;

function optionalText(body, name, maxLength) {
  const raw = body[name];
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') throw new Error(`${name} must be text.`);
  const value = raw.trim();
  if (!value) return undefined;
  if (value.length > maxLength) throw new Error(`${name} must be at most ${maxLength} characters.`);
  return value;
}

/** Validate the optional, structured fields accepted when saving a finding. */
export function normalizeFindingMetadata(body = {}) {
  const metadata = {};

  if (body.severity !== undefined && body.severity !== null && body.severity !== '') {
    if (typeof body.severity !== 'string' || !SEVERITIES.has(body.severity)) {
      throw new Error('severity must be info, low, medium, high, critical, or unknown.');
    }
    metadata.severity = body.severity;
  }

  if (body.confidence !== undefined && body.confidence !== null && body.confidence !== '') {
    if (typeof body.confidence !== 'number' || !Number.isFinite(body.confidence) || body.confidence < 0 || body.confidence > 100) {
      throw new Error('confidence must be a number from 0 to 100.');
    }
    metadata.confidence = body.confidence;
  }

  const location = optionalText(body, 'location', LOCATION_MAX);
  const reproduction = optionalText(body, 'reproduction', REPRODUCTION_MAX);
  const cwe = optionalText(body, 'cwe', 10);
  if (location !== undefined) metadata.location = location;
  if (reproduction !== undefined) metadata.reproduction = reproduction;
  if (cwe !== undefined) {
    if (!CWE_PATTERN.test(cwe)) throw new Error('cwe must be a valid CWE identifier such as CWE-79.');
    metadata.cwe = cwe.toUpperCase();
  }
  const techniques = normalizeTechniques(body.techniques);
  if (techniques !== undefined) metadata.techniques = techniques;
  return metadata;
}

function normalizeTechniques(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const entries = Array.isArray(raw) ? raw : String(raw).split(/[,;\s]+/);
  const seen = new Set();
  for (const entry of entries) {
    if (typeof entry !== 'string') throw new Error('techniques must be ATT&CK technique identifiers such as T1059 or T1059.001.');
    const value = entry.trim().toUpperCase();
    if (!value) continue;
    if (!TECHNIQUE_PATTERN.test(value)) throw new Error('techniques must be ATT&CK technique identifiers such as T1059 or T1059.001.');
    seen.add(value);
  }
  if (!seen.size) return undefined;
  if (seen.size > TECHNIQUES_MAX) throw new Error(`techniques must list at most ${TECHNIQUES_MAX} identifiers.`);
  return [...seen].sort();
}

function reportFinding(finding = {}) {
  const result = {
    id: typeof finding.id === 'string' ? finding.id : '',
    text: typeof finding.text === 'string' ? finding.text : '',
    status: finding.status === 'verified' ? 'verified' : 'hypothesis',
    createdAt: typeof finding.createdAt === 'string' ? finding.createdAt : null,
  };
  if (typeof finding.evidenceId === 'string' && finding.evidenceId.length <= 200 && finding.evidenceId) {
    result.evidenceId = finding.evidenceId;
  }
  try {
    Object.assign(result, normalizeFindingMetadata({
      severity: finding.severity,
      confidence: finding.confidence,
      location: finding.location,
      reproduction: finding.reproduction,
      cwe: finding.cwe,
      techniques: finding.techniques,
    }));
  } catch {
    // Keep exports bounded and valid even if old persisted data has malformed optional metadata.
  }
  return result;
}

function markdownCodeBlock(value) {
  const text = String(value ?? '');
  const longestRun = Math.max(0, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  return `${fence}text\n${text}\n${fence}`;
}

function buildMarkdown(sessionId, generatedAt, findings) {
  const lines = [
    '# Security findings',
    '',
    `- Session: ${sessionId}`,
    `- Generated: ${generatedAt}`,
    '',
  ];
  if (!findings.length) lines.push('No findings are saved for this session.', '');
  for (const finding of findings) {
    lines.push(`## Finding ${finding.id}`, '', `- Status: ${finding.status}`);
    if (finding.severity) lines.push(`- Severity: ${finding.severity}`);
    if (finding.confidence !== undefined) lines.push(`- Confidence: ${finding.confidence}`);
    if (finding.cwe) lines.push(`- CWE: ${finding.cwe}`);
    if (finding.techniques?.length) lines.push(`- ATT&CK: ${finding.techniques.join(', ')}`);
    if (finding.location) lines.push('', '### Location', '', markdownCodeBlock(finding.location));
    if (finding.evidenceId) lines.push('', `Evidence reference: ${finding.evidenceId}`);
    lines.push('', '### Finding', '', markdownCodeBlock(finding.text));
    if (finding.reproduction) lines.push('', '### Reproduction', '', markdownCodeBlock(finding.reproduction));
    lines.push('');
  }
  return lines.join('\n');
}

function buildSarif(sessionId, generatedAt, findings) {
  const rules = new Map();
  const results = findings.map((finding, index) => {
    const ruleId = finding.cwe || finding.id || `finding-${index + 1}`;
    if (!rules.has(ruleId)) {
      rules.set(ruleId, {
        id: ruleId,
        shortDescription: { text: finding.text.slice(0, 300) || 'Security finding' },
      });
    }
    const level = finding.severity === 'critical' || finding.severity === 'high'
      ? 'error'
      : finding.severity === 'medium'
        ? 'warning'
        : finding.severity === 'low' || finding.severity === 'info'
          ? 'note'
          : 'none';
    const properties = { findingId: finding.id, status: finding.status };
    for (const key of ['evidenceId', 'severity', 'confidence', 'location', 'reproduction', 'cwe', 'techniques']) {
      if (finding[key] !== undefined) properties[key] = finding[key];
    }
    return { ruleId, level, message: { text: finding.text }, properties };
  });

  return {
    version: '2.1.0',
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    runs: [{
      tool: { driver: { name: 'REVA', rules: [...rules.values()] } },
      results,
      properties: { sessionId, generatedAt },
    }],
  };
}

/** Build one of the supported reports from finding metadata only (never evidence content). */
export function buildFindingsReport(session, format = 'json') {
  const findings = (Array.isArray(session.findings) ? session.findings : []).slice(0, 100).map(reportFinding);
  const sessionId = typeof session.id === 'string' ? session.id : '';
  const generatedAt = new Date().toISOString();

  if (format === 'json') {
    return {
      extension: 'json',
      contentType: 'application/json; charset=utf-8',
      body: { schemaVersion: '1.0', sessionId, generatedAt, findings },
    };
  }
  if (format === 'markdown') {
    return {
      extension: 'md',
      contentType: 'text/markdown; charset=utf-8',
      body: buildMarkdown(sessionId, generatedAt, findings),
    };
  }
  if (format === 'sarif') {
    return {
      extension: 'sarif',
      contentType: 'application/sarif+json; charset=utf-8',
      body: buildSarif(sessionId, generatedAt, findings),
    };
  }
  throw new Error('Unsupported findings export format. Choose json, markdown, or sarif.');
}

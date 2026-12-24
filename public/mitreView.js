import { element, button } from './workspaceViews.js';

// The ATT&CK workspace view is a thin reader over the vendored catalogue:
// the model does the mapping when findings are saved, this only shows it.
// It opens scoped to the techniques actually used in this file (tagged on
// findings) and can be widened to the full Enterprise matrix on demand.
const TECHNIQUE = /^T\d{4}(?:\.\d{3})?$/;
let cache = null;
let loading = null;

async function loadCatalogue() {
  if (cache) return cache;
  loading ||= fetch('/data/mitre-attack.json').then(response => {
    if (!response.ok) throw new Error('Could not load MITRE ATT&CK data.');
    return response.json();
  });
  try {
    cache = await loading;
  } catch (err) {
    loading = null;
    throw err;
  }
  return cache;
}

function taggedBy(findings) {
  const tagged = new Map();
  for (const finding of findings) {
    for (const tid of finding.techniques || []) {
      if (!TECHNIQUE.test(tid)) continue;
      if (!tagged.has(tid)) tagged.set(tid, []);
      tagged.get(tid).push(finding);
    }
  }
  return tagged;
}

export function mitreView(root, ctx) {
  const status = element('p', 'Loading ATT&CK techniques…');
  status.setAttribute('role', 'status');
  root.replaceChildren(status);
  loadCatalogue()
    .then(data => { if (!ctx.signal.aborted) draw(root, ctx, data); })
    .catch(err => { if (!ctx.signal.aborted) root.replaceChildren(element('p', err.message)); });
}

function draw(root, ctx, data) {
  const findings = ctx.findings?.() || [];
  const tagged = taggedBy(findings);
  const mapped = findings.filter(finding => finding.techniques?.length).length;
  const missing = findings.length - mapped;
  const tactics = new Set();
  for (const tid of tagged.keys()) {
    const technique = data.techniques.find(item => item.tid === tid);
    if (technique?.tactics?.length) tactics.add(technique.tactics[0]);
  }

  const top = element('div', '', 'ws-row mitre-top');
  top.append(element('h3', `MITRE ATT&CK v${data.version}`));
  top.append(element('span', `${mapped}/${findings.length} findings mapped · ${tactics.size} tactics covered`, 'mitre-summary'));
  const mapButton = button(missing ? `Map ${missing} with AI` : 'All mapped', null, 'ws-primary');
  mapButton.disabled = !missing;
  top.append(mapButton);

  const tools = element('div', '', 'ws-row mitre-tools');
  const modes = element('div', '', 'ws-row ws-filters');
  const usedMode = button('Used in file', () => setMode('used'));
  const allMode = button('All techniques', () => setMode('all'));
  modes.append(usedMode, allMode);
  const arrows = element('div', '', 'ws-row');
  const prev = button('‹', () => scrollBy(-1));
  const next = button('›', () => scrollBy(1));
  prev.title = 'Previous tactic columns';
  next.title = 'Next tactic columns';
  prev.setAttribute('aria-label', 'Scroll matrix left');
  next.setAttribute('aria-label', 'Scroll matrix right');
  arrows.append(prev, next);
  tools.append(modes, arrows);

  const status = element('p', '', 'mitre-status');
  status.setAttribute('role', 'status');

  const search = element('input');
  search.type = 'search';
  search.placeholder = 'Filter techniques by ID or name';
  search.setAttribute('aria-label', search.placeholder);
  search.maxLength = 128;

  const body = element('div', '', 'mitre-body');
  root.replaceChildren(top, tools, status, search, body);

  let term = '';
  let mode = 'used';
  let viewport = null;
  const show = technique => detail(body, technique, data, tagged, () => renderGrid(true));
  const syncModes = () => {
    usedMode.setAttribute('aria-pressed', String(mode === 'used'));
    allMode.setAttribute('aria-pressed', String(mode === 'all'));
  };
  const syncArrows = () => {
    const max = viewport ? viewport.scrollWidth - viewport.clientWidth : 0;
    const overflow = max > 1;
    prev.disabled = !overflow || viewport.scrollLeft <= 1;
    next.disabled = !overflow || viewport.scrollLeft >= max - 1;
  };
  const renderGrid = (focus = false) => {
    body.replaceChildren();
    viewport = matrix(body, data, tagged, term, show, mode);
    findingsPanel(body, findings, data);
    if (viewport) viewport.onscroll = syncArrows;
    syncModes();
    syncArrows();
    if (focus) search.focus();
  };
  const setMode = value => {
    if (mode === value) return;
    mode = value;
    renderGrid();
  };
  const scrollBy = direction => {
    if (!viewport) return;
    viewport.scrollBy({ left: direction * Math.round(viewport.clientWidth * 0.85), behavior: 'smooth' });
  };
  renderGrid();
  syncModes();
  search.oninput = () => { term = search.value.trim().toLowerCase(); renderGrid(); };

  mapButton.onclick = async () => {
    mapButton.disabled = true;
    status.textContent = 'Asking the model to map unmapped findings…';
    try {
      const result = await ctx.api(`/api/sessions/${encodeURIComponent(ctx.sessionId)}/findings/map`, {
        method: 'POST', signal: ctx.signal, body: JSON.stringify({ llmConfig: ctx.currentModelConfig?.() }),
      });
      ctx.applyFindings?.(result.findings);
      if (result.error) status.textContent = `Mapped ${result.mapped}; stopped: ${result.error}`;
      else if (result.mapped) {
        status.textContent = `Mapped ${result.mapped} finding${result.mapped === 1 ? '' : 's'}.`;
        ctx.notify?.(`ATT&CK: mapped ${result.mapped} finding${result.mapped === 1 ? '' : 's'}.`);
      } else status.textContent = 'The model found no matching technique for the remaining findings.';
      draw(root, ctx, data);
    } catch (err) {
      status.textContent = err.message;
      mapButton.disabled = false;
    }
  };
}

function matrix(container, data, tagged, term, show, mode) {
  const byId = new Map(data.techniques.map(technique => [technique.tid, technique]));
  const byTactic = new Map(data.tactics.map(tactic => [tactic.shortname, []]));
  for (const technique of data.techniques) {
    let anchor = technique;
    while (anchor.sub && anchor.parent && byId.has(anchor.parent)) anchor = byId.get(anchor.parent);
    const primary = anchor.tactics?.[0] || technique.tactics?.[0];
    if (primary && byTactic.has(primary)) byTactic.get(primary).push(technique);
  }
  const matches = technique => !term || technique.tid.toLowerCase().includes(term) || technique.name.toLowerCase().includes(term);
  const viewport = element('div', '', 'mitre-viewport');
  const grid = element('div', '', 'mitre-matrix');
  const byTid = (a, b) => a.tid.localeCompare(b.tid);
  let usedColumns = 0;
  for (const tactic of data.tactics) {
    const items = byTactic.get(tactic.shortname) || [];
    const childrenOf = new Map();
    for (const technique of items) {
      if (!technique.sub || !technique.parent) continue;
      if (!childrenOf.has(technique.parent)) childrenOf.set(technique.parent, []);
      childrenOf.get(technique.parent).push(technique);
    }
    const used = item => Boolean(tagged.get(item.tid)) || (childrenOf.get(item.tid) || []).some(used);
    const visible = technique => matches(technique) || (childrenOf.get(technique.tid) || []).some(matches);
    const cells = element('div', '', 'mitre-col-body');
    for (const technique of items.filter(item => !item.sub).sort(byTid)) {
      const include = mode === 'used' ? used(technique) && visible(technique) : visible(technique);
      if (!include) continue;
      const context = mode === 'used' && !tagged.get(technique.tid);
      cells.append(row(technique, tagged, show, context));
      for (const child of (childrenOf.get(technique.tid) || []).sort(byTid)) {
        if (mode === 'used' && !tagged.get(child.tid)) continue;
        if (matches(child)) cells.append(row(child, tagged, show));
      }
    }
    if (!cells.childNodes.length) continue;
    const column = element('div', '', 'mitre-col');
    const head = element('div', tactic.name, 'mitre-col-head');
    head.title = plain(tactic.description);
    column.append(head, cells);
    grid.append(column);
    usedColumns += 1;
  }
  if (!grid.childNodes.length) {
    container.append(element('p', mode === 'used'
      ? 'No ATT&CK technique is mapped for this file yet. Save a finding (the model maps it automatically), press “Map with AI”, or switch to “All techniques”.'
      : 'No technique matches this filter.', 'mitre-empty'));
    return null;
  }
  viewport.append(grid);
  container.append(viewport);
  if (mode === 'used') {
    const note = element('p', `${usedColumns} tactic ${usedColumns === 1 ? 'column' : 'columns'} with techniques used in this file.`, 'mitre-note');
    container.append(note);
  }
  return viewport;
}

function row(technique, tagged, show, context = false) {
  const hit = tagged.get(technique.tid) || [];
  const item = element('button', '', `mitre-technique${technique.sub ? ' mitre-sub' : ''}${technique.deprecated ? ' mitre-deprecated' : ''}${hit.length ? ' mitre-tagged' : ''}${context ? ' mitre-context' : ''}`);
  item.type = 'button';
  item.append(element('span', technique.tid, 'mitre-tid'), element('span', technique.name, 'mitre-tname'));
  if (hit.length) item.append(element('span', String(hit.length), 'mitre-count'));
  item.onclick = () => show(technique);
  return item;
}

function plain(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function detail(container, technique, data, tagged, back) {
  container.replaceChildren();
  const head = element('div', '', 'ws-row');
  head.append(button('← Matrix', () => back()));
  container.append(head);
  const card = element('div', '', 'mitre-detail-card');
  const title = element('div', '', 'mitre-detail-head');
  title.append(element('span', technique.tid, 'mitre-tid'), element('h4', technique.name));
  card.append(title);
  const facts = element('dl', '', 'mitre-facts');
  const tacticNames = technique.tactics.map(shortname => data.tactics.find(tactic => tactic.shortname === shortname)?.name || shortname);
  for (const [label, value] of [
    ['Tactic', tacticNames.join(', ') || '—'],
    ['Platforms', (technique.platforms || []).join(', ') || '—'],
    ['Sub-technique', technique.sub ? `of ${technique.parent || '—'}` : 'No'],
    ['Deprecated', technique.deprecated ? 'Yes' : 'No'],
  ]) {
    facts.append(element('dt', label), element('dd', value));
  }
  card.append(facts);
  card.append(element('p', plain(technique.description), 'mitre-description'));
  const link = element('a', 'Open on attack.mitre.org ↗');
  link.href = `https://attack.mitre.org/techniques/${technique.tid}`;
  link.target = '_blank';
  link.rel = 'noopener';
  card.append(link);
  const hits = tagged.get(technique.tid) || [];
  card.append(element('h5', hits.length ? `Tagged by ${hits.length} finding${hits.length === 1 ? '' : 's'}` : 'Not tagged by any finding'));
  if (hits.length) {
    const items = element('ul', '', 'mitre-detail-findings');
    for (const finding of hits) {
      const entry = element('li');
      entry.append(element('span', finding.status === 'verified' ? 'Verified' : 'Hypothesis', finding.status === 'verified' ? 'mitre-finding-verified' : 'mitre-finding-hypothesis'));
      entry.append(element('span', finding.text));
      items.append(entry);
    }
    card.append(items);
  }
  container.append(card);
}

function findingsPanel(container, findings, data) {
  const box = element('details', '', 'mitre-findings');
  box.append(element('summary', `Findings (${findings.length})`));
  if (!findings.length) {
    box.append(element('p', 'No saved findings yet. Save a finding from evidence and the model maps it to ATT&CK automatically.', 'mitre-empty'));
    container.append(box);
    return box;
  }
  for (const finding of findings.slice(0, 50)) {
    const item = element('div', '', 'mitre-finding');
    item.append(element('span', finding.text.slice(0, 180), 'mitre-finding-text'));
    const tags = element('span', '', 'mitre-finding-tags');
    if (finding.techniques?.length) {
      for (const tid of finding.techniques) {
        const chip = element('span', tid, 'technique-chip-static');
        chip.title = data?.techniques.find(technique => technique.tid === tid)?.name || '';
        tags.append(chip);
      }
    } else tags.append(element('span', 'unmapped', 'mitre-unmapped'));
    item.append(tags);
    box.append(item);
  }
  if (findings.length > 50) box.append(element('p', `And ${findings.length - 50} more; export the findings for the full list.`, 'mitre-empty'));
  container.append(box);
  return box;
}
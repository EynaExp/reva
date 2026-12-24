import { featureCandidates, identity, relationships } from './workspaceData.js';
import { blocksFor } from './workspaceTools.js';

export function element(tag, text = '', className = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = className;
  return el;
}
export function button(text, action, className) {
  const el = element('button', text, className);
  el.type = 'button';
  el.onclick = action;
  return el;
}
function queryForm(label, placeholder, submit) {
  const form = element('form', '', 'ws-row');
  const input = element('input');
  input.type = 'search';
  input.maxLength = 256;
  input.required = true;
  input.placeholder = placeholder;
  input.setAttribute('aria-label', label);
  const go = element('button', label, 'ws-primary');
  go.type = 'submit';
  form.append(input, go);
  form.onsubmit = e => { e.preventDefault(); if (input.value.trim()) submit(input.value.trim()); };
  return { form, input };
}

function result(label, detail, action) {
  const item = button(label, action, 'ws-result');
  if (detail) item.append(element('small', detail));
  return item;
}

export function coverageView(root, { index, inspect }) {
  const { rows } = index();
  const filters = [
    ['Known', () => true], ['Viewed', row => row.reviewed], ['By REVA', row => row.agent],
    ['Renamed', row => row.alias], ['Bookmarked', row => row.bookmarked], ['Unseen', row => !row.reviewed && !row.agent],
  ];
  const count = rows.filter(row => row.reviewed || row.agent).length;
  const bar = element('progress');
  bar.max = rows.length || 1;
  bar.value = count;
  bar.setAttribute('aria-label', 'Known functions opened by you or inspected by REVA');
  const group = element('div', '', 'ws-row ws-filters');
  const list = element('div');
  const search = element('input');
  search.type = 'search';
  search.placeholder = 'Filter by name or address';
  search.setAttribute('aria-label', search.placeholder);
  const draw = (selected, limit = 60) => {
    const term = search.value.trim().toLowerCase();
    const matches = rows.filter(row => selected(row) && [row.name, row.address, row.alias].some(v => v?.toLowerCase().includes(term)));
    list.replaceChildren();
    if (!matches.length) list.append(element('p', rows.length ? 'No matching functions.' : 'Open Functions in Inspect to load a listing.'));
    for (const row of matches.slice(0, limit)) {
      list.append(result(row.alias || row.name, [row.alias && row.name, row.address, row.reviewed && 'Viewed', row.agent && 'REVA', row.bookmarked && 'Bookmarked'].filter(Boolean).join(' · '), () => inspect(row.address || row.name)));
    }
    if (matches.length > limit) list.append(button('Show more', () => draw(selected, limit + 60)));
  };
  for (const [label, filter] of filters) {
    const choice = button(`${label} ${rows.filter(filter).length}`, () => {
      for (const other of group.children) other.setAttribute('aria-pressed', String(other === choice));
      search.oninput = () => draw(filter);
      draw(filter);
    });
    group.append(choice);
  }
  const title = rows.length ? `${Math.round(100 * count / rows.length)}% · ${count} of ${rows.length} known functions` : 'No functions indexed yet';
  root.replaceChildren(element('h3', title), bar, element('p', `Partial index · ${rows.length} known. Counts functions you opened or REVA returned in saved evidence. Total program size is unknown.`), group, search, list);
  group.firstChild.click();
}

export function findView(root, ctx) {
  const { index, sources, assist, inspect, visit, draft, signal } = ctx;
  const status = element('p');
  status.setAttribute('role', 'status');
  const list = element('div');
  const { form, input } = queryForm('Find', 'Describe a feature, e.g. export a PDF', run);
  const ask = button('Ask REVA to investigate', () => {
    const query = input.value.trim();
    if (query) draft(`Find the implementation of “${query}” in ${ctx.file}. Explain relevant functions, how they interact, and cite their names or addresses. Distinguish evidence from guesses.`);
    else input.focus();
  });
  let pending;
  async function run(query) {
    pending?.abort();
    const controller = pending = new AbortController();
    const candidates = featureCandidates(query, index().rows, sources());
    const local = candidates.filter(item => item.score).slice(0, 24);
    function show(items) {
      list.replaceChildren();
      for (const { label, detail, target } of items) {
        list.append(result(label, detail, () => target.source ? visit({ ...target.source, line: target.line }) : inspect(target.symbol)));
      }
    }
    show(local);
    if (!candidates.length) { status.textContent = 'No saved evidence for this file. Load Functions or Strings, or ask REVA to investigate.'; return; }
    status.textContent = 'Checking saved evidence with your model…';
    const evidence = [];
    for (const { label, detail } of candidates) {
      const line = `${evidence.length}. ${label} ${detail}`.replace(/\s+/g, ' ').slice(0, 500);
      if (evidence.join('\n').length + line.length > 23990) break;
      evidence.push(line);
    }
    try {
      const { items } = await assist('feature', evidence.join('\n'), query, AbortSignal.any([signal, controller.signal]));
      if (signal.aborted || controller.signal.aborted) return;
      const ranked = items.filter(({ index }, i) => evidence[index] && items.findIndex(other => other.index === index) === i)
        .map(({ index, reason }) => ({ ...candidates[index], detail: reason }));
      if (ranked.length) show([...ranked, ...local.filter(item => !ranked.some(row => row.target === item.target))]);
      status.textContent = `Partial search · ${evidence.length} candidates. ` + (ranked.length ? `${ranked.length} AI suggestions from saved evidence · keyword matches follow` : local.length ? 'Keyword matches only' : 'No supporting evidence found.');
    } catch (err) {
      if (!controller.signal.aborted && !signal.aborted) status.textContent = `${err.message} ${local.length ? 'Showing keyword matches.' : 'No keyword matches.'}`;
    }
  }
  root.replaceChildren(element('h3', 'Find a feature'), form, status, list, ask);
  status.textContent = 'Partial search of saved names, code and strings from this file. Your model ranks matching evidence.';
}

function flowView(scene, source, ctx) {
  const blocks = blocksFor(source.text);
  const nodes = new Map();
  for (const block of blocks) {
    const card = element('details', '', 'flow-block');
    card.open = true;
    const summary = element('summary', `0x${block.address} · ${block.rows.length} instructions`);
    card.append(summary);
    nodes.set(block.address, card);
    for (const row of block.rows) {
      const line = button(row.code, () => {
        ctx.visit({ ...source, line: row.line });
        ctx.pair(row.line);
      });
      line.title = `Inspect 0x${row.address} alongside pseudocode`;
      card.append(line);
    }
    const edges = element('div', '', 'ws-row');
    for (const edge of block.edges) {
      const target = button(`${edge.label} → ${edge.address ? `0x${edge.address}` : 'unresolved'}`, () => {
        const next = nodes.get(edge.address);
        next.open = true;
        next.firstChild.focus(); next.scrollIntoView({ block: 'center' });
      });
      target.disabled = !edge.address;
      target.dataset.edge = edge.label;
      edges.append(target);
    }
    if (edges.children.length) card.append(edges);
    scene.append(card);
  }
  return blocks.length;
}

export function graphView(root, ctx) {
  const { index, inspect, read, signal, draft, current } = ctx;
  const { form, input } = queryForm('Show', 'Function name or address', load);
  const status = element('p');
  status.setAttribute('role', 'status');
  const toolbar = element('div', '', 'ws-row graph-tools');
  const viewport = element('div', '', 'graph-viewport');
  viewport.tabIndex = 0;
  viewport.setAttribute('aria-label', 'Call graph. Drag the background or use arrow keys to pan.');
  const scene = element('div', '', 'graph-scene');
  viewport.append(scene);
  const stack = [];
  const collapsed = new Set();
  let scale = 1, focus, edges, loading = false, assembly, flow = false;
  const expanded = new Map();
  const back = button('Back', () => load(stack.pop(), true));
  const zoom = delta => {
    scale = delta ? Math.max(.5, Math.min(2, scale + delta)) : 1;
    percent.textContent = `${Math.round(scale * 100)}%`;
    scene.style.zoom = scale;
  };
  const percent = button('100%', () => zoom(0));
  percent.title = 'Reset zoom';
  const explain = button('Ask about graph', () => {
    const group = [...scene.querySelectorAll('.graph-node')].map(node => node.title);
    draft(`Explain how these functions in ${ctx.file} work together around ${focus}. Use the visible call relationships and identify any uncertainty.\n${group.join('\n').slice(0, 4000)}`);
  });
  const minus = button('−', () => zoom(-.15)), plus = button('+', () => zoom(.15));
  minus.setAttribute('aria-label', 'Zoom out'); plus.setAttribute('aria-label', 'Zoom in');
  const switchView = button('Control flow', () => { flow = !flow; draw(); });
  switchView.disabled = true;
  toolbar.append(back, minus, percent, plus, switchView, explain);
  viewport.onpointerdown = event => {
    if (event.target.closest('button') || event.pointerType === 'touch' || event.button !== 0) return;
    viewport.setPointerCapture(event.pointerId);
    const x = viewport.scrollLeft + event.clientX, y = viewport.scrollTop + event.clientY;
    viewport.onpointermove = e => { viewport.scrollLeft = x - e.clientX; viewport.scrollTop = y - e.clientY; };
    viewport.onlostpointercapture = () => { viewport.onpointermove = null; };
  };
  function draw() {
    const data = index();
    scene.replaceChildren();
    switchView.disabled = false;
    switchView.textContent = flow ? 'Functions' : 'Control flow';
    switchView.setAttribute('aria-pressed', String(flow));
    explain.hidden = flow;
    if (flow) {
      const count = flowView(scene, assembly, ctx);
      status.textContent = `${count} inferred blocks · Direct branches only. Choose an instruction to compare code.`;
      viewport.scrollTop = 0;
      return;
    }
    status.textContent = edges.callers.length || edges.callees.length ? 'Names open code. Expand with + or follow an arrow. Dots mark viewed code.' : 'REA reported no direct callers or callees.';
    function node(name, role, parent = focus, trail = [focus]) {
      const row = data.lookup(name);
      const box = element('div', '', `graph-node ${role}`);
      box.title = role === 'center' ? focus : role === 'callers' ? `${name} → ${parent}` : `${parent} → ${name}`;
      const go = button(row?.alias || name, () => inspect(name));
      go.title = `Inspect ${name}`;
      if (row?.reviewed || row?.agent) { box.classList.add('visited'); go.title += ' · Viewed'; }
      box.append(go);
      if (role !== 'center') {
        const id = JSON.stringify([role, ...trail, name]);
        const children = expanded.get(id);
        if (!trail.includes(name) && trail.length < 10) {
          const toggle = button(children ? '−' : '+', async () => {
            if (children) expanded.delete(id);
            else {
              toggle.disabled = true;
              try {
                const result = row?.assembly || await read('assembly', row?.address || name);
                if (signal.aborted || !toggle.isConnected) return;
                const next = relationships(result.text)[role];
                if (!next.length) { status.textContent = `No ${role} reported for ${name}.`; return; }
                expanded.set(id, next);
              } catch (error) { if (!signal.aborted) status.textContent = error.message; return; }
              finally { toggle.disabled = false; }
            }
            draw();
            [...scene.querySelectorAll('[data-branch]')].find(b => b.dataset.branch === id)?.focus();
          });
          toggle.dataset.branch = id;
          toggle.setAttribute('aria-label', `${children ? 'Collapse' : 'Expand'} ${name}`);
          toggle.setAttribute('aria-expanded', String(Boolean(children)));
          box.append(toggle);
        }
        const expand = button('↗︎', () => load(name));
        expand.title = `Center graph on ${name}`;
        expand.setAttribute('aria-label', expand.title);
        box.append(expand);
        if (children) {
          const tree = element('div', '', `graph-tree ${role}`);
          const rail = element('div', '', 'graph-rail');
          for (const child of children) rail.append(node(child, role, name, [...trail, name]));
          tree.append(box, rail);
          return tree;
        }
      }
      return box;
    }
    function branch(key, label) {
      const names = edges[key];
      if (!names.length) return;
      const group = element('div', '', `graph-branch ${key}`);
      const toggle = button(`${label} (${names.length})`, () => {
        if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
        draw();
        scene.querySelector(`.${key} > button`).focus();
      });
      toggle.setAttribute('aria-expanded', String(!collapsed.has(key)));
      group.append(toggle);
      if (!collapsed.has(key)) {
        const rail = element('div', '', 'graph-rail');
        for (const name of names) rail.append(node(name, key));
        group.append(rail);
      }
      scene.append(group);
    }
    branch('callers', 'Callers');
    scene.append(node(focus, 'center'));
    branch('callees', 'Callees');
    for (const rail of scene.querySelectorAll('.graph-rail')) {
      rail.style.setProperty('--first', `${rail.firstChild.offsetWidth / 2}px`);
      rail.style.setProperty('--last', `${rail.lastChild.offsetWidth / 2}px`);
    }
    viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2;
    viewport.scrollTop = 0;
  }
  async function load(value, returning = false) {
    if (!value || loading) return;
    const row = index().lookup(value);
    const symbol = row?.address || row?.name || value;
    input.value = value;
    loading = back.disabled = explain.disabled = true;
    form.lastChild.disabled = true;
    status.textContent = 'Reading call relationships…';
    try {
      const source = row?.assembly?.text.match(/^CALL(?:ERS|EES):/im) ? row.assembly : await read('assembly', symbol);
      if (signal.aborted) return;
      if (focus && focus !== value && !returning) stack.push(focus);
      focus = identity(source)?.name || value;
      assembly = source;
      expanded.clear();
      input.value = focus;
      edges = relationships(source.text);
      collapsed.clear();
      draw();
    } catch (err) {
      if (!signal.aborted) status.textContent = err.message;
    } finally {
      loading = form.lastChild.disabled = false;
      back.disabled = !stack.length; explain.disabled = !focus;
    }
  }
  root.replaceChildren(form, toolbar, status, viewport);
  const rows = index().rows;
  const initial = current?.symbol || rows.find(row => row.name === 'main')?.name || rows[0]?.name;
  if (initial) load(initial);
  else { back.disabled = explain.disabled = true; status.textContent = 'Enter a function name or address to begin.'; }
}

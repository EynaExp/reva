const MAX_POINTS = 512;
const SVG_NS = 'http://www.w3.org/2000/svg';
const finite = value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e15;
const label = (value, fallback, max = 100) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback;

/** Accept data only: no HTML, scripts, URLs, expressions, or chart-library options. */
export function normalizeChart(value) {
  if (!value || !['line', 'bar'].includes(value.type) || !Array.isArray(value.series) || !value.series.length || value.series.length > 4) return null;
  let count = 0;
  const series = [];
  for (const item of value.series) {
    if (!item || !Array.isArray(item.points) || !item.points.length || item.points.length > (value.type === 'bar' ? 64 : 256)) return null;
    const points = [];
    for (const point of item.points) {
      if (!Array.isArray(point) || point.length !== 2 || !finite(point[1])) return null;
      const x = point[0];
      if (value.type === 'line' ? !finite(x) : !(finite(x) || typeof x === 'string' && x.length > 0 && x.length <= 80)) return null;
      if (value.type === 'line' && points.length && x <= points.at(-1)[0]) return null;
      if (++count > MAX_POINTS) return null;
      points.push([x, point[1]]);
    }
    series.push({ name: label(item.name, `Series ${series.length + 1}`, 48), points });
  }
  if (value.type === 'bar') {
    const categories = series[0].points.map(point => point[0]);
    if (new Set(categories.map(String)).size !== categories.length || series.some(item => item.points.length !== categories.length || item.points.some((point, i) => point[0] !== categories[i]))) return null;
  }
  const ys = series.flatMap(item => item.points.map(point => point[1]));
  let yMin = Math.min(0, ...ys), yMax = Math.max(0, ...ys);
  if (yMin === yMax) yMax = yMin + 1;
  if (value.yMin !== undefined) { if (!finite(value.yMin)) return null; yMin = value.yMin; }
  if (value.yMax !== undefined) { if (!finite(value.yMax)) return null; yMax = value.yMax; }
  if (yMin >= yMax || ys.some(y => y < yMin || y > yMax) || value.type === 'bar' && (yMin > 0 || yMax < 0)) return null;
  const xFormat = value.xFormat === 'hex' ? 'hex' : 'number';
  if (xFormat === 'hex' && series.some(item => item.points.some(point => !Number.isSafeInteger(point[0]) || point[0] < 0))) return null;
  return { type: value.type, title: label(value.title, 'Chart'), xLabel: label(value.xLabel, value.type === 'bar' ? 'Category' : 'X', 64), yLabel: label(value.yLabel, 'Value', 64), xFormat, yMin, yMax, series };
}

function number(value) {
  return new Intl.NumberFormat('en', { notation: Math.abs(value) >= 10000 ? 'compact' : 'standard', maximumSignificantDigits: 4 }).format(value);
}

/** Build a trusted SVG from validated numbers and text nodes after Markdown sanitization. */
export function createChartFigure(chart, doc = document) {
  const element = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const svgElement = (tag, attrs = {}, text) => {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const figure = element('figure', 'chat-chart');
  figure.append(element('figcaption', 'chat-chart-title', chart.title));
  const scroll = element('div', 'chat-chart-scroll');
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', `${chart.title}. Scroll horizontally to view the full chart.`);
  const svg = svgElement('svg', { viewBox: '0 0 680 320', role: 'img', 'aria-label': `${chart.title}. ${chart.xLabel}; ${chart.yLabel}. Exact values are available in View data.` });
  svg.append(svgElement('title', {}, chart.title));
  const left = 68, right = 656, top = 20, bottom = 252;
  const yAt = value => bottom - (value - chart.yMin) / (chart.yMax - chart.yMin) * (bottom - top);
  const xs = chart.series.flatMap(item => item.points.map(point => point[0]));
  const xMin = chart.type === 'line' ? Math.min(...xs) : 0;
  const xMax = chart.type === 'line' ? Math.max(...xs) : 0;
  const xAt = value => xMin === xMax ? (left + right) / 2 : left + (value - xMin) / (xMax - xMin) * (right - left);
  const xText = value => chart.xFormat === 'hex' ? `0x${Math.round(value).toString(16)}` : number(value);
  for (let i = 0; i <= 4; i++) {
    const y = top + (bottom - top) * i / 4;
    svg.append(svgElement('line', { x1: left, x2: right, y1: y, y2: y, class: 'chat-chart-grid' }));
    svg.append(svgElement('text', { x: left - 10, y: y + 4, 'text-anchor': 'end', class: 'chat-chart-tick' }, number(chart.yMax - (chart.yMax - chart.yMin) * i / 4)));
  }
  svg.append(svgElement('line', { x1: left, x2: right, y1: yAt(0 < chart.yMin ? chart.yMin : 0 > chart.yMax ? chart.yMax : 0), y2: yAt(0 < chart.yMin ? chart.yMin : 0 > chart.yMax ? chart.yMax : 0), class: 'chat-chart-axis' }));
  if (chart.type === 'line') {
    for (let i = 0; i <= (xMin === xMax ? 0 : 4); i++) {
      const x = xMin + (xMax - xMin) * i / 4;
      svg.append(svgElement('text', { x: xAt(x), y: bottom + 22, 'text-anchor': 'middle', class: 'chat-chart-tick' }, xText(x)));
    }
  } else {
    const points = chart.series[0].points;
    const step = Math.max(1, Math.ceil(points.length / 8));
    points.forEach(([x], i) => {
      if (i % step !== 0) return;
      const text = String(x);
      const tick = svgElement('text', { x: left + (i + .5) / points.length * (right - left), y: bottom + 22, 'text-anchor': 'middle', class: 'chat-chart-tick' }, text.length > 12 ? `${text.slice(0, 11)}…` : text);
      tick.append(svgElement('title', {}, text));
      svg.append(tick);
    });
  }
  svg.append(svgElement('text', { x: (left + right) / 2, y: 308, 'text-anchor': 'middle', class: 'chat-chart-label' }, chart.xLabel));
  svg.append(svgElement('text', { transform: `translate(18 ${(top + bottom) / 2}) rotate(-90)`, 'text-anchor': 'middle', class: 'chat-chart-label' }, chart.yLabel));
  chart.series.forEach((series, index) => {
    const group = svgElement('g', { class: `chat-chart-series chart-series-${index}` });
    if (chart.type === 'line') group.append(svgElement('polyline', { points: series.points.map(([x, y]) => `${xAt(x)},${yAt(y)}`).join(' '), fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' }));
    series.points.forEach(([x, y], i) => {
      let mark;
      if (chart.type === 'line') mark = svgElement('circle', { cx: xAt(x), cy: yAt(y), r: series.points.length > 80 ? 2 : 3, fill: 'currentColor' });
      else {
        const slot = (right - left) / series.points.length;
        const width = slot * .75 / chart.series.length;
        mark = svgElement('rect', { x: left + i * slot + slot * .125 + index * width, y: Math.min(yAt(0), yAt(y)), width: Math.max(.1, width - 1), height: Math.abs(yAt(0) - yAt(y)), fill: 'currentColor' });
      }
      mark.append(svgElement('title', {}, `${series.name}: ${chart.type === 'line' ? xText(x) : x} → ${number(y)}`));
      group.append(mark);
    });
    svg.append(group);
  });
  scroll.append(svg);
  figure.append(scroll);
  if (chart.series.length > 1) {
    const legend = element('ul', 'chat-chart-legend');
    chart.series.forEach((series, i) => { const item = element('li', `chart-series-${i}`); item.append(element('span', 'chat-chart-swatch'), doc.createTextNode(series.name)); legend.append(item); });
    figure.append(legend);
  }
  const details = element('details', 'chat-chart-data');
  details.append(element('summary', '', 'View data'));
  const tableScroll = element('div', 'markdown-table');
  tableScroll.tabIndex = 0;
  const table = element('table');
  const caption = element('caption', 'sr-only', `${chart.title}: exact plotted values`);
  const header = element('thead'), row = element('tr');
  for (const text of ['Series', chart.xLabel, chart.yLabel]) { const th = element('th', '', text); th.scope = 'col'; row.append(th); }
  header.append(row);
  const body = element('tbody');
  for (const series of chart.series) for (const [x, y] of series.points) {
    const row = element('tr');
    for (const text of [series.name, chart.type === 'line' && chart.xFormat === 'hex' ? `0x${x.toString(16)}` : String(x), String(y)]) row.append(element('td', '', text));
    body.append(row);
  }
  table.append(caption, header, body);
  tableScroll.append(table);
  details.append(tableScroll);
  figure.append(details);
  return figure;
}

export function renderChartBlocks(root) {
  for (const code of root.querySelectorAll('pre > code.language-reva-chart')) {
    if (code.textContent.length > 64000) continue;
    let chart;
    try { chart = normalizeChart(JSON.parse(code.textContent)); } catch { continue; }
    if (chart) code.parentElement.replaceWith(createChartFigure(chart, root.ownerDocument));
  }
}

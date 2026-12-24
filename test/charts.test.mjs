import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeChart } from '../public/charts.js';

const line = () => ({ type: 'line', title: 'Entropy', xFormat: 'hex', yMin: 0, yMax: 8, series: [{ name: 'Entropy', points: [[0, 0], [4096, 8]] }] });

test('chart validation keeps measured line points and a fixed entropy scale', () => {
  const result = normalizeChart(line());
  assert.equal(result.yMin, 0);
  assert.equal(result.yMax, 8);
  assert.equal(result.xFormat, 'hex');
  assert.deepEqual(result.series[0].points, [[0, 0], [4096, 8]]);
  assert.equal(normalizeChart({ type: 'line', series: [{ points: [[1, 0]] }] }).yMax, 1);
});

test('bar charts include zero, align series categories and retain negative values', () => {
  const chart = { type: 'bar', series: [{ name: 'Before', points: [['Code', 12], ['Data', -4]] }, { name: 'After', points: [['Code', 8], ['Data', -2]] }] };
  const result = normalizeChart(chart);
  assert.equal(result.yMin, -4);
  assert.equal(result.yMax, 12);
  assert.equal(normalizeChart({ ...chart, yMin: 1 }), null);
  assert.equal(normalizeChart({ ...chart, series: [chart.series[0], { points: [['Data', 8], ['Code', 2]] }] }), null);
  assert.equal(normalizeChart({ type: 'bar', series: [{ points: [['Same', 1], ['Same', 2]] }] }), null);
});

test('invalid, misleading and excessive chart data fails closed', () => {
  for (const input of [null, {}, [], { ...line(), type: 'html' }, { ...line(), yMax: 7 }, { ...line(), yMin: 8 }, { ...line(), yMax: '8' },
    { type: 'line', series: [{ points: [[1, 0], [1, 2]] }] }, { type: 'line', series: [{ points: [[2, 0], [1, 2]] }] },
    { type: 'line', series: [{ points: [[0, NaN]] }] }, { type: 'line', series: [{ points: [[0, Infinity]] }] },
    { type: 'line', series: [{ points: [['script', 2]] }] }, { type: 'line', series: [{ points: [[0, '2']] }] },
    { type: 'line', series: [{ points: [[0, 1e16]] }] }, { ...line(), series: Array.from({ length: 5 }, () => line().series[0]) },
    { type: 'line', series: [{ points: Array.from({ length: 257 }, (_, i) => [i, 1]) }] },
    { type: 'line', series: Array.from({ length: 3 }, () => ({ points: Array.from({ length: 200 }, (_, i) => [i, 1]) })) },
    { type: 'bar', series: [{ points: [[{ html: '<script>' }, 1]] }] }, { ...line(), series: [{ points: [[.5, 1]] }] },
  ]) assert.equal(normalizeChart(input), null, JSON.stringify(input)?.slice(0, 120));
});

test('chart labels are bounded and user library options are discarded', () => {
  const result = normalizeChart({ ...line(), title: 'T'.repeat(1000), xLabel: 'X'.repeat(1000), events: { click: 'alert(1)' }, url: 'https://example.com' });
  assert.equal(result.title.length, 100);
  assert.equal(result.xLabel.length, 64);
  assert.equal(result.events, undefined);
  assert.equal(result.url, undefined);
});

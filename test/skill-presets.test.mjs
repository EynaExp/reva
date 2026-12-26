import test from 'node:test';
import assert from 'node:assert/strict';
import { SKILL_PRESETS, seededSkills } from '../server/skillPresets.js';

const AGENTS = new Set(['chat', 'inspector', 'mitre']);
const skillBlock = (skill) => [`### Skill: ${skill.name}`, `Purpose: ${skill.description}`, skill.instructions].join('\n');

test('skill preset catalogue is valid and only starters fit the seed budget', () => {
  assert.ok(SKILL_PRESETS.length >= 12);
  const keys = new Set();
  const names = new Set();
  for (const preset of SKILL_PRESETS) {
    assert.match(preset.key, /^[a-z0-9-]+$/);
    assert.ok(!keys.has(preset.key), `duplicate key: ${preset.key}`);
    keys.add(preset.key);
    assert.ok(preset.name && preset.name.length <= 80);
    assert.ok(!names.has(preset.name), `duplicate name: ${preset.name}`);
    names.add(preset.name);
    assert.ok(preset.description && preset.description.length <= 300);
    assert.ok(preset.instructions && preset.instructions.length <= 8000);
    assert.ok(preset.category && preset.category.length <= 80);
    assert.equal(typeof preset.starter, 'boolean');
    assert.ok(preset.agents.length > 0);
    assert.ok(preset.agents.every((agent) => AGENTS.has(agent)));
    assert.ok(preset.agents.every((agent, index) => preset.agents.indexOf(agent) === index), `duplicate agent in ${preset.key}`);
  }
  const starters = SKILL_PRESETS.filter((preset) => preset.starter);
  const optional = SKILL_PRESETS.filter((preset) => !preset.starter);
  assert.equal(starters.length, 5);
  assert.ok(optional.length >= 10);
  assert.ok(new Set(optional.map((preset) => preset.category)).size >= 6, 'optional presets cover several reverse-engineering fields');
  const chatStarterChars = starters
    .filter((preset) => preset.agents.includes('chat'))
    .reduce((total, preset) => total + skillBlock(preset).length, 0);
  // Leave room under the 12,000-character prompt cap for optional field skills.
  assert.ok(chatStarterChars > 0 && chatStarterChars <= 9000, `starter skills use ${chatStarterChars} prompt characters`);
});

test('seededSkills returns editable starter skills only', () => {
  let counter = 0;
  const now = '2026-01-01T00:00:00.000Z';
  const seeded = seededSkills(() => `skill-${++counter}`, now);
  const starters = SKILL_PRESETS.filter((preset) => preset.starter);
  assert.equal(seeded.length, starters.length);
  assert.deepEqual(seeded.map((skill) => skill.name), starters.map((preset) => preset.name));
  for (const [index, skill] of seeded.entries()) {
    assert.equal(skill.id, `skill-${index + 1}`);
    assert.equal(skill.createdAt, now);
    assert.equal(skill.updatedAt, now);
    assert.equal(skill.enabled, true);
    assert.deepEqual(skill.agents, starters[index].agents);
    assert.equal(skill.instructions, starters[index].instructions);
  }
  seeded[0].agents.push('inspector');
  assert.ok(!starters[0].agents.includes('inspector'), 'seeded skills do not share mutable agent arrays with presets');
});

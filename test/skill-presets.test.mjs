import test from 'node:test';
import assert from 'node:assert/strict';
import { SKILL_PRESETS, LEGACY_SKILL_NAMES, seededSkills, migratePresetNames } from '../server/skillPresets.js';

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
    assert.ok(preset.name && preset.name.length <= 24 && /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+$/.test(preset.name), `preset name should be a short hyphenated label: ${preset.name}`);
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

test('legacy preset copies are renamed to short names only when untouched', () => {
  const now = '2027-01-02T00:00:00.000Z';
  const preset = SKILL_PRESETS.find((item) => item.name === 'Android-Analysis');
  const legacyName = 'Android and mobile app analysis';
  assert.equal(LEGACY_SKILL_NAMES[legacyName], preset.name);
  const saved = {
    id: 'legacy',
    name: legacyName,
    description: preset.description,
    instructions: preset.instructions,
    agents: [...preset.agents],
    enabled: true,
    createdAt: 'old',
    updatedAt: 'old',
  };
  const edited = { ...saved, id: 'edited', instructions: `${preset.instructions} Added by an admin.` };
  const custom = { ...saved, id: 'custom', description: 'My own note', instructions: 'My own instructions' };
  const result = migratePresetNames([saved, edited, custom], now);
  assert.equal(result.changed, true);
  assert.equal(result.skills[0].name, 'Android-Analysis');
  assert.equal(result.skills[0].updatedAt, now);
  assert.equal(result.skills[1].name, legacyName, 'admin-edited instructions keep the original name');
  assert.equal(result.skills[2].name, legacyName, 'a repurposed name is left alone');
  assert.equal(migratePresetNames(result.skills, now).changed, false);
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

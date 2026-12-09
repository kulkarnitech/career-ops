// The fork README is an overview. The mode catalog and skill router own the full command list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const readme = read('README.md');

test('the README points to the full mode catalog', () => {
  assert.match(readme, /\]\(modes\/README\.md\)/);
  assert.match(read('modes/README.md'), /^## Mode catalog$/m);
});

test('the dashboard commands in the README have a skill route and package scripts', () => {
  const skill = read('.agents/skills/career-ops/SKILL.md');
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.match(readme, /\/career-ops dashboard/);
  assert.match(skill, /^\| `dashboard` \| `dashboard` \|$/m);
  for (const command of ['build:dashboard', 'serve:dashboard']) {
    assert.ok(readme.includes('npm run ' + command));
    assert.ok(scripts[command]);
  }
});

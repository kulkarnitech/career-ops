// The data contract owns the user/system file boundary. The customization guide tells users which file to edit.
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('repository guides put personal customization in the user profile', () => {
  const [user, system] = read('DATA_CONTRACT.md').split('## System Layer');
  assert.match(user, /\| `modes\/_profile\.md` \|/);
  assert.match(system, /\| `modes\/_shared\.md` \|/);
  assert.match(read('docs/CUSTOMIZATION.md'), /Target Roles \(modes\/_profile\.md\)/);
});

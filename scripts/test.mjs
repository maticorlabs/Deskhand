// Runs the test groups given as arguments, three files at a time (they mostly wait for browser and windows).
// Files named speed.test.js follow alone, so that they measure the program and not the load of other tests.
import { readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const files = process.argv.slice(2).flatMap((group) => {
  const folder = join(root, 'test', group);
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((name) => name.endsWith('.test.js')).map((name) => join('test', group, name));
});
if (!files.length) {
  console.error('No test files found for: ' + process.argv.slice(2).join(', '));
  process.exit(1);
}
const alone = (name) => name.endsWith('speed.test.js');
let failed = false;
for (const part of [files.filter((name) => !alone(name)), files.filter(alone)]) {
  if (!part.length) continue;
  const result = spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--test', '--test-concurrency=3', '--test-timeout=110000',
    '--test-reporter=spec', ...part,
  ], { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);

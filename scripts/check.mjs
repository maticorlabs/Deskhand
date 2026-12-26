// The project has no compile step. "Building" means: every script parses, every local import exists.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const files = [];
function walk(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (/\.(m?js)$/.test(entry.name)) files.push(path);
  }
}
for (const folder of ['src', 'public', 'scripts', 'test']) {
  if (existsSync(join(root, folder))) walk(join(root, folder));
}

const problems = [];
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(/(?:^\s*(?:import|export)\b[^'"\n]*?from\s+|\bimport\()['"](\.[^'"]+)['"]/gm)) {
    if (!existsSync(resolve(dirname(file), match[1]))) problems.push(`${file}: missing import ${match[1]}`);
  }
}
// One process checks all files: starting Node.js once per file takes too long on slow PCs.
const probe = spawnSync(process.execPath, ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning', '-e', `
  const vm = require('node:vm'); const fs = require('node:fs');
  let bad = 0;
  for (const file of JSON.parse(fs.readFileSync(0, 'utf8'))) {
    try { new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { identifier: file }); }
    catch (error) { bad++; console.error(file + ': ' + error.message); }
  }
  process.exit(bad ? 1 : 0);`], { input: JSON.stringify(files), encoding: 'utf8' });
if (probe.status !== 0) problems.push(probe.stderr.trim() || 'syntax check could not run');

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Checked ${files.length} files: syntax and imports are fine.`);

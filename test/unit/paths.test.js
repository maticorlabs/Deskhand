import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { allowedPath } from '../../src/security/paths.js';
import { tempFolder } from '../support/temp.js';

function setup(t) {
  const base = tempFolder(t);
  const root = join(base, 'allowed'); const other = join(base, 'allowed-not'); const data = join(root, 'data');
  for (const folder of [root, other, data, join(data, 'files')]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(other, 'secret.txt'), 'x');
  return { base, root, other, data, rules: { roots: [root], denied: [data], free: [join(data, 'files')] } };
}

test('files inside the allowed folder are accepted, relative ones too', (t) => {
  const { root, rules } = setup(t);
  assert.ok(allowedPath('note.txt', rules).toLowerCase().endsWith('\\allowed\\note.txt'));
  assert.ok(allowedPath(join(root, 'new', 'deep', 'note.txt').toUpperCase(), rules));
  assert.ok(allowedPath('new/note.txt', rules).endsWith('new\\note.txt'));
});

test('ways out of the allowed folder are refused', (t) => {
  const { root, other, rules } = setup(t);
  symlinkSync(other, join(root, 'link'), 'junction');
  const outside = ['..\\allowed-not\\secret.txt', join(other, 'secret.txt'), 'link\\secret.txt', 'link\\new\\file.txt',
    'C:\\Windows\\win.ini', '\\Windows\\win.ini', '..'];
  for (const path of outside) assert.throws(() => allowedPath(path, rules), /outside the allowed folders/, path);
});

test('network, device, stream and odd names are refused', (t) => {
  const { rules } = setup(t);
  for (const path of ['\\\\server\\share\\a.txt', '//server/share', '\\\\?\\C:\\a', '\\\\.\\pipe\\x']) {
    assert.throws(() => allowedPath(path, rules), /Network and device/, path);
  }
  for (const path of ['note.txt:hidden', 'NUL', 'con.txt', 'sub\\COM1', 'a?.txt', 'name.', 'C:note.txt']) {
    assert.throws(() => allowedPath(path, rules), /cannot be used as a file name/, path);
  }
  assert.throws(() => allowedPath('  ', rules), /empty/);
});

test('the data folder stays closed inside an allowed folder, its files folder is free', (t) => {
  const { rules } = setup(t);
  assert.throws(() => allowedPath('data\\runtime.json', rules), /outside/);
  assert.ok(allowedPath('data\\files\\a.txt', rules));
});

test('without an allowed folder there is an explanation', () => {
  assert.throws(() => allowedPath('a.txt', { roots: [] }), /No folder is allowed yet/);
});

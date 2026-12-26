import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { Events } from '../../src/core/events.js';
import { Logger } from '../../src/core/logger.js';
import { Redactor } from '../../src/security/redactor.js';
import { tempFolder } from '../support/temp.js';

test('defaults and wrong values', () => {
  assert.equal(loadConfig({ LOCALAPPDATA: 'C:\\x' }).data, 'C:\\x\\Deskhand');
  assert.equal(loadConfig({}).port, 4870);
  for (const PORT of ['abc', '-1', '70000', '1.5']) assert.throws(() => loadConfig({ PORT }), /PORT must be/);
  assert.throws(() => loadConfig({ DESKHAND_BROWSER: 'firefox' }), /msedge/);
});

test('the first start creates the data folder and answers on this PC only', async (t) => {
  const data = join(tempFolder(t), 'new', 'data');
  const app = await createApp(loadConfig({ PORT: '0', DESKHAND_DATA: data }));
  t.after(() => app.close());
  const port = await app.start();
  for (const name of ['deskhand.db', 'pictures', 'browser', 'files']) assert.ok(existsSync(join(data, name)), name);
  const health = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.deepEqual(await health.json(), { name: 'Deskhand', version: '1.0.0', ok: true });
});

test('the technical log hides secrets, keeps one line per entry and changes files when full', (t) => {
  const path = join(tempFolder(t), 'x.log');
  const redactor = new Redactor();
  redactor.add('p', 'geheim-123');
  const logger = new Logger(path, redactor);
  writeFileSync(path, 'x'.repeat(2_000_001));
  logger.error('bad\nline', new Error('with geheim-123'));
  const text = readFileSync(path, 'utf8');
  assert.equal(text.trim().split('\n').length, 1);
  assert.ok(!text.includes('geheim-123'));
  assert.ok(existsSync(`${path}.old`));
});

test('one broken listener does not disturb the others', () => {
  const events = new Events(); const seen = [];
  events.listen(() => { throw new Error('closed'); });
  const stop = events.listen((event) => seen.push(event));
  events.send('job', { id: 1 });
  stop();
  events.send('job', { id: 2 });
  assert.deepEqual(seen, [{ type: 'job', id: 1 }]);
});

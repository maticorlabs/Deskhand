import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { McpServer } from '../../src/mcp/server.js';
import { prepareDataFolder } from '../../src/platform/data-folder.js';
import { release, reserve, running } from '../../src/platform/instance.js';
import { loadConfig } from '../../src/config.js';
import { tempFolder } from '../support/temp.js';

async function service(t, handler) {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return server.address().port;
}

test('a data folder belongs to one program at a time', async (t) => {
  const path = join(tempFolder(), 'runtime.json');
  writeFileSync(path, JSON.stringify({ pid: 4, port: 1, token: 'left over' })); // from an earlier run
  assert.equal(await reserve(path), true);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { pid: process.pid, port: null });
  assert.equal(await reserve(path), false, 'also when the file says nothing');
  assert.equal(await reserve(join(tempFolder(), 'runtime.json')), true, 'another folder is free');
  release(path);

  // A living Deskhand that is busy must not be taken for a dead one.
  const port = await service(t, () => {});
  writeFileSync(path, JSON.stringify({ pid: process.pid, port, token: 'x' }));
  await assert.rejects(running(path, { timeout: 60 }), /is running .* but does not answer/);
  const other = await service(t, (request, response) => { response.writeHead(404); response.end('another program'); });
  writeFileSync(path, JSON.stringify({ pid: process.pid, port: other, token: 'x' }));
  assert.equal(await running(path), null, 'the number of the process belongs to another program now');
});

test('a folder that existed before is not changed but reported', async () => {
  const data = tempFolder();
  const { paths } = loadConfig({ DESKHAND_DATA: data });
  assert.deepEqual(await prepareDataFolder(paths, data), { isNew: false, protectedNow: true, foreign: true });
  assert.equal((await prepareDataFolder(paths, data)).foreign, false);
  mkdirSync(paths.files, { recursive: true });
});

test('a step is never sent twice when the connection breaks', async (t) => {
  let steps = 0;
  const port = await service(t, (request, response) => {
    if (request.url.endsWith('/session/code')) { response.writeHead(200, { 'content-type': 'application/json' }); return void response.end('{"code":"x"}'); }
    steps++;
    return void request.on('data', () => {}).on('end', () => request.socket.destroy());
  });
  const data = tempFolder();
  writeFileSync(join(data, 'runtime.json'), JSON.stringify({ pid: process.pid, port, token: 'x' }));
  const input = new PassThrough(); const output = new PassThrough();
  t.mock.method(console, 'error', () => {});
  new McpServer({ config: loadConfig({ DESKHAND_DATA: data }), output, start: () => { throw new Error('must not start'); } }).listen(input);
  const answer = new Promise((done) => output.once('data', (line) => done(JSON.parse(line))));
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'write_file', arguments: { path: 'a.txt', text: 'x', mode: 'append' } } })}\n`);
  const { result } = await answer;
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /not known whether the step was carried out/);
  assert.equal(steps, 1);
  input.end();
});

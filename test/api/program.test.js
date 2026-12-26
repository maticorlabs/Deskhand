import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { running } from '../../src/platform/instance.js';
import { tempFolder } from '../support/temp.js';

const main = join(import.meta.dirname, '..', '..', 'src', 'main.js');

/** Runs the program like start.cmd does; `ready` resolves with the first output that fits. */
function program(env, ...args) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', main, ...args], { env: { ...process.env, DESKHAND_NO_OPEN: '1', DESKHAND_HEADLESS: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => { output += part; });
  const exit = new Promise((done) => child.on('exit', (code) => done({ code, output })));
  const says = async (pattern) => {
    for (let i = 0; i < 800; i++) { if (pattern.test(output)) return output; await new Promise((done) => setTimeout(done, 25)); }
    throw new Error(`Expected ${pattern}, but got: ${output}`);
  };
  return { child, exit, says };
}

test('start.cmd and stop.cmd work from any folder', async (t) => {
  const env = { ...process.env, PORT: '0', DESKHAND_DATA: join(tempFolder(), 'data'), DESKHAND_NO_OPEN: '1', DESKHAND_HEADLESS: '1' };
  const run = (name) => spawn(join(process.env.SystemRoot, 'System32', 'cmd.exe'), ['/d', '/c', join(import.meta.dirname, '..', '..', name)], { cwd: tempFolder(), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const child = run('start.cmd');
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => { output += part; });
  const exit = new Promise((done) => child.on('exit', done));
  const runtimePath = join(env.DESKHAND_DATA, 'runtime.json');
  t.after(async () => { const left = await running(runtimePath); if (left) process.kill(left.pid); });
  for (let i = 0; i < 800 && !/Open this address: \S+#code=/.test(output) && child.exitCode === null; i++) await new Promise((done) => setTimeout(done, 25));
  assert.match(output, /Deskhand is running on http:\/\/127\.0\.0\.1:\d+[^]*Keep this window open[^]*#code=/);
  assert.equal((await fetch(`http://127.0.0.1:${(await running(runtimePath)).port}/api/health`)).status, 200);
  const stop = run('stop.cmd');
  let answer = '';
  stop.stdout.on('data', (part) => { answer += part; });
  await new Promise((done) => stop.on('exit', done));
  assert.match(answer, /Deskhand was ended/);
  assert.equal(await exit, 0, output);
});

test('start, single instance, open, stop', async (t) => {
  const data = join(tempFolder(), 'data');
  const env = { PORT: '', DESKHAND_DATA: data };
  delete env.PORT;
  const free = { ...env, PORT: '0' };
  const first = program(free, 'start', '--open');
  t.after(() => first.child.kill());
  const text = await first.says(/Open this address: \S+#code=/);
  const [, port] = /127\.0\.0\.1:(\d+)/.exec(text);
  const [, code] = /#code=([\w-]+)/.exec(text);
  const unlocked = await fetch(`http://127.0.0.1:${port}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
  assert.equal(unlocked.status, 200);
  assert.ok(!readFileSync(join(data, 'deskhand.log'), 'utf8').includes(code));

  const second = await program(free, 'start', '--open').exit;
  assert.equal(second.code, 0, second.output);
  assert.match(second.output, new RegExp(`already running on http://127.0.0.1:${port}[^]*#code=`));

  const runtime = await running(join(data, 'runtime.json'));
  assert.equal(runtime.port, Number(port));

  const stopped = await program(free, 'stop').exit;
  assert.match(stopped.output, /was ended/);
  assert.equal((await first.exit).code, 0);
  assert.equal(await running(join(data, 'runtime.json')), null);
  assert.match((await program(free, 'stop').exit).output, /not running/);
  assert.equal((await program(free, 'dance').exit).code, 2);
});

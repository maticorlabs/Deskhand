import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { call, running } from '../../src/platform/instance.js';
import { tempFolder } from '../support/temp.js';

const main = join(import.meta.dirname, '..', '..', 'src', 'main.js');

/** Speaks to the MCP server like the Claude desktop app. */
function client(env) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', main, 'mcp'], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const waiting = new Map(); let id = 0;
  createInterface({ input: child.stdout }).on('line', (line) => { const message = JSON.parse(line); waiting.get(message.id)?.(message); });
  const request = (method, params) => new Promise((done) => { waiting.set(++id, done); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  const tool = async (name, input = {}) => { const { result } = await request('tools/call', { name, arguments: input }); return { text: result.content[0].text, isError: Boolean(result.isError), content: result.content }; };
  return { child, request, tool, raw: (text) => new Promise((done) => { waiting.set(null, done); child.stdin.write(`${text}\n`); }) };
}

test('Claude desktop app', async (t) => {
  const data = join(tempFolder(), 'data'); const runtimePath = join(data, 'runtime.json');
  const env = { PORT: '0', DESKHAND_DATA: data, DESKHAND_HEADLESS: '1', DESKHAND_NO_OPEN: '1', DESKHAND_STEP_WAIT: '2' };
  const mcp = client(env);
  t.after(async () => {
    mcp.child.stdin.end();
    const runtime = await running(runtimePath);
    if (!runtime) return;
    await call(runtime, 'POST', '/shutdown');
    for (let i = 0; i < 100 && await running(runtimePath); i++) await new Promise((done) => setTimeout(done, 50));
  });

  await t.test('says hello and lists the tools without Deskhand running', async () => {
    const { result } = await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(result.protocolVersion, '2025-06-18');
    assert.match(result.instructions, /You cannot approve steps/);
    const { result: { tools } } = await mcp.request('tools/list');
    assert.ok(tools.length > 30 && tools.every((tool) => tool.inputSchema.type === 'object' && tool.description));
    assert.ok(!tools.some((tool) => /approv|allow/i.test(tool.name)));
    assert.equal((await mcp.raw('{broken')).error.code, -32700);
    assert.equal((await mcp.request('nothing/here')).error.code, -32601);
    assert.equal((await mcp.request('tools/call', { name: 'evil' })).error.code, -32602);
    assert.equal(await running(runtimePath), null);
  });

  let page;
  await t.test('starts Deskhand by itself and runs a step', async () => {
    assert.match((await mcp.tool('deskhand_begin', { title: 'Tidy up' })).text, /Job 1 has begun/);
    const step = await mcp.tool('write_file', { path: 'mcp.txt', text: 'hello' });
    assert.match(step.text, /^Step done\./);
    assert.equal(step.isError, false);
    const runtime = await running(runtimePath);
    const { code } = await call(runtime, 'POST', '/session/code');
    const { token } = await call(runtime, 'POST', '/session', { body: { code } });
    page = { ...runtime, token };
    const { jobs } = await call(page, 'GET', '/jobs');
    assert.deepEqual([jobs[0].title, jobs[0].kind, jobs[0].state], ['Tidy up', 'claude', 'running']);
  });

  await t.test('a step that needs approval is fetched after the answer', async () => {
    const waiting = mcp.tool('run_powershell', { script: "Set-Variable x 1; 'approved result'" });
    let pending = [];
    while (!pending.length) { ({ pending } = await call(page, 'GET', '/state')); await new Promise((done) => setTimeout(done, 100)); }
    const repeated = await mcp.tool('read_file', { path: 'mcp.txt' });
    assert.match(repeated.text, /not finished yet/);
    // On a busy PC judging or running the command alone can take longer than one call waits.
    const settled = async (answer) => { let result = await answer; while (/is still running/.test(result.text)) result = await mcp.tool('deskhand_continue'); return result; };
    const first = await settled(waiting);
    assert.match(first.text, /is waiting for the person.*deskhand_continue/s);
    assert.equal(first.isError, false);
    await call(page, 'POST', `/approvals/${pending[0].id}`, { body: { approve: true } });
    assert.match((await settled(mcp.tool('deskhand_continue'))).text, /Step done\.[^]*approved result/);
    assert.match((await mcp.tool('deskhand_continue')).text, /No step is running/);
  });

  await t.test('wrong input, refusal, stop and end', async () => {
    assert.match((await mcp.tool('read_file', { file: 1 })).text, /not a known field/);
    const own = await mcp.tool('browser_open', { address: `http://127.0.0.1:${page.port}/` });
    assert.match(own.text, /own pages/);
    await call(page, 'POST', '/stop');
    assert.match((await mcp.tool('read_file', { path: 'mcp.txt' })).text, /stopped/);
    await call(page, 'POST', '/resume');
    assert.match((await mcp.tool('read_file', { path: 'mcp.txt' })).text, /hello/);
    const second = client(env);
    try { assert.match((await second.tool('deskhand_begin', { title: 'Me too' })).text, /Another Claude program is working/); } finally { second.child.stdin.end(); }
    assert.equal((await mcp.tool('deskhand_finish', { summary: 'Everything is tidy.' })).isError, false);
    const { jobs } = await call(page, 'GET', '/jobs');
    assert.deepEqual(jobs.map((job) => [job.state, job.summary]), [['done', 'Everything is tidy.'], ['stopped', null]]);
  });

  await t.test('a job that the person stopped does not go on by itself', async () => {
    await mcp.tool('deskhand_begin', { title: 'To be stopped' });
    const { jobs: [job] } = await call(page, 'GET', '/jobs');
    await call(page, 'POST', `/jobs/${job.id}/stop`);
    const refused = await mcp.tool('read_file', { path: 'mcp.txt' });
    assert.equal(refused.isError, true);
    assert.match(refused.text, /only if the person asks/);
    assert.equal((await call(page, 'GET', '/jobs')).jobs.length, 3, 'no new job was opened');
    await mcp.tool('deskhand_begin', { title: 'The person asked again' });
    assert.match((await mcp.tool('read_file', { path: 'mcp.txt' })).text, /hello/);
    await mcp.tool('deskhand_finish', { summary: 'Done.' });
  });

  await t.test('every unlocked page is in the log', async () => {
    assert.match(JSON.stringify(await call(page, 'GET', '/log')), /A page was unlocked/);
  });
});

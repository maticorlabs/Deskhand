import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { testServer } from '../support/client.js';

const steps = [{ tool: 'write_file', input: { path: 'api-{{who}}.txt', text: 'hello' } }];

test('access', async (t) => {
  const { app, port, token, raw, api } = await testServer(t);

  await t.test('listens on this PC only', async () => {
    assert.equal(port > 0, true);
    assert.equal(app.services.port(), port);
    // The other addresses of this PC are the ones that other computers would use.
    const others = Object.values(networkInterfaces()).flat().filter((item) => item.family === 'IPv4' && !item.internal).map((item) => item.address);
    for (const host of ['127.0.0.2', ...others]) await assert.rejects(fetch(`http://${host}:${port}/api/health`, { signal: AbortSignal.timeout(5000) }), 'reachable from outside');
  });
  await t.test('health is open and shows nothing else', async () => {
    assert.deepEqual((await raw('GET', '/api/health')).data, { name: 'Deskhand', version: '1.0.0', ok: true });
  });
  await t.test('everything else needs the token', async () => {
    for (const [method, path] of [['GET', '/api/state'], ['GET', '/api/jobs'], ['GET', '/api/does-not-exist'], ['POST', '/api/stop'], ['GET', '/api/events'], ['POST', '/api/session/code'], ['GET', '/api/pictures/1-1-a.png']]) {
      assert.equal((await raw(method, path)).status, 401, path);
      assert.equal((await raw(method, path, { headers: { authorization: `Bearer ${'x'.repeat(43)}` } })).status, 401, path);
    }
    assert.equal((await api('GET', '/state')).status, 200);
  });
  await t.test('other hosts and sites are refused, even with the token', async () => {
    const bad = [{ host: 'evil.example' }, { host: `evil.example:${port}` }, { host: `127.0.0.1:${port}`, origin: 'https://evil.example' }, { origin: 'null' }, { origin: 'http://127.0.0.1:1' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }];
    for (const headers of bad) assert.equal((await api('GET', '/state', undefined, headers)).status, 403, JSON.stringify(headers));
    assert.equal((await raw('GET', '/api/health', { headers: { host: 'evil.example' } })).status, 403);
    assert.equal((await raw('GET', '/', { headers: { host: 'evil.example' } })).status, 403);
    const own = await api('GET', '/state', undefined, { origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' });
    assert.equal(own.status, 200);
    assert.equal(own.headers['access-control-allow-origin'], undefined);
  });
  await t.test('a code unlocks one page once', async () => {
    const { data } = await raw('POST', '/api/session/code', { headers: { authorization: `Bearer ${app.access.bridgeToken}` } });
    const unlock = () => raw('POST', '/api/session', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: data.code }) });
    const first = await unlock();
    assert.equal(first.status, 200);
    assert.equal((await unlock()).status, 401);
    const headers = { authorization: `Bearer ${first.data.token}` };
    assert.equal((await raw('GET', '/api/state', { headers })).status, 200);
    assert.ok(!JSON.stringify(app.store.settings.get('pages')).includes(first.data.token), 'only a hash is stored');
    assert.equal((await raw('DELETE', '/api/session', { headers })).status, 204);
    assert.equal((await raw('GET', '/api/state', { headers })).status, 401);
  });
  await t.test('the token of the Claude app cannot approve, read or change', async () => {
    const headers = { authorization: `Bearer ${app.access.bridgeToken}`, 'content-type': 'application/json' };
    for (const [method, path] of [['POST', '/api/approvals/1'], ['GET', '/api/state'], ['PUT', '/api/settings'], ['GET', '/api/credentials'], ['POST', '/api/resume'], ['DELETE', '/api/rules/1']]) {
      assert.equal((await raw(method, path, { headers, body: ['GET', 'DELETE'].includes(method) ? undefined : '{"approve":true}' })).status, 403, path);
    }
  });
  await t.test('the page has a strict content policy and only known files', async () => {
    const page = await raw('GET', '/');
    assert.match(page.headers['content-security-policy'], /default-src 'none'; script-src 'self'/);
    assert.equal(page.headers['x-frame-options'], 'DENY');
    assert.equal((await raw('GET', '/', { headers: { 'if-none-match': page.headers.etag } })).status, 304);
    for (const path of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/src/app.js', '/src/app.js', '//evil.example/']) assert.equal((await raw('GET', path)).status, 404, path);
    assert.equal((await raw('POST', '/')).status, 405);
  });
  await t.test('wrong requests are explained', async () => {
    assert.equal((await api('PUT', '/jobs')).status, 405);
    assert.equal((await api('GET', '/nothing')).status, 404);
    assert.equal((await api('POST', '/playbooks', '{broken')).data.error.code, 'json');
    assert.equal((await raw('POST', '/api/playbooks', { headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' }, body: '{}' })).status, 415);
    assert.equal((await api('POST', '/playbooks', JSON.stringify({ name: 'x'.repeat(1_000_001) }))).status, 413);
    assert.deepEqual((({ status, data }) => [status, data.error.field])(await api('POST', '/profiles', { name: 'a', fields: {}, extra: 1 })), [400, 'extra']);
    assert.equal((await api('GET', '/jobs?limit=9999')).data.error.field, 'limit');
    assert.equal((await api('GET', '/jobs?color=red')).status, 400);
    assert.equal((await api('POST', '/profiles', '[]')).status, 400);
  });
});

test('work through the interface', async (t) => {
  const { app, api, raw, token, port } = await testServer(t);

  await t.test('playbook: create, run, watch, export, delete', async () => {
    const made = await api('POST', '/playbooks', { name: 'Api', params: [{ name: 'who' }], steps });
    assert.equal(made.status, 201, made.text);
    assert.match((await api('POST', '/playbooks', { name: 'Bad', steps: [{ tool: 'nope' }] })).data.error.message, /Step 1/);
    assert.equal((await api('POST', '/playbooks', { name: 'api', steps: [{ tool: 'wait', input: { seconds: 1 } }] })).status, 409);
    assert.equal((await api('POST', `/playbooks/${made.data.id}/run`, { values: {} })).data.error.field, 'values.who');
    const run = await api('POST', `/playbooks/${made.data.id}/run`, { values: { who: 'me' } });
    assert.equal(run.status, 201, run.text);
    await app.ended(run.data.id);
    const { data } = await api('GET', `/jobs/${run.data.id}`);
    assert.deepEqual([data.job.state, data.job.values.who, data.steps[0].state], ['done', 'me', 'done']);
    const file = await api('GET', `/jobs/${run.data.id}/export`);
    assert.equal(file.data.format, 'deskhand-job');
    assert.equal((await api('GET', '/jobs?text=api-me')).data.jobs.length, 1);
    assert.equal((await api('GET', '/jobs?state=failed')).data.jobs.length, 0);
    assert.equal((await api('DELETE', `/jobs/${run.data.id}`)).status, 204);
    assert.equal((await api('GET', `/jobs/${run.data.id}`)).status, 404);
    const copy = await api('POST', `/playbooks/${made.data.id}/duplicate`);
    const exported = await api('GET', `/playbooks/${copy.data.id}/export`);
    assert.equal((await api('POST', '/playbooks/import', exported.data)).status, 201);
    assert.equal((await api('PUT', `/playbooks/${copy.data.id}`, { name: 'Other', steps })).status, 400, 'its value is missing now');
    assert.equal((await api('DELETE', `/playbooks/${copy.data.id}`)).status, 204);
  });

  await t.test('approval: shown, decided once, permanent permission can be removed', async () => {
    const run = app.play([{ tool: 'run_powershell', input: { script: "Set-Variable x 1; 'ran'" } }]);
    await app.question();
    const { data } = await api('GET', '/state');
    assert.deepEqual([data.current.id, data.pending.length, data.pending[0].can_always], [run.id, 1, true]);
    const path = `/approvals/${data.pending[0].id}`;
    assert.equal((await api('POST', path, {})).status, 400);
    assert.equal((await api('POST', path, { approve: 'yes' })).status, 400);
    assert.equal((await api('POST', path, { approve: true, always: true })).data.state, 'approved');
    assert.equal((await api('POST', path, { approve: true })).status, 409);
    assert.equal((await app.ended(run.id)).state, 'done');
    const { rules } = (await api('GET', '/rules')).data;
    assert.equal(rules.length, 1);
    assert.equal((await api('DELETE', `/rules/${rules[0].id}`)).status, 204);
    assert.equal((await api('DELETE', `/rules/${rules[0].id}`)).status, 404);
  });

  await t.test('stop within two seconds, resume', async () => {
    const run = app.play([{ tool: 'wait', input: { seconds: 60 } }]);
    await app.until('running', () => app.store.steps.forJob(run.id).length);
    const from = Date.now();
    assert.deepEqual((await api('POST', '/stop')).data, { halted: true });
    assert.ok(Date.now() - from < 2000);
    assert.equal(app.store.jobs.get(run.id).state, 'stopped');
    const id = app.store.playbooks.list()[0].id;
    assert.equal((await api('POST', `/playbooks/${id}/run`, { values: { who: 'x' } })).status >= 400, true);
    assert.deepEqual((await api('POST', '/resume')).data, { halted: false });
  });

  await t.test('secrets go in and never come out', async () => {
    const secret = 'Tp-only-for-this-test-81';
    const made = await api('POST', '/credentials', { name: 'Shop', target: 'https://shop.example/login', username: 'buyer-name-1', secret });
    assert.deepEqual([made.status, made.data.target], [201, 'https://shop.example']);
    assert.equal((await api('POST', '/credentials', { name: 'Open', target: 'http://shop.example', username: 'a', secret })).data.error.field, 'target');
    assert.equal((await api('PUT', `/credentials/${made.data.id}`, { name: 'Shop', target: 'https://evil.example' })).data.error.field, 'target');
    const account = { name: 'Office', from_address: 'info@example.test', imap_host: 'localhost', imap_port: 1, imap_secure: false, smtp_host: 'localhost', smtp_port: 1, smtp_secure: false, username: 'u', password: secret };
    const mail = await api('POST', '/mail-accounts', account);
    assert.equal(mail.status, 201, mail.text);
    assert.equal((await api('POST', `/mail-accounts/${mail.data.id}/test`)).status, 422);
    const all = await Promise.all(['/credentials', '/mail-accounts', '/log', '/settings', '/state', '/jobs'].map((path) => api('GET', path)));
    for (const answer of all) { assert.equal(answer.status, 200); assert.ok(!answer.text.includes(secret) && !answer.text.includes('buyer-name-1')); }
    assert.equal(all[0].data.credentials.length, 1, 'mail credentials belong to their account');
    assert.match(all[2].text, /Credential created: Shop/);
    assert.equal((await api('DELETE', `/mail-accounts/${mail.data.id}`)).status, 204);
  });

  await t.test('schedules, form data, settings, log', async () => {
    const id = app.store.playbooks.byName('Api').id;
    const made = await api('POST', '/schedules', { playbook_id: id, kind: 'daily', time: '08:30', values: { who: 'plan' } });
    assert.equal(made.status, 201, made.text);
    assert.equal((await api('POST', '/schedules', { playbook_id: id, kind: 'daily', time: '25:00', values: { who: 'x' } })).data.error.field, 'time');
    assert.equal((await api('POST', `/schedules/${made.data.id}/active`, { active: false })).data.next_run_at, null);
    assert.equal((await api('DELETE', `/schedules/${made.data.id}`)).status, 204);
    const profile = await api('POST', '/profiles', { name: 'Us', fields: { company: 'Example Ltd' } });
    assert.equal((await api('PUT', `/profiles/${profile.data.id}`, { name: 'Us', fields: { company: 'New' } })).data.fields.company, 'New');
    assert.equal((await api('DELETE', `/profiles/${profile.data.id}`)).status, 204);
    assert.equal((await api('PUT', '/settings', { keepDays: 30 })).data.keepDays, 30);
    assert.equal((await api('PUT', '/settings', { folders: ['C:\\'] })).data.error.field, 'folders');
    assert.equal((await api('PUT', '/settings', { apiKey: 'x' })).status, 400);
    assert.match((await api('GET', '/log?type=settings')).text, /Settings changed: keepDays/);
    assert.ok((await api('GET', '/catalogue')).data.tools.length > 30);
  });

  await t.test('pictures only by valid names', async () => {
    writeFileSync(join(app.config.paths.pictures, '7-8-abc.png'), 'png');
    assert.equal((await api('GET', '/pictures/7-8-abc.png')).headers['content-type'], 'image/png');
    for (const name of ['7-8-zzz.png', '..%5cdeskhand.db', 'deskhand.db', '..']) assert.equal((await api('GET', `/pictures/${name}`)).status, 404, name);
  });

  await t.test('changes are announced on the event stream', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/events`, { headers: { authorization: `Bearer ${token}` } });
    const reader = response.body.getReader(); let seen = '';
    app.play([{ tool: 'wait', input: { seconds: 1 } }]);
    while (!/"type":"step"/.test(seen)) seen += Buffer.from((await reader.read()).value).toString();
    await reader.cancel();
    assert.match(seen, /"type":"job"/);
  });

  await t.test('unexpected errors show an identifier only', async () => {
    app.quiet = true;
    const { list } = app.profiles; app.profiles.list = () => { throw new Error('secret detail C:\\inside'); };
    const answer = await api('GET', '/profiles');
    app.profiles.list = list; app.quiet = false;
    assert.equal(answer.status, 500);
    assert.ok(!answer.text.includes('secret detail'));
  });
});

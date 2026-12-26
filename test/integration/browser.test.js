import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { testApp } from '../support/app.js';
import { testSite } from '../support/site.js';

const profile = { name: 'Company', fields: { company: 'Example Ltd', full_name: 'Ada Test', email: 'info@example.test', phone: '+49 30 1234', street: 'Main Street 1', postal_code: '10115', city: 'Berlin', country: 'Germany' } };

test('browser steps on a local test site', { timeout: 110000 }, async (t) => {
  const app = await testApp(t);
  app.config.keepBrowser = true; // one browser for all parts of this test
  const site = await testSite(t);
  const open = async (path, origin = site.origin) => {
    const step = await app.one('browser_open', { address: origin + path });
    assert.equal(step.state, 'done', step.error);
    return step.output;
  };
  await app.vault.save({ name: 'Test site', kind: 'site', target: site.origin, username: site.user, secret: site.pass });
  app.profiles.save(profile);

  await t.test('opens and reads pages, links and new windows', async () => {
    assert.match(await open('/'), /Test site/);
    assert.match((await app.one('browser_read', { part: 'links' })).output, /Register -> http/);
    assert.match((await app.one('browser_click', { text: 'Second window' })).output, /The second window/);
    assert.match(await open('/nothing'), /answered with an error \(404\)/);
    assert.match((await app.one('browser_open', { address: 'http://127.0.0.1:9/' })).error, /could not be loaded/);
  });

  await t.test('registration: profile, new password, approval with all values, sending', async () => {
    await open('/register');
    const created = await app.one('credential_create', { name: 'New account', username: 'info@example.test' }, true);
    assert.equal(created.state, 'done', created.error);
    const twice = await app.one('credential_create', { name: 'New account', username: 'info@example.test' }, true);
    assert.match(twice.error, /already/, 'the reason is given, not an error number');
    const filled = await app.one('browser_fill_profile', { profile: 'Company', credential: 'New account' });
    assert.equal(filled.state, 'done', filled.error);
    assert.match(filled.output, /Not filled:\n- "Size"\n- "I agree to the terms" \(required\)/);
    const early = await app.one('browser_submit', {}, false);
    assert.match(early.questions[0].warnings.join(), /I agree to the terms/);
    assert.equal((await app.one('browser_fill', { fields: { Size: 'more than 50', 'I agree to the terms': 'yes' } })).state, 'done');
    assert.equal(site.received.length, 0, 'nothing was sent without approval');
    const sent = await app.one('browser_submit', {}, true);
    assert.equal(sent.state, 'done', sent.error);
    const [question] = sent.questions;
    assert.equal(question.category, 'submit');
    assert.ok(question.details.some((detail) => detail.label === 'Company name' && detail.value === 'Example Ltd'));
    const { data } = site.last();
    assert.deepEqual({ org: data.org, c1: data.c1, m: data.m, p: data.p, s: data.s, z: data.z, o: data.o, country: data.country, size: data.size, terms: data.terms, trap: data.trap, card: data.card },
      { org: 'Example Ltd', c1: 'Ada Test', m: 'info@example.test', p: '+49 30 1234', s: 'Main Street 1', z: '10115', o: 'Berlin', country: 'de', size: 'l', terms: 'on', trap: '', card: '' });
    assert.ok(data.pw.length === 20 && data.pw === data.pw2);
    const stored = JSON.stringify([app.store.steps.forJob(sent.job_id), sent.questions]);
    assert.ok(!stored.includes(data.pw), 'the password is in no record');
  });

  await t.test('a form that the browser or the page does not accept is not reported as sent', async () => {
    const before = site.received.length;
    await open('/register');
    assert.equal((await app.one('browser_fill_profile', { profile: 'Company' })).state, 'done');
    for (const [tool, input] of [['browser_submit', {}], ['browser_click', { text: 'Continue' }]]) {
      const step = await app.one(tool, input, true);
      assert.equal(step.state, 'failed', tool);
      assert.match(step.error, /not sent.*"Password", "I agree to the terms"\./, tool);
    }
    await open('/own-check');
    const own = await app.one('browser_submit', {}, true);
    assert.equal(own.state, 'failed');
    assert.match(own.error, /has not sent anything/);
    assert.match((await app.one('browser_read', {})).output, /Note is missing/);
    assert.equal(site.received.length, before);
    assert.equal((await app.one('browser_fill', { fields: { Note: 'x' } })).state, 'done');
    const sent = await app.one('browser_submit', {}, true);
    assert.equal(sent.state, 'done', sent.error);
    assert.equal(site.received.length, before + 1);
  });

  await t.test('in steps of Claude menu entries and script links with an unknown effect ask first', async () => {
    await open('/menu');
    const { job } = app.engine.openSession({ title: 'Menu' });
    const press = (text) => app.engine.sessionStep(job.id, { tool: 'browser_click', input: { text }, literal: true });
    try {
      for (const free of ['More tools', 'Overview part']) assert.equal((await press(free)).decision, 'allowed', free);
      for (const label of ['Frobnicate all', 'Tidy up', 'Rearrange']) {
        const work = press(label);
        app.approvals.decide((await app.question()).id, { approve: false });
        assert.equal((await work).state, 'denied', label);
      }
      const { output } = await app.engine.sessionStep(job.id, { tool: 'browser_read', input: {}, literal: true });
      assert.match(output, /untouched/);
    } finally { await app.engine.closeSession(job.id, 'End'); }
  });

  await t.test('refuses card data, passwords and codes as plain values', async () => {
    await open('/register');
    assert.match((await app.one('browser_fill', { fields: { 'Card number': '4111' } })).error, /card or account data/);
    assert.match((await app.one('browser_fill', { fields: { Password: 'abc' } })).error, /password field/);
  });

  await t.test('a form sent by a script is held back until approved', async () => {
    const count = site.received.length;
    await open('/script');
    await app.one('browser_fill', { fields: { Note: 'held' } });
    const denied = await app.one('browser_click', { text: 'Next' }, false);
    assert.equal(denied.state, 'denied', denied.error);
    assert.match(denied.questions[0].reason, /held back/);
    assert.equal(site.received.length, count);
    assert.equal((await app.one('browser_click', { text: 'Next' }, true)).state, 'done');
    assert.equal(site.last().data.note, 'held');
    await open('/auto');
    assert.match((await app.one('browser_fill', { fields: { Note: 'x' } })).output, /held back/);
    assert.equal(site.received.length, count + 1);
    await open('/search');
    await app.one('browser_fill', { fields: { Words: 'chairs' } });
    assert.match((await app.one('browser_click', { text: 'Search' })).output, /Results for chairs/);
  });

  await t.test('a page that changes after the question must be approved again', async () => {
    await open('/price');
    let rounds = 0;
    const step = await app.one('browser_submit', {}, async (question) => {
      rounds++;
      const amount = question.details.find((detail) => detail.label === 'Amount').value;
      if (rounds === 1) {
        assert.equal(amount, '10');
        await app.browser.use(new AbortController().signal, (page) => page.evaluate(() => window.raise()));
        return { approve: true };
      }
      assert.equal(amount, '9999');
      return { approve: false };
    });
    assert.equal(rounds, 2);
    assert.equal(step.state, 'denied');
    assert.notEqual(site.last().path, '/price');
  });

  await t.test('questions of the page are confirmed only with approval', async () => {
    await open('/confirm');
    assert.equal((await app.one('browser_click', { text: 'Delete' }, false)).state, 'denied');
    assert.match((await app.one('browser_read', {})).output, /1 record/);
    assert.match((await app.one('browser_click', { text: 'Delete' }, true)).output, /no records/);
  });

  await t.test('signs in only at the exact address', async () => {
    await open('/login');
    const step = await app.one('browser_sign_in', { credential: 'Test site' }, true);
    assert.equal(step.state, 'done', step.error);
    assert.match(step.output, /Welcome \[user name of Test site\]/);
    assert.deepEqual(site.last().data, { user: site.user, pass: site.pass });
    await open('/two');
    assert.match((await app.one('browser_sign_in', { credential: 'Test site' }, true)).output, /Welcome/);

    const count = site.received.length;
    await open('/login', site.other);
    assert.match((await app.one('browser_sign_in', { credential: 'Test site' })).error, /belongs to http:\/\/localhost.*Nothing was entered/);
    await open(`/framed?src=${encodeURIComponent(`${site.other}/login`)}`);
    assert.match((await app.one('browser_sign_in', { credential: 'Test site' }, true)).error, /no sign-in fields/);
    await open('/login-away');
    assert.match((await app.one('browser_sign_in', { credential: 'Test site' }, true)).error, /sends its data to http:\/\/127\.0\.0\.1:9/);
    await open('/login-get');
    assert.match((await app.one('browser_sign_in', { credential: 'Test site' }, true)).error, /into the address/);
    for (const [path, reason] of [['/login-button', /sends its data to http:\/\/127\.0\.0\.1:9/], ['/login-button-get', /into the address/]]) {
      await open(path);
      assert.match((await app.one('browser_sign_in', { credential: 'Test site' }, true)).error, reason);
      assert.match((await app.one('browser_fill_profile', { profile: 'Company', credential: 'Test site' })).error, reason);
      assert.equal(await app.browser.use(new AbortController().signal, (page) => page.getByLabel('Password').inputValue()), '');
    }
    await open('/button-away');
    const away = await app.one('browser_submit', {}, false);
    assert.ok(away.questions[0].details.some((detail) => detail.label === 'Goes to' && detail.value === 'http://127.0.0.1:9/collect'), 'the real destination is shown');
    assert.equal(site.received.length, count);
  });

  await t.test('a wrong password is reported, with a picture', async () => {
    await app.vault.save({ name: 'Wrong', kind: 'site', target: site.origin, username: 'someone', secret: 'not-right-1' });
    await open('/login');
    const step = await app.one('browser_sign_in', { credential: 'Wrong' }, true);
    assert.equal(step.state, 'failed');
    assert.match(step.error, /Wrong password/);
    assert.equal(readFileSync(join(app.config.paths.pictures, step.picture)).subarray(1, 4).toString(), 'PNG');
  });

  await t.test('waits for the person at a robot check and at a one-time code', async () => {
    const inPage = (work) => app.browser.use(new AbortController().signal, (page) => page.evaluate(work));
    assert.match(await open('/captcha'), /asked to solve it before/);
    const sent = await app.one('browser_submit', {}, async (question) => {
      if (question.kind === 'person') await inPage(() => { document.getElementById('r').value = 'solved'; });
      return { approve: true };
    });
    assert.equal(sent.state, 'done', sent.error);
    assert.deepEqual(sent.questions.map((question) => question.kind), ['approval', 'person']);
    const code = await app.one('browser_open', { address: `${site.origin}/code` }, async () => {
      await inPage(() => { document.querySelector('input').value = '123456'; });
      return { approve: true };
    });
    assert.equal(code.questions[0].kind, 'person');
    assert.ok(!code.output.includes('123456'));
  });

  await t.test('asks before every step on LinkedIn and refuses its own pages', async () => {
    const step = await app.one('browser_open', { address: 'https://www.linkedin.com/feed/' }, false);
    assert.equal(step.state, 'denied');
    assert.equal(step.questions[0].category, 'linkedin');
    assert.match((await app.one('browser_open', { address: `http://localhost:${app.services.port()}/` })).error, /own pages|web address/);
  });

  await t.test('stopping closes the page, and the browser starts again', async () => {
    await open('/confirm');
    const job = app.play([{ tool: 'browser_click', input: { text: 'Delete' } }]);
    await app.question();
    await app.engine.stop(job.id);
    assert.equal(app.store.jobs.get(job.id).state, 'stopped');
    assert.match(await open('/confirm'), /1 record/);
    assert.equal((await app.one('browser_close', {})).state, 'done');
    assert.match((await app.one('browser_read', {})).error, /No page is open/);
    assert.match(await open('/'), /Test site/);
  });
});

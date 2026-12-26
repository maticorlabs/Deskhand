import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simulatedAi } from '../support/ai.js';
import { testServer } from '../support/client.js';
import { mailServers } from '../support/mail-servers.js';
import { openPage } from '../support/page.js';
import { testSite } from '../support/site.js';
import { tempFolder } from '../support/temp.js';

test('a working day in the interface', async (t) => {
  const site = await testSite(t);
  const ai = await simulatedAi(t);
  const { app, port } = await testServer(t, { DESKHAND_AI_URL: ai.url });
  app.config.keepBrowser = true;
  const { page, context, errors } = await openPage(t, app, port);
  const go = async (name) => { await page.getByRole('navigation').getByRole('link', { name }).click(); await page.getByRole('heading', { level: 1, name }).waitFor(); };
  /** The parts build on each other. After a failure the others would only wait in vain. */
  let broken = false;
  const part = (name, work) => t.test(name, { skip: broken && 'an earlier part failed' }, async (t2) => { broken = true; await work(t2); broken = false; });
  const slip = page.locator('.slip');
  const dialog = page.getByRole('dialog');
  const row = (name) => page.locator('.list > li').filter({ has: page.getByRole('heading', { name, exact: true }) });

  await part('first start: the code disappears from the address, the guide runs the example', async () => {
    assert.ok(!page.url().includes('code='));
    await page.getByRole('heading', { name: 'First steps' }).waitFor();
    await page.locator('.guide').getByRole('button', { name: 'Run' }).click();
    await page.locator('.list').getByText('Check this PC').waitFor({ timeout: 30000 });
    const [report] = readdirSync(app.config.paths.files);
    assert.match(readFileSync(join(app.config.paths.files, report), 'utf8'), /Free GB/);
    await page.locator('.guide li.done').getByText('Try the example').waitFor();
  });

  await part('a goal without a key explains the alternatives and keeps the text', async () => {
    await page.getByLabel('What should be done?').fill('Say hello');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByRole('alert').getByText(/need an API key/).waitFor();
    assert.equal(await page.getByLabel('What should be done?').inputValue(), 'Say hello');
  });

  await part('form data and a sign-in', async () => {
    await go('Form data');
    await page.getByRole('button', { name: 'Add my company' }).click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await dialog.locator('.field', { hasText: 'Name of this set' }).locator('.error').waitFor(); // the error stands at the field
    assert.equal(await dialog.getByLabel('Name of this set').getAttribute('aria-invalid'), 'true');
    await dialog.getByLabel('Name of this set').fill('Example');
    for (const [label, value] of [['Company', 'Example Ltd'], ['Full name', 'Alex Example'], ['E-mail', 'office@example.test'], ['Phone', '+43 1 2345'], ['Street and number', 'Main Street 1'], ['Postal code', '1010'], ['Country', 'Austria']]) await dialog.getByLabel(label, { exact: true }).fill(value);
    await dialog.getByRole('button', { name: 'Add a field' }).click();
    await dialog.getByLabel('Label of the field').fill('Size'); await dialog.getByLabel('Value').fill('up to 50');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await row('Example').getByText('Company: Example Ltd').waitFor();
    assert.equal(app.profiles.list()[0].fields.Size, 'up to 50');

    await go('Sign-ins and mail');
    await page.getByRole('button', { name: 'New credential' }).click();
    for (const [label, value] of [['Name', 'Test portal'], ['Web address of the site', site.origin], ['User name', site.user], ['Password', site.pass]]) await dialog.getByLabel(label, { exact: true }).fill(value);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await row('Test portal').waitFor();
    assert.ok(!(await page.content()).includes(site.pass));
  });

  await part('registration: the slip shows every value, nothing is sent before the approval', async () => {
    await go('Playbooks');
    await row('Fill in a registration form').getByRole('button', { name: 'Run' }).click();
    await dialog.getByLabel('Web address of the form').fill(`${site.origin}/register`);
    await dialog.getByLabel('Name of the form data').fill('Example');
    await dialog.getByRole('button', { name: 'Run' }).click();
    await slip.getByRole('heading').waitFor({ timeout: 30000 });
    assert.match(await page.title(), /^\(1\) /);
    await app.browser.use(new AbortController().signal, async (form) => { // the person does this in the window of Deskhand
      await form.getByLabel('I agree to the terms').check();
      await form.getByLabel('Password', { exact: true }).fill('Own-choice-77');
    });
    await slip.getByRole('button', { name: 'It is done, continue' }).click();
    const send = slip.getByRole('button', { name: 'Approve: Send form' });
    await send.waitFor({ timeout: 15000 });
    assert.equal(await send.isDisabled(), true, 'no press in the first moment');
    const content = await slip.innerText();
    for (const part of ['Example Ltd', 'office@example.test', '127.0.0.1']) assert.ok(content.includes(part), part);
    assert.ok(!content.includes('Own-choice-77'));
    assert.equal(site.received.length, 0);
    await send.click();
    await page.getByRole('heading', { name: 'Nothing is running' }).waitFor({ timeout: 15000 });
    assert.deepEqual([site.last().data.org, site.last().data.country, site.last().data.terms], ['Example Ltd', 'at', 'on']);
  });

  await part('sign-in with a permanent permission, which can be removed', async () => {
    const run = async () => {
      await go('Playbooks');
      await row('Sign in to a site').getByRole('button', { name: 'Run' }).click();
      await dialog.getByLabel('Web address of the sign-in page').fill(`${site.origin}/login`); await dialog.getByLabel('Name of the credential').fill('Test portal');
      await dialog.getByRole('button', { name: 'Run' }).click();
      await page.getByRole('heading', { level: 1, name: 'Work' }).waitFor();
    };
    await run();
    await slip.getByLabel('How long is this valid?').selectOption('playbooks');
    await slip.getByRole('button', { name: 'Approve: Sign in' }).click();
    await app.until('the sign-in', () => app.store.jobs.search({ limit: 1 })[0].state === 'done');
    await run();
    await app.until('the second sign-in', () => app.store.jobs.search({ limit: 2 }).filter((job) => job.state === 'done' && job.title.startsWith('Sign in')).length === 2);
    await go('Settings');
    const rules = page.locator('.sheet').filter({ has: page.getByRole('heading', { name: 'Permanent permissions' }) });
    await rules.getByText(/used 1 times/).waitFor();
    await rules.getByRole('button', { name: 'Remove' }).click();
    await rules.getByText('There are none').waitFor();
  });

  await part('a mail account is tested and a mail is sent after approval', async (t2) => {
    const mail = await mailServers(t2);
    await go('Sign-ins and mail');
    await page.getByRole('button', { name: 'New mail account' }).click();
    await dialog.getByLabel('Name', { exact: true }).fill('Office');
    await dialog.getByLabel('E-mail address').fill('me@example.test');
    await dialog.getByLabel('Name of the sender').click();
    assert.equal(await dialog.getByLabel('Server for reading (IMAP)').inputValue(), 'imap.example.test', 'usual names are proposed');
    await dialog.getByLabel('User name').fill(mail.user); await dialog.getByLabel('Password').fill(mail.pass);
    for (const label of ['Server for reading (IMAP)', 'Server for sending (SMTP)']) await dialog.getByLabel(label).fill('127.0.0.1');
    const ports = dialog.getByLabel('Port', { exact: true });
    await ports.nth(0).fill(String(mail.account.imap_port)); await ports.nth(1).fill(String(mail.account.smtp_port));
    for (const box of await dialog.getByRole('checkbox').all()) await box.uncheck();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await row('Office').getByRole('button', { name: 'Test connection' }).click();
    await page.getByText('Both servers accept the sign-in.').waitFor();

    await go('Playbooks');
    await row('Send a mail').getByRole('button', { name: 'Run' }).click();
    await dialog.getByLabel('Recipient').fill('partner@example.test'); await dialog.getByLabel('Subject').fill('Offer'); await dialog.getByLabel('Text', { exact: true }).fill('Good morning\n<b>not bold</b>');
    await dialog.getByRole('button', { name: 'Run' }).click();
    await slip.getByText('partner@example.test').first().waitFor();
    assert.equal(await slip.locator('b').count(), 0, 'content is never HTML');
    assert.equal(mail.sent.length, 0);
    await slip.getByRole('button', { name: 'Do not allow' }).click();
    await page.locator('.list > li', { hasText: 'Send a mail' }).getByText('did not work').waitFor();
    assert.equal(mail.sent.length, 0);
  });

  await part('a goal with the simulated AI becomes a playbook', async () => {
    await go('Settings');
    await page.getByLabel('API key').fill(ai.key);
    await page.getByRole('button', { name: 'Save key' }).click();
    await page.getByRole('button', { name: 'Test the key' }).click();
    await page.getByText('The key works with the chosen model.').waitFor();
    ai.state.script = [{ tool: 'write_file', input: { path: 'hello.txt', text: 'Hello' } }, { text: 'The file hello.txt is written.' }];
    await go('Work');
    await page.getByLabel('What should be done?').fill('Write hello into a file');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByText('The file hello.txt is written.').waitFor();
    await page.getByRole('link', { name: 'Write hello into a file' }).click();
    await page.locator('.step summary').first().click();
    await page.locator('.inside').getByText(/path: hello\.txt/).waitFor();
    await page.getByRole('button', { name: 'Save as playbook' }).click();
    await dialog.getByLabel('Name').fill('Hello file');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('heading', { level: 1, name: 'Hello file' }).waitFor();
    await page.getByText('You have not checked this playbook yet').waitFor();
  });

  await part('the editor: values, steps, errors at their step', async () => {
    await page.getByRole('button', { name: 'Add a value' }).click();
    await page.getByLabel('Short name').fill('who'); await page.getByLabel('Label', { exact: true }).fill('Who is greeted?');
    const first = page.locator('ol.stack > .piece').first();
    await first.getByLabel('Text', { exact: true }).fill('Hello {{who}}, {{nobody}}');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('alert').getByText(/nobody/).waitFor();
    assert.match(await first.getAttribute('class'), /bad/);
    await first.getByLabel('Text', { exact: true }).fill('Hello {{who}}');
    await first.getByLabel('File', { exact: true }).fill('hello-{{who}}.txt');
    await page.getByRole('button', { name: 'Add a step' }).click();
    const second = page.locator('ol.stack > .piece').nth(1);
    await second.getByLabel('Kind of step').selectOption('read_file');
    await second.getByLabel('File', { exact: true }).fill('hello-{{who}}.txt');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Saved.').waitFor();
    await go('Playbooks');
    await row('Hello file').getByRole('button', { name: 'Run' }).click();
    await dialog.getByLabel('Who is greeted?').fill('World');
    await dialog.getByRole('button', { name: 'Run' }).click();
    await app.until('the file', () => existsSync(join(app.config.paths.files, 'hello-World.txt')) && readFileSync(join(app.config.paths.files, 'hello-World.txt'), 'utf8') === 'Hello World');
  });

  await part('export and import', async () => {
    await go('Playbooks');
    const [file] = await Promise.all([page.waitForEvent('download'), row('Hello file').getByRole('button', { name: 'Export' }).click()]);
    assert.equal(file.suggestedFilename(), 'Hello file.json');
    const path = join(tempFolder(), 'playbook.json'); await file.saveAs(path);
    await row('Hello file').getByRole('button', { name: 'Delete' }).click();
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await row('Hello file').waitFor({ state: 'detached' });
    await page.getByLabel('Playbook file').setInputFiles(path);
    await row('Hello file').getByText('Not checked yet.').waitFor();
    await row('Hello file').getByRole('link', { name: 'Edit' }).click();
    await page.getByText('You have not checked this playbook yet').waitFor();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Saved.').waitFor();
    await page.getByText('You have not checked this playbook yet').waitFor({ state: 'hidden' });
    await go('Playbooks');
    await row('Hello file').waitFor();
    assert.equal(await page.getByText('Not checked yet.').count(), 0);
    writeFileSync(path, '[1]');
    await page.getByLabel('Playbook file').setInputFiles(path);
    await page.getByRole('alert').getByText('This file is not a playbook.').waitFor();
  });

  await part('schedules', async () => {
    await go('Schedules');
    await page.getByText('Nothing is planned.').waitFor();
    await page.getByRole('button', { name: 'New schedule' }).click();
    await dialog.getByLabel('Playbook', { exact: true }).selectOption({ label: 'Check this PC' });
    await dialog.getByLabel('When', { exact: true }).selectOption('weekdays');
    await dialog.getByLabel('Time', { exact: true }).fill('08:30');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await row('Check this PC').getByText(/Monday to Friday at 08:30\. Next: /).waitFor();
    await row('Check this PC').getByRole('button', { name: 'Pause' }).click();
    await row('Check this PC').getByText(/Paused/).waitFor();
  });

  await part('unsaved changes are not lost by a press on the menu', async () => {
    await go('Playbooks');
    await page.evaluate(() => { location.hash = '#/playbooks/new'; });
    await page.getByRole('heading', { level: 1, name: 'New playbook' }).waitFor();
    await page.getByLabel('Name', { exact: true }).first().fill('Half done');
    const asked = page.waitForEvent('dialog').then((message) => message.dismiss());
    await Promise.all([asked, page.getByRole('navigation').getByRole('link', { name: 'Work' }).click()]);
    await page.waitForFunction(() => location.hash === '#/playbooks/new');
    assert.equal(await page.getByLabel('Name', { exact: true }).first().inputValue(), 'Half done');
    page.once('dialog', (message) => message.accept());
    await go('Work');
  });

  await part('activity: search, filter, delete, log', async () => {
    await go('Activity');
    await page.getByLabel('Search').fill('hello into');
    await page.getByRole('link', { name: 'Write hello into a file' }).waitFor();
    await page.getByRole('link', { name: 'Send a mail' }).waitFor({ state: 'detached' });
    await page.getByLabel('State').selectOption('failed');
    await page.getByText('Nothing fits this search.').waitFor();
    await page.getByLabel('State').selectOption('');
    await page.getByRole('link', { name: 'Write hello into a file' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await dialog.getByRole('button', { name: 'Keep it' }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('heading', { level: 1, name: 'Activity' }).waitFor();
    await page.getByRole('link', { name: /are in the log/ }).click();
    await page.getByText('API key saved.').waitFor();
  });

  await part('stop everything and resume', async () => {
    app.play([{ tool: 'wait_for_person', input: { task: 'Wait here \u202Etxt.exe' } }]);
    await go('Work');
    await slip.getByText('Wait here [U+202E]txt.exe').first().waitFor();
    await slip.getByText(/contains invisible characters/).waitFor();
    // Events must not replace the button while someone presses it.
    const stop = await page.locator('button.stop').elementHandle();
    await stop.focus();
    const asked = page.waitForResponse((answer) => answer.url().endsWith('/state'));
    app.events.send('job', { id: app.engine.currentJobId });
    await asked;
    await page.waitForTimeout(200);
    assert.ok(await stop.evaluate((element) => element.isConnected && document.activeElement === element));
    await page.getByRole('button', { name: 'Stop everything' }).click();
    await page.getByText('Stopped. Nothing runs until you resume.').waitFor();
    await slip.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Resume' }).click();
    await page.getByText('Stopped. Nothing runs until you resume.').waitFor({ state: 'detached' });
  });

  await part('narrow windows, dark colours, and keyboard', async () => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.emulateMedia({ colorScheme: 'dark' });
    for (const name of ['Playbooks', 'Schedules', 'Activity', 'Form data', 'Sign-ins and mail', 'Settings', 'Work']) {
      await page.getByRole('button', { name: 'Menu' }).click();
      await go(name);
      await page.getByText('Loading', { exact: true }).waitFor({ state: 'detached' });
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(wide <= 0, `${name} is ${wide} px too wide`);
      const nameless = await page.evaluate(() => [...document.querySelectorAll('input:not([hidden]),select,textarea')].filter((item) => !item.labels?.length && !item.getAttribute('aria-label')).length);
      assert.equal(nameless, 0, `${name} has fields without a label`);
    }
    await page.evaluate(() => { location.hash = '#/playbooks/new'; });
    await page.getByRole('heading', { level: 1, name: 'New playbook' }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    await page.setViewportSize({ width: 1280, height: 900 });
    await go('Work');
    await page.reload();
    await page.getByRole('heading', { level: 1, name: 'Work' }).waitFor();
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Skip to the content');
  });

  await part('text and controls have enough contrast', async () => {
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      const bad = await page.evaluate(() => {
        const value = (color) => { const [r, g, b] = color.match(/[\d.]+/g).slice(0, 3).map(Number).map((part) => { const c = part / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const ground = (element) => { for (let item = element; item; item = item.parentElement) { const color = getComputedStyle(item).backgroundColor; if (!/, 0\)$|transparent/.test(color)) return color; } return 'rgb(255,255,255)'; };
        return [...document.querySelectorAll('#app *')].filter((item) => item.offsetParent && !item.disabled && [...item.childNodes].some((node) => node.nodeType === 3 && node.data.trim())).map((item) => { const [a, b] = [value(getComputedStyle(item).color), value(ground(item))].sort((x, y) => y - x); return [((a + 0.05) / (b + 0.05)).toFixed(2), item.textContent.slice(0, 40)]; }).filter(([ratio]) => ratio < 4.5);
      });
      assert.deepEqual(bad, [], colorScheme);
    }
  });

  await part('an unknown page is locked and shows no data', async () => {
    const other = await context.browser().newContext();
    const stranger = await other.newPage();
    await stranger.goto(`http://127.0.0.1:${port}/#code=wrong`);
    await stranger.getByRole('heading', { name: 'This page is not unlocked' }).waitFor();
    assert.match(await stranger.locator('main').innerText(), /start\.cmd/);
    await other.close();
  });

  await part('locking this page and ending the program', async () => {
    let ended = false; app.onShutdown = () => { ended = true; };
    await go('Settings');
    await page.getByRole('button', { name: 'End Deskhand' }).click();
    await dialog.getByRole('button', { name: 'End Deskhand' }).click();
    await page.getByText('Deskhand was ended.').waitFor();
    await app.until('the end', () => ended);
    const ends = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/events'));
    await page.getByRole('button', { name: 'Lock this page' }).click();
    await ends; // a locked page hears nothing any more
    await page.getByRole('heading', { name: 'This page is not unlocked' }).waitFor();
  });

  assert.deepEqual(errors, [], 'no errors in the page');
});

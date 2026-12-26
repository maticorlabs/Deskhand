import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { powershellPath } from '../../src/platform/helper.js';
import { testApp } from '../support/app.js';

/** The reason to skip when nobody is signed in at the screen, for example with a closed Remote Desktop connection. */
async function noDesktop(app) {
  try { await app.helper.call('window.list', {}, { timeout: 60000 }); return null; } catch (error) {
    if (error.code === 'no_desktop') return 'No interactive desktop is available here, so window steps cannot be tested.';
    throw error;
  }
}

test('programs and windows', { timeout: 110000 }, async (t) => {
  const app = await testApp(t);
  const reason = await noDesktop(app);
  if (reason) return t.skip(reason);

  // Everything below works only on this window and on Notepad windows that a step has opened.
  const title = `Deskhand test ${randomBytes(4).toString('hex')}`;
  const child = spawn(powershellPath(), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Sta', '-File', join(import.meta.dirname, '..', 'support', 'window.ps1'), '-Title', title], { windowsHide: true, stdio: 'ignore' });
  t.after(() => child.kill());
  const window = (await app.one('wait_for_window', { window: title, seconds: 40 })).output.match(/#\d+/)?.[0];
  assert.ok(window, 'the test window opened');
  const read = async () => (await app.one('read_window', { window })).output;

  await t.test('reads names, contents and states, but no password', async () => {
    const text = await read();
    assert.match(text, /Edit "Customer"/);
    assert.match(text, /\(password field\)/);
    assert.match(text, /CheckBox "Urgent" \(Off\)/);
    assert.match(text, /Button "Switched off" \(switched off\)/);
    assert.ok(!text.includes('hidden-value-123'));
  });

  await t.test('enters text, ticks a box and presses a button by name', async () => {
    assert.equal((await app.one('type_text', { window, control: 'Customer', type: 'Edit', text: 'Zoë and Co' })).state, 'done');
    assert.equal((await app.one('click_control', { window, control: 'Urgent' })).state, 'done');
    assert.equal((await app.one('click_control', { window: title, control: 'Greet' })).state, 'done');
    await app.until('the reaction of the window', async () => (await read()).includes('Hello Zoë and Co, urgent: True'));
  });

  await t.test('asks before a button with consequences and refuses password fields', async () => {
    const denied = await app.one('click_control', { window, control: 'Delete record' }, false);
    assert.equal(denied.questions[0].category, 'delete');
    assert.ok(denied.questions[0].details.some((detail) => detail.label === 'Customer' && detail.value === 'Zoë and Co'), 'the question shows what stands in the window');
    assert.ok(!JSON.stringify(denied.questions).includes('hidden-value-123'));
    assert.ok(!(await read()).includes('deleted'));
    assert.equal((await app.one('click_control', { window, control: 'Delete record' }, true)).state, 'done');
    assert.match(await read(), /deleted/);
    const secret = await app.one('type_text', { window, control: 'Secret', type: 'Edit', text: 'x' });
    assert.equal(secret.state, 'refused');
  });

  await t.test('explains unclear, missing and switched-off controls', async () => {
    assert.match((await app.one('click_control', { window, control: 'Apply' })).error, /Several controls fit "Apply"/);
    assert.match((await app.one('click_control', { window, control: 'Missing' })).error, /no control named "Missing"/);
    assert.match((await app.one('click_control', { window, control: 'Switched off' })).error, /switched off/);
    assert.match((await app.one('read_window', { window: `${title} other` })).error, /no open window/);
  });

  await t.test('a dialog that opens does not block, and can be answered', async () => {
    assert.equal((await app.one('click_control', { window, control: 'Details' })).state, 'done');
    const dialog = (await app.one('wait_for_window', { window: `${title} details`, seconds: 10 })).output.match(/#\d+/)[0];
    const ok = await app.one('click_control', { window: dialog, control: 'OK', type: 'Button' }, true);
    assert.equal(ok.state, 'done', ok.error);
    assert.equal(ok.questions[0].category, 'change', 'OK is asked for because it can confirm anything');
  });

  await t.test('presses keys only when the window is really in front', async () => {
    const step = await app.one('send_keys', { window, keys: ['F7'] }, true);
    if (step.state === 'done') await app.until('the key', async () => (await read()).includes('F7 pressed'));
    else {
      assert.match(step.error, /could not be brought to the front|while the PC is locked/);
      assert.ok(!(await read()).includes('F7 pressed'));
    }
    assert.match((await app.one('send_keys', { window, keys: ['Win+R'] })).error, /not a key/);
  });

  await t.test('in steps of Claude a menu opens freely, but its entries with an unknown effect ask', async () => {
    const { job } = app.engine.openSession({ title: 'Menu' });
    const step = (input) => app.engine.sessionStep(job.id, { tool: 'click_control', input: { window, ...input }, literal: true });
    try {
      const { controls } = await app.helper.call('window.read', { handle: Number(window.slice(1)) });
      const how = (name) => controls.find((item) => item.type === 'MenuItem' && item.name === name)?.how;
      assert.deepEqual([how('Tools'), how('Transmogrify')], ['expand', 'invoke']);
      const opened = await step({ control: 'Tools', type: 'MenuItem' });
      if (opened.state !== 'done') assert.match(opened.error, /only while its window is in front/, 'a click with the mouse could hit another window');
      assert.equal(app.store.approvals.forJob(job.id).length, 0, 'opening a menu needs no question');
      const work = step({ control: 'Transmogrify', type: 'MenuItem' });
      const question = await app.question();
      assert.equal(question.details[0].value, 'MenuItem "Transmogrify"');
      app.approvals.decide(question.id, { approve: false });
      assert.equal((await work).state, 'denied');
      const text = JSON.stringify(await app.helper.call('window.read', { handle: Number(window.slice(1)) }));
      assert.ok(!text.includes('transmogrified'));
      await assert.rejects(app.helper.call('window.click', { handle: Number(window.slice(1)), id: controls.find((item) => item.name === 'Transmogrify').id, quiet: true }), /nothing was pressed/);
    } finally { await app.engine.closeSession(job.id, 'End'); }
  });

  await t.test('takes a picture and closes the window after approval', async () => {
    const picture = await app.one('window_picture', { window });
    assert.equal(picture.state, 'done', picture.error);
    const bytes = readFileSync(join(app.config.paths.pictures, picture.picture));
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
    assert.equal((await app.one('close_window', { window }, true)).output, 'Closed.');
    assert.match((await app.one('read_window', { window })).error, /no open window/);
  });

  await t.test('Notepad shows the text and saves the file', async (t2) => {
    const known = new Set((await app.helper.call('window.list')).windows.map((entry) => entry.pid));
    const end = async (step) => {
      const handle = Number(/#(\d+)/.exec(step.output)?.[1]);
      const entry = (await app.helper.call('window.list')).windows.find((item) => item.handle === handle);
      if (entry && !known.has(entry.pid) && entry.process.toLowerCase() === 'notepad') process.kill(entry.pid);
    };
    const name = `note-${randomBytes(4).toString('hex')}.txt`;
    const text = 'First line\nSecond line with ü and "quotes"';
    const saved = await app.one('write_notepad', { text, path: name });
    t2.after(() => end(saved));
    assert.equal(saved.state, 'done', saved.error);
    assert.equal(readFileSync(join(app.config.paths.files, name), 'utf8'), text);
    const plain = await app.one('write_notepad', { text });
    t2.after(() => end(plain));
    assert.equal(plain.state, 'done', plain.error);
    assert.match((await app.one('read_window', { window: /#\d+/.exec(plain.output)[0] })).output, /Second line with ü/);
    assert.ok(existsSync(join(app.config.paths.files, name)));
  });

  await t.test('in steps of Claude the dialogs of Notepad ask first, also through its main window', async (t2) => {
    const before = new Set((await app.helper.call('window.list')).windows.map((entry) => entry.pid));
    const { job } = app.engine.openSession({ title: 'Claude' });
    const step = (tool, input) => app.engine.sessionStep(job.id, { tool, input, literal: true });
    const denied = async (tool, input) => {
      const work = step(tool, input);
      const question = await Promise.race([app.question(), work.then((done) => { throw new Error(`${tool} asked nothing: ${done.state} ${done.error ?? done.output}`); })]);
      app.approvals.decide(question.id, { approve: false });
      assert.equal((await work).state, 'denied');
      return question;
    };
    t2.after(() => app.engine.closeSession(job.id, 'End'));
    const opened = await step('write_notepad', { text: 'draft', path: `draft-${randomBytes(4).toString('hex')}.txt` });
    assert.equal(opened.state, 'done', opened.error);
    const number = /#\d+/.exec(opened.output)[0];
    const own = (await app.helper.call('window.list')).windows.find((entry) => `#${entry.handle}` === number);
    t2.after(() => { if (!before.has(own.pid)) process.kill(own.pid); });

    // The command "Open..." of this Notepad, without moving the focus of the person.
    await promisify(execFile)(powershellPath(), ['-NoProfile', '-Command', `Add-Type -Namespace Test -Name Native -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr first, IntPtr second);'; $null = [Test.Native]::PostMessage([IntPtr]${own.handle}, 0x111, [IntPtr]2, [IntPtr]::Zero)`], { windowsHide: true });
    const field = await app.until('the dialog', async () => (await app.helper.call('window.read', { handle: own.handle })).controls.find((item) => item.dialog && item.type === 'Edit' && /name/i.test(item.name)));
    const question = await denied('type_text', { window: number, control: field.name, type: 'Edit', text: 'C:\\private.txt' });
    assert.equal(question.details[0].value, 'C:\\private.txt');
    assert.equal(question.rule_key, null);
    // Closing the dialog and writing in the document itself need no question.
    const closed = await step('click_control', { window: number, control: 'Cancel', type: 'Button' });
    assert.equal(closed.state, 'done', closed.error);
    const document = await app.until('the document', async () => {
      const { controls } = await app.helper.call('window.read', { handle: own.handle });
      return !controls.some((item) => item.dialog) && controls.find((item) => ['Edit', 'Document'].includes(item.type));
    });
    const written = await step('type_text', { window: number, control: document.key, type: document.type, text: 'draft two' });
    assert.equal(written.state, 'done', written.error);
  });

  return undefined;
});

test('starting programs', async (t) => {
  const app = await testApp(t);
  const reason = await noDesktop(app);
  if (reason) return t.skip(reason);
  const asked = await app.one('start_program', { program: 'powershell' }, false);
  assert.equal(asked.state, 'denied');
  assert.match(asked.questions[0].details[0].value, /powershell\.exe$/i);
  assert.match((await app.one('start_program', { program: 'no-such-program-77' })).error, /not in the Start menu/);
  assert.match((await app.one('start_program', { program: 'notepad', file: '..\\x.txt' })).error, /outside the allowed folders/);
  return undefined;
});

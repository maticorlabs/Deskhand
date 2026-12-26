import test from 'node:test';
import assert from 'node:assert/strict';
import { inDialog, isHarmlessKey, reachesFiles, refusedWindow, translateKey } from '../../src/policy/windows.js';
import { judgePress, pickControl } from '../../src/tools/windows.js';

test('windows that would go around a protection are refused', () => {
  const window = (process, className = 'x') => ({ process, class: className, title: 't' });
  for (const refused of [window('msedge'), window('Chrome'), window('cmd', 'ConsoleWindowClass'), window('python', 'ConsoleWindowClass'), window('WindowsTerminal'),
    window('explorer', '#32770'), window('consent'), window('claude'), window('regedit'), window('')]) assert.ok(refusedWindow(refused), JSON.stringify(refused));
  for (const fine of [window('notepad', 'Notepad'), window('explorer', 'CabinetWClass'), window('EXCEL', 'XLMAIN')]) assert.equal(refusedWindow(fine), null);
});

test('dialogs and entries with file names reach files', () => {
  const main = { class: 'Notepad' }; const dialog = { class: '#32770' };
  const control = (name, more = {}) => ({ type: 'Button', name, ...more });
  assert.ok(inDialog(dialog, control('x')) && inDialog(main, control('x', { dialog: true })) && !inDialog(main, control('x')));
  for (const [window, item] of [[dialog, control('&Open')], [main, control('Open', { dialog: true })], [main, control('1 Report.docx', { type: 'MenuItem' })], [main, control('2 C:\\private\\notes', { type: 'MenuItem' })]]) assert.ok(reachesFiles(window, item), item.name);
  for (const [window, item] of [[dialog, control('&Cancel')], [main, control('Open...', { type: 'MenuItem' })], [main, control('Word Wrap', { type: 'MenuItem' })]]) assert.ok(!reachesFiles(window, item), item.name);
});

test('a menu entry with an unknown effect asks in steps of Claude, opening a menu does not', () => {
  const window = { class: 'Main' };
  const press = (type, name, how, careful = true) => judgePress({ window, control: { type, name, how } }, { careful });
  for (const free of [press('MenuItem', 'Tools', 'expand'), press('TabItem', 'Overview', 'select'), press('ListItem', 'Room 12', 'select'), press('ComboBox', 'Country', 'expand')]) assert.deepEqual([free.level, free.quiet], ['allow', true]);
  for (const item of [['MenuItem', 'Frobnicate', 'invoke'], ['MenuItem', 'Synchronise', undefined], ['MenuItem', 'Save', 'invoke'], ['ListItem', 'Room 12', 'invoke'], ['TabItem', 'Overview', 'toggle'], ['Button', 'Tools', 'expand']]) assert.equal(press(...item).level, 'ask', item.join(' '));
  assert.equal(press('MenuItem', 'Delete', 'expand').level, 'ask', 'words of consequence count also for a menu');
  assert.deepEqual([press('MenuItem', 'Copy', 'invoke').level, press('MenuItem', 'Copy', 'invoke').quiet], ['allow', false], 'known as harmless');
  assert.equal(press('MenuItem', 'Frobnicate', 'invoke', false).level, 'allow', 'an own playbook was written by the person');
});

test('keys are translated and cannot smuggle in other keys', () => {
  assert.equal(translateKey('Ctrl+Shift+S'), '^+s');
  assert.equal(translateKey('enter'), '{ENTER}');
  assert.equal(translateKey('Alt+F4'), '%{F4}');
  for (const wrong of ['hello', 'Win+R', 'Ctrl', 'a', '{ENTER}', 'Ctrl+(', '^c', 'constructor', 'Ctrl+Ctrl+a', '']) assert.equal(translateKey(wrong), null, wrong);
  assert.ok(isHarmlessKey('Shift + Tab') && isHarmlessKey('Down') && isHarmlessKey('Ctrl+C'));
  for (const key of ['Enter', 'Space', 'Delete', 'Ctrl+S', 'Alt+F4', 'F5', 'Ctrl+V']) assert.ok(!isHarmlessKey(key), key);
});

test('a control is picked only when it is clear which one is meant', () => {
  const item = (type, name, more = {}) => ({ type, name, key: '', enabled: true, hidden: false, ...more });
  const controls = [item('Button', '&Save'), item('Button', 'Save as'), item('Edit', 'Name', { key: 'txtName' }), item('Text', 'Name'), item('Button', 'Apply'), item('Button', 'Apply'), item('Button', 'Old', { enabled: false }), item('Button', 'Old')];
  assert.equal(pickControl(controls, { control: 'save' }).name, '&Save');
  assert.equal(pickControl(controls, { control: 'txtName' }).type, 'Edit');
  assert.equal(pickControl([item('Button', 'Save as...')], { control: 'save as' }).name, 'Save as...');
  assert.throws(() => pickControl([item('Button', "Don't save"), item('Button', 'Cancel')], { control: 'Save' }), /no control named "Save"/);
  assert.equal(pickControl(controls, { control: 'Name', type: 'edit' }).type, 'Edit');
  assert.equal(pickControl(controls, { control: 'Old' }).enabled, true);
  assert.equal(pickControl(controls, { control: 'Apply', position: 2 }), controls[5]);
  assert.throws(() => pickControl(controls, { control: 'Apply' }), /Several controls fit "Apply":\n- Button "Apply"/);
  assert.throws(() => pickControl(controls, { control: 'Send' }), /no control named "Send"/);
  assert.throws(() => pickControl(controls, { control: 'Apply', position: 3 }), /only 2/);
});

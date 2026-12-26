import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { NeedsApproval } from '../core/executor.js';
import { StepError } from '../errors.js';
import { childEnvironment } from '../platform/process.js';
import { judgeLabel } from '../policy/actions.js';
import { findProgram } from '../policy/commands.js';
import { HARMLESS_PROGRAMS, WRITING_PROGRAMS, inDialog, isHarmlessKey, reachesFiles, refusedWindow, translateKey } from '../policy/windows.js';
import { assessWrite, writeText } from './files.js';

const windowField = { type: 'string', minLength: 1, maxLength: 300, description: 'Title of the window or a part of it, or its number such as "#12345" from list_windows.' };
const controlField = { type: 'string', minLength: 1, maxLength: 300, description: 'Name of the control as read_window shows it.' };
const typeField = { type: 'string', maxLength: 40, description: 'Kind of control if the name is not unique, for example Button, Edit, CheckBox, TabItem.' };
const positionField = { type: 'integer', minimum: 1, maximum: 500, description: 'Which one, counted from 1, if several have the same name and kind.' };
const PLAIN = new Set(['TabItem', 'ListItem', 'TreeItem', 'DataItem', 'MenuItem', 'ComboBox', 'Header', 'HeaderItem']);
/** The press only shows or selects something, such as a tab or a menu that opens a further menu. The last entry of a menu can do anything. */
export const onlyMoves = ({ type, how }) => PLAIN.has(type) && ['expand', 'select'].includes(how);
const DOCUMENTS = new Set(['.txt', '.csv', '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.log', '.md']);

const same = (a, b) => a.toLowerCase().replace(/&(?=\w)/g, '').trim() === b.toLowerCase().trim();
const listed = (items, show) => items.slice(0, 12).map((item) => `- ${show(item)}`).join('\n');
const windows = async (ctx) => (await ctx.helper.call('window.list', {}, { signal: ctx.signal })).windows;
const describe = (window) => `#${window.handle} "${window.title}" (${window.process || 'unknown program'})`;

/** Finds exactly one window by number, title or part of the title. */
export async function findWindow(ref, ctx) {
  const all = await windows(ctx);
  const number = /^#(\d+)$/.exec(ref.trim());
  let found = number ? all.filter((window) => window.handle === Number(number[1])) : all.filter((window) => same(window.title, ref));
  if (!found.length && !number) found = all.filter((window) => window.title.toLowerCase().includes(ref.trim().toLowerCase()));
  if (!found.length) throw new StepError(`There is no open window "${ref}".`, 'Use "List windows" to see what is open.');
  if (found.length > 1) throw new StepError(`Several windows fit "${ref}":\n${listed(found, describe)}`, 'Use the number of the window.');
  const refused = refusedWindow(found[0]);
  if (refused) throw new StepError(refused.reason, refused.hint);
  return found[0];
}

const readControls = async (window, ctx) => (await ctx.helper.call('window.read', { handle: window.handle }, { signal: ctx.signal, timeout: 45000 })).controls;

const beginsWith = (name, wanted) => name.toLowerCase().replace(/&(?=\w)/g, '').trim().startsWith(wanted.toLowerCase().trim());

/** Finds exactly one control. An exact name wins over the beginning of a name. A part in the middle does not count: "Save" is not "Don't save". */
export function pickControl(controls, { control, type, position }) {
  const usable = controls.filter((item) => !type || item.type.toLowerCase() === type.toLowerCase());
  let found = usable.filter((item) => same(item.name, control) || (item.key && item.key === control));
  if (!found.length) found = usable.filter((item) => beginsWith(item.name, control));
  if (!found.length) throw new StepError(`There is no control named "${control}" in this window.`, `Controls with a name: ${[...new Set(controls.map((item) => item.name).filter(Boolean))].slice(0, 15).join(', ')}`);
  if (position) {
    if (!found[position - 1]) throw new StepError(`There are only ${found.length} controls named "${control}".`);
    return found[position - 1];
  }
  const enabled = found.filter((item) => item.enabled && !item.hidden);
  if (enabled.length === 1) return enabled[0];
  if (found.length > 1) throw new StepError(`Several controls fit "${control}":\n${listed(found, (item) => `${item.type} "${item.name}"${item.enabled ? '' : ' (switched off)'}`)}`, 'Give the kind of control or its position.');
  return found[0];
}

/** Finds window and control; the result is what the approval shows and what is compared before the effect. */
async function target(input, ctx) {
  const window = await findWindow(input.window, ctx);
  const controls = await readControls(window, ctx);
  const control = pickControl(controls, input);
  return { window, control, controls, facts: [window.handle, window.title, control.type, control.name] };
}

/** What stands in the fields of a window: a button such as "Send" acts on it. */
const contentsOf = (controls) => controls.filter((item) => ['Edit', 'Document', 'ComboBox'].includes(item.type) && item.value && !item.password && !item.hidden).map((item) => ({ label: oneLine(item.name, 60) || item.key || 'Field', value: item.value }));

/** Judges the press on a control. `quiet` tells the helper that the control must only show or select something. */
export function judgePress({ window, control }, ctx) {
  const plain = ctx.careful ? onlyMoves(control) : PLAIN.has(control.type);
  const judgement = judgeLabel(control.name, { careful: ctx.careful, plain });
  if (!ctx.careful || judgement.level !== 'allow') return judgement;
  if (reachesFiles(window, control)) return { level: 'ask', category: 'change', title: 'Press this?', reason: 'It can open or save files outside the allowed folders.', permanent: false };
  return { ...judgement, quiet: judgeLabel(control.name, { careful: true }).level !== 'allow' };
}

/** The judgement with everything that the question shows. */
function questionFor({ window, control, controls, facts }, ctx) {
  const contents = contentsOf(controls);
  const judgement = judgePress({ window, control }, ctx);
  return { ...judgement, facts: [...facts, contents], details: [{ label: 'Control', value: `${control.type} "${control.name}"` }, { label: 'Window', value: window.title }, { label: 'Program', value: window.path || window.process },
    ...contents.slice(0, 15).map(({ label, value }) => ({ label, value: value.length > 20_000 ? `${value.slice(0, 20_000)}\n(${value.length - 20_000} more characters)` : value, ...(value.length > 120 ? { kind: 'long' } : {}) }))],
    ...(contents.length > 15 ? { warnings: [`The window has ${contents.length - 15} more filled fields that are not shown here.`] } : {}),
    ruleKey: judgement.permanent ? `click:${programOf(window)}|${control.type}|${control.name.toLowerCase()}` : null };
}

function textQuestion(input, { window, control, facts }, ctx) {
  if (control.password) return { level: 'refuse', category: 'change', reason: 'Deskhand does not type into password fields of programs.', hint: 'Let the person enter it.' };
  const dialog = inDialog(window, control);
  const document = !dialog && ['Edit', 'Document'].includes(control.type) && WRITING_PROGRAMS.has(window.process.toLowerCase());
  if (!ctx.careful || document) return allow;
  return { level: 'ask', category: 'change', title: 'Enter this text?', reason: dialog ? 'Dialogs can open and save files outside the allowed folders.' : `${ctx.chooser ?? 'Claude'} chose this step.`, facts,
    details: [{ label: 'Text', value: input.text, kind: 'long' }, { label: 'Field', value: control.name }, { label: 'Window', value: window.title }], ruleKey: dialog ? null : `type:${programOf(window)}|${control.name.toLowerCase()}` };
}

function mustMatch(ctx, facts) {
  if (ctx.grant && JSON.stringify(ctx.grant.facts) !== JSON.stringify(facts)) throw new StepError('The window changed since the approval, so nothing was done.', 'Run the step again.');
}

const oneLine = (text, limit = 200) => { const line = text.replace(/\s+/g, ' ').trim(); return line.length > limit ? `${line.slice(0, limit)}...` : line; };
const programOf = (window) => (window.path || window.process).toLowerCase();

/** Starts a program that stays open after the step and after Deskhand. */
function launch(file, args, cwd) {
  return new Promise((done, failed) => {
    const child = spawn(file, args, { cwd, detached: true, stdio: 'ignore', shell: false, env: childEnvironment() });
    child.once('error', (error) => failed(new StepError(`The program could not be started: ${error.message}`)));
    child.once('spawn', () => { child.unref(); done(child.pid); });
  });
}

/** Waits until a window appears that was not there before. */
async function newWindow(before, fits, ctx, seconds = 15) {
  const known = new Set(before.map((window) => window.handle));
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(200, undefined, { signal: ctx.signal })) {
    const now = await windows(ctx);
    const found = now.find((window) => !known.has(window.handle) && fits(window)) ?? now.find((window) => fits(window, true));
    if (found) return found;
  }
  return null;
}

/** What a program name means: a program file, or an entry of the Start menu. */
async function resolveProgram(name, ctx) {
  try { return { file: findProgram(name), args: [] }; } catch (error) {
    if (/[\\/:]/.test(name)) throw error;
    const { apps } = await ctx.helper.call('window.apps', {}, { signal: ctx.signal, timeout: 45000 });
    const found = apps.filter((app) => same(app.name, name));
    const fits = found.length ? found : apps.filter((app) => app.name.toLowerCase().includes(name.toLowerCase()));
    if (!fits.length) throw new StepError(`The program "${name}" was not found, also not in the Start menu.`, 'Give the full path of the .exe file.');
    if (fits.length > 1) throw new StepError(`Several programs fit "${name}":\n${listed(fits, (app) => app.name)}`, 'Use the complete name.');
    if (/^https?:/i.test(fits[0].id)) throw new StepError(`"${fits[0].name}" is a web page.`, 'Use the browser steps.');
    return { file: join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), args: [`shell:AppsFolder\\${fits[0].id}`], label: fits[0].name };
  }
}

const allow = { level: 'allow', category: 'change' };

export const windowTools = [
  {
    name: 'list_windows', group: 'Programs', title: 'List windows', description: 'Lists the open windows with number, title and program.',
    schema: { type: 'object', properties: {} },
    assess: () => ({ level: 'allow', category: 'read' }),
    async run(input, ctx) {
      const all = await windows(ctx);
      return { text: all.map((window) => `${describe(window)}${window.front ? ' - in front' : ''}`).join('\n') || 'No window is open.', foreign: 'window titles' };
    },
  },
  {
    name: 'start_program', group: 'Programs', title: 'Start a program',
    description: 'Starts a desktop program by its name in the Start menu, program name or full path, optionally with a file from the allowed folders, and waits for its window. Returns the window number.',
    schema: {
      type: 'object', required: ['program'],
      properties: {
        program: { type: 'string', minLength: 1, maxLength: 260, description: 'For example "notepad", "Excel" or a full path.' },
        file: { type: 'string', maxLength: 260, description: 'A file inside the allowed folders to open with it.' },
      },
    },
    sentence: (input) => `Start ${input.program}${input.file ? ` with ${input.file}` : ''}`,
    async assess(input, ctx) {
      const { file, args, label } = await resolveProgram(input.program, ctx);
      const document = input.file ? ctx.allowedPath(input.file) : null;
      if (document && !existsSync(document)) throw new StepError(`The file "${document}" does not exist.`);
      const name = basename(file).replace(/\.exe$/i, '').toLowerCase();
      const windowsFolder = `${(process.env.SystemRoot || 'C:\\Windows').toLowerCase()}\\`;
      if (!args.length && HARMLESS_PROGRAMS.has(name) && file.toLowerCase().startsWith(windowsFolder) && (!document || DOCUMENTS.has(extname(document).toLowerCase()))) return allow;
      return {
        level: 'ask', category: 'start', title: 'Start this program?', reason: 'Deskhand starts only a few simple Windows programs without a question.', facts: [file, args],
        details: [{ label: 'Program', value: label ?? file }, ...(document ? [{ label: 'File', value: document }] : [])],
        ruleKey: `start:${file.toLowerCase()}|${args.join(' ')}|${document?.toLowerCase() ?? ''}`,
      };
    },
    async run(input, ctx) {
      const { file, args } = await resolveProgram(input.program, ctx);
      mustMatch(ctx, [file, args]);
      const document = input.file ? ctx.allowedPath(input.file) : null;
      const before = await windows(ctx);
      const pid = await launch(file, [...args, ...(document ? [document] : [])], ctx.config.paths.files);
      const window = await newWindow(before, (candidate, old) => !old && (candidate.pid === pid || !before.some((known) => known.pid === candidate.pid)), ctx);
      if (!window) return { text: 'The program was started, but no new window has appeared yet.', value: '' };
      return { text: `Started. Window: ${describe(window)}`, value: `#${window.handle}`, foreign: 'window title' };
    },
  },
  {
    name: 'wait_for_window', group: 'Programs', title: 'Wait for a window', description: 'Waits until a window with this title is open and returns its number.',
    schema: { type: 'object', required: ['window'], properties: { window: windowField, seconds: { type: 'integer', minimum: 1, maximum: 300, default: 30 } } },
    sentence: (input) => `Wait for the window "${input.window}"`,
    assess: () => ({ level: 'allow', category: 'read' }),
    async run(input, ctx) {
      for (const end = Date.now() + input.seconds * 1000; ;) {
        const found = (await windows(ctx)).filter((window) => window.title.toLowerCase().includes(input.window.toLowerCase()));
        if (found.length) return { text: `Open: ${listed(found, describe)}`, value: `#${found[0].handle}`, foreign: 'window titles' };
        if (Date.now() > end) throw new StepError(`No window "${input.window}" appeared within ${input.seconds} seconds.`);
        await pause(300, undefined, { signal: ctx.signal });
      }
    },
  },
  {
    name: 'read_window', group: 'Programs', title: 'Read a window', description: 'Reads the controls of a window: kind, name, content and state. Password fields are never read.',
    schema: { type: 'object', required: ['window'], properties: { window: windowField } },
    sentence: (input) => `Read the window "${input.window}"`,
    assess: () => ({ level: 'allow', category: 'read' }),
    async run(input, ctx) {
      const window = await findWindow(input.window, ctx);
      const controls = (await readControls(window, ctx)).filter((item) => (item.name || item.value || item.password || ['Edit', 'Button', 'CheckBox', 'ComboBox'].includes(item.type)) && !item.hidden);
      const lines = controls.map((item) => `${item.type} "${oneLine(item.name)}"${item.key && !item.name ? ` [${item.key}]` : ''}${item.password ? ' (password field)' : ''}${item.value ? ` = "${item.value.slice(0, 4000)}"` : ''}${item.state ? ` (${item.state})` : ''}${item.enabled ? '' : ' (switched off)'}`);
      return { text: `${describe(window)}\n${lines.join('\n') || 'This window shows no controls that can be read.'}`, value: controls.find((item) => item.value)?.value ?? lines.join('\n'), foreign: `window ${window.process}` };
    },
  },
  {
    name: 'click_control', group: 'Programs', title: 'Press a control', description: 'Presses a button, tab, tick box, list or menu entry of a window by its name. Controls that send, delete, pay and so on are shown to the person first.',
    schema: { type: 'object', required: ['window', 'control'], properties: { window: windowField, control: controlField, type: typeField, position: positionField } },
    sentence: (input) => `Press "${input.control}" in ${input.window}`,
    assess: async (input, ctx) => questionFor(await target(input, ctx), ctx),
    async run(input, ctx) {
      const found = await target(input, ctx);
      const { window, control, controls, facts } = found;
      mustMatch(ctx, [...facts, contentsOf(controls)]);
      // Without a question the window may have changed since the judgement, so the control of this moment counts.
      const judgement = ctx.grant ? null : questionFor(found, ctx);
      if (judgement && judgement.level !== 'allow') throw new NeedsApproval(judgement);
      const { answered } = await ctx.helper.call('window.click', { handle: window.handle, id: control.id, quiet: judgement?.quiet === true }, { signal: ctx.signal });
      return { text: `Pressed ${control.type} "${control.name}".${answered ? '' : ' The program is still busy or shows a dialog.'}`, foreign: 'control name' };
    },
  },
  {
    name: 'type_text', group: 'Programs', title: 'Enter text in a window', description: 'Puts text into a text field of a window. It replaces the present content. Not for passwords.',
    schema: { type: 'object', required: ['window', 'control', 'text'], properties: { window: windowField, control: controlField, text: { type: 'string', maxLength: 100000 }, type: typeField, position: positionField } },
    sentence: (input) => `Enter text into "${input.control}"`,
    assess: async (input, ctx) => textQuestion(input, await target(input, ctx), ctx),
    async run(input, ctx) {
      const found = await target(input, ctx);
      const { window, control, facts } = found;
      mustMatch(ctx, facts);
      const judgement = ctx.grant ? null : textQuestion(input, found, ctx);
      if (judgement && judgement.level !== 'allow') throw new NeedsApproval(judgement);
      const { value } = await ctx.helper.call('window.type', { handle: window.handle, id: control.id, text: input.text }, { signal: ctx.signal });
      const plain = (text) => text.replace(/\r\n?/g, '\n').trimEnd();
      if (plain(value) !== plain(input.text)) throw new StepError('The program changed or shortened the text.', `The field now contains: ${oneLine(value)}`);
      return { text: `Entered ${input.text.length} characters into "${control.name}".` };
    },
  },
  {
    name: 'send_keys', group: 'Programs', title: 'Press keys', description: 'Presses keys in a window, for example ["Ctrl+S"] or ["Tab","Enter"]. Use click_control and type_text whenever possible.',
    schema: { type: 'object', required: ['window', 'keys'], properties: { window: windowField, keys: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string', minLength: 1, maxLength: 30 }, description: 'Enter, Tab, Esc, Space, arrows, F1 to F12, or a letter with Ctrl, Alt or Shift.' } } },
    sentence: (input) => `Press ${input.keys.join(', ')} in ${input.window}`,
    async assess(input, ctx) {
      const wrong = input.keys.find((key) => !translateKey(key));
      if (wrong) throw new StepError(`"${wrong}" is not a key that can be pressed.`, 'Examples: Enter, Tab, Esc, F5, Ctrl+S, Alt+F4. For text use "Enter text in a window".');
      const window = await findWindow(input.window, ctx);
      if (input.keys.every(isHarmlessKey)) return allow;
      return { level: 'ask', category: 'change', title: 'Press these keys?', reason: 'Keys act on whatever is selected in the window.', facts: [window.handle, window.title],
        details: [{ label: 'Keys', value: input.keys.join(', ') }, { label: 'Window', value: window.title }], ruleKey: `keys:${programOf(window)}|${input.keys.join(',').toLowerCase()}` };
    },
    async run(input, ctx) {
      const window = await findWindow(input.window, ctx);
      mustMatch(ctx, [window.handle, window.title]);
      await ctx.helper.call('window.keys', { handle: window.handle, keys: input.keys.map(translateKey) }, { signal: ctx.signal });
      return { text: `Pressed ${input.keys.join(', ')}.` };
    },
  },
  {
    name: 'close_window', group: 'Programs', title: 'Close a window', description: 'Closes a window like the X in its corner. The program may ask whether to save.',
    schema: { type: 'object', required: ['window'], properties: { window: windowField } },
    sentence: (input) => `Close ${input.window}`,
    async assess(input, ctx) {
      const window = await findWindow(input.window, ctx);
      return { level: 'ask', category: 'change', title: 'Close this window?', reason: 'Work that is not saved can be lost.', facts: [window.handle, window.title],
        details: [{ label: 'Window', value: window.title }, { label: 'Program', value: window.path || window.process }], ruleKey: `close:${programOf(window)}` };
    },
    async run(input, ctx) {
      const window = await findWindow(input.window, ctx);
      mustMatch(ctx, [window.handle, window.title]);
      await ctx.helper.call('window.close', { handle: window.handle }, { signal: ctx.signal });
      for (let i = 0; i < 15; i++) {
        if (!(await windows(ctx)).some((other) => other.handle === window.handle)) return { text: 'Closed.' };
        await pause(200, undefined, { signal: ctx.signal });
      }
      return { text: 'The window is still open. The program probably asks something; read the window to see it.' };
    },
  },
  {
    name: 'window_picture', group: 'Programs', title: 'Take a picture of a window', description: 'Takes a picture of one window, also when others cover it.',
    schema: { type: 'object', required: ['window'], properties: { window: windowField } },
    sentence: (input) => `Take a picture of ${input.window}`,
    assess: () => ({ level: 'allow', category: 'read' }),
    async run(input, ctx) {
      const window = await findWindow(input.window, ctx);
      const { png } = await ctx.helper.call('window.picture', { handle: window.handle }, { signal: ctx.signal });
      const name = ctx.pictureName();
      writeFileSync(join(ctx.config.paths.pictures, name), Buffer.from(png, 'base64'));
      return { text: `Picture of "${window.title}".`, picture: name, image: { type: 'image/png', data: png }, foreign: 'picture of a window' };
    },
  },
  {
    name: 'write_notepad', group: 'Programs', title: 'Write in Notepad',
    description: 'Opens Notepad with a text. With a path the text is also saved as a file in the allowed folders; replacing a file needs approval.',
    schema: {
      type: 'object', required: ['text'],
      properties: { text: { type: 'string', maxLength: 100000 }, path: { type: 'string', maxLength: 260, description: 'File to save, for example note.txt.' }, mode: { type: 'string', enum: ['create', 'append', 'replace'], default: 'create' } },
    },
    sentence: (input) => (input.path ? `Write ${input.path} in Notepad` : 'Write in Notepad'),
    assess: (input, ctx) => (input.path ? assessWrite(input, ctx) : allow),
    async run(input, ctx) {
      const isNotepad = (window) => window.process.toLowerCase() === 'notepad';
      const file = input.path ? writeText(input, ctx) : null;
      const before = await windows(ctx);
      await launch(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe'), file ? [file] : [], ctx.config.paths.files);
      const window = await newWindow(before, (candidate, old) => isNotepad(candidate) && (!old || (file && candidate.title.toLowerCase().includes(basename(file).toLowerCase()))), ctx);
      if (!window) throw new StepError(`Notepad did not open.${file ? ` The text is saved in ${file}.` : ''}`);
      const editor = (list) => list.find((item) => ['Edit', 'Document'].includes(item.type) && item.value !== undefined);
      let field;
      for (let i = 0; i < 20 && !field; i++) {
        field = editor(await readControls(window, ctx));
        if (!field) await pause(150, undefined, { signal: ctx.signal });
      }
      if (!field) throw new StepError('The text area of Notepad was not found.');
      if (!file) await ctx.helper.call('window.type', { handle: window.handle, id: field.id, text: input.text.replace(/\r?\n/g, '\r\n') }, { signal: ctx.signal });
      const plain = (text) => text.replace(/\r\n?/g, '\n').trimEnd();
      const wanted = plain(file ? readFileSync(file, 'utf8') : input.text);
      const shown = editor(await readControls(window, ctx))?.value ?? '';
      if (plain(shown) !== wanted && (!file || statSync(file).size < 100000)) throw new StepError('Notepad does not show the text as expected.');
      return { text: `Notepad shows the text${file ? `, saved as ${file}` : ''}. Window #${window.handle}`, value: `#${window.handle}` };
    },
  },
];

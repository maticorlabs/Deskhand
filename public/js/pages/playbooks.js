import { get, post, put, remove } from '../api.js';
import { area, busy, button, checkbox, field, h, input, newId, replace, select } from '../dom.js';
import { confirm, dialog, download, load, notice, showError, valueFields } from '../parts.js';

const PARAM_TYPES = [['text', 'Text'], ['long', 'Long text'], ['number', 'Number'], ['date', 'Date'], ['choice', 'Choice']];
const NAMES = { path: 'File', from: 'From', to: 'To', script: 'Command', args: 'Arguments, one per line', cc: 'Copy', bcc: 'Hidden copy', uid: 'Number of the mail', save_as: 'Save as' };
const nice = (key) => NAMES[key] ?? key.replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());

/** Asks for the values and starts the playbook. */
export async function runPlaybook(playbook) {
  if (!playbook.params.length) { await post(`/playbooks/${playbook.id}/run`, { values: {} }); location.hash = '#/work'; return; }
  await dialog(playbook.name, (close) => {
    const values = valueFields(playbook.params); const problem = h('div'); const start = h('button', { type: 'submit', class: 'main' }, 'Run');
    return h('form', { onsubmit: (event) => { event.preventDefault(); busy(start, async () => { await post(`/playbooks/${playbook.id}/run`, { values: values.read() }); close(); location.hash = '#/work'; }, (error) => showError(error, values.fields, problem)); } },
      playbook.description ? h('p', { class: 'quiet' }, playbook.description) : null, values.elements, problem, h('div', { class: 'row end' }, button('Cancel', () => close()), start));
  });
}

export function playbooksPage(main) {
  const place = h('div', { class: 'stack' }); const problem = h('div');
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, 'aria-label': 'Playbook file' });
  const failed = (error) => replace(problem, notice(error.message, true));
  file.addEventListener('change', async () => {
    replace(problem);
    try {
      let data; try { data = JSON.parse(await file.files[0].text()); } catch { throw new Error('This file is not a playbook.'); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('This file is not a playbook.');
      const made = await post('/playbooks/import', data);
      replace(problem, notice(`"${made.name}" was imported. Open it with "Edit", read its steps and save it. Until then Deskhand asks before every step that could do harm.`)); draw();
    } catch (error) { failed(error); }
    file.value = '';
  });
  replace(main, problem, place);
  const draw = () => load(place, async () => {
    const { playbooks } = await get('/playbooks');
    const line = (item) => h('li', {}, h('div', { class: 'row apart' }, h('h2', { class: 'grow' }, item.name), button('Run', (event) => busy(event.target, () => runPlaybook(item), failed), 'main small'), h('a', { class: 'button small', href: `#/playbooks/${item.id}` }, 'Edit')),
      h('p', { class: 'quiet' }, item.description || `${item.steps.length} steps`), item.unchecked ? h('p', { class: 'warn' }, 'Not checked yet. Open it with "Edit", read its steps and save it.') : null, h('div', { class: 'row' },
        button('Duplicate', (event) => busy(event.target, async () => { await post(`/playbooks/${item.id}/duplicate`); draw(); }, failed), 'plain small'), button('Export', async () => { try { download(item.name, await get(`/playbooks/${item.id}/export`)); } catch (error) { failed(error); } }, 'plain small'),
        button('Delete', async () => { if (await confirm('Delete this playbook?', `"${item.name}" and its schedules are removed. Finished jobs stay in the activity.`, 'Delete')) try { await remove(`/playbooks/${item.id}`); draw(); } catch (error) { failed(error); } }, 'plain small')));
    return h('section', { class: 'sheet' }, h('div', { class: 'row apart' }, h('p', { class: 'quiet grow' }, 'Saved steps that run the same way every time, without AI.'), button('Import', () => file.click()), h('a', { class: 'button', href: '#/playbooks/new' }, 'New playbook')), file,
      playbooks.length ? h('ul', { class: 'list' }, playbooks.map(line)) : h('p', {}, 'There is no playbook. Save a finished job as a playbook, or create one.'));
  });
  draw();
}

/** Rows of label and value, for fields such as "browser_fill". */
function pairs(start = {}) {
  const rows = h('div', { class: 'stack tight' });
  const add = (key = '', value = '') => { const row = h('div', { class: 'pair' }, input({ value: key, 'aria-label': 'Label of the field' }), input({ value, 'aria-label': 'Value' }), button('Remove', () => row.remove(), 'plain small')); rows.append(row); };
  for (const [key, value] of Object.entries(start)) add(key, value);
  if (!rows.children.length) add();
  return { element: h('div', { class: 'stack tight' }, rows, h('div', { class: 'row' }, button('Add a field', () => add(), 'small'))), read: () => Object.fromEntries([...rows.children].map((row) => [...row.querySelectorAll('input')].map((item) => item.value)).filter(([key]) => key.trim())) };
}

/** One input for a field of a step. `read` returns undefined when nothing was entered. */
function stepField(key, schema, start, needed, lists) {
  const label = nice(key) + (needed ? '' : ' (optional)');
  const wrap = (control, read, help = schema.description) => ({ key, element: field(label, control, help), read });
  if (schema.type === 'object') { const rows = pairs(start); const id = newId('group'); return { key, element: h('div', { class: 'field', role: 'group', 'aria-labelledby': id }, h('span', { id }, h('strong', {}, label)), schema.description ? h('span', { class: 'help' }, schema.description) : null, rows.element), read: rows.read }; }
  if (schema.type === 'array') { const control = area({ value: Array.isArray(start) ? start.join('\n') : start ?? '', rows: 2 }); return wrap(control, () => { const lines = control.value.split('\n').map((line) => line.trim()).filter(Boolean); return lines.length || needed ? lines : undefined; }, [schema.description, 'One entry per line.'].filter(Boolean).join(' ')); }
  if (schema.type === 'boolean') { const control = select([['', `Default (${schema.default ? 'yes' : 'no'})`], ['true', 'Yes'], ['false', 'No']], start === undefined ? '' : String(start)); return wrap(control, () => (control.value === '' ? undefined : control.value === 'true')); }
  if (schema.enum && (start === undefined || schema.enum.includes(start))) { const control = select([...(needed ? [] : [['', `Default${schema.default ? ` (${schema.default})` : ''}`]]), ...schema.enum.map((item) => [item, item])], start ?? ''); return wrap(control, () => control.value || undefined); }
  const long = key === 'text' && (schema.maxLength ?? 0) > 1000 || ['script', 'task', 'question'].includes(key);
  const control = long ? area({ value: start ?? '', class: key === 'script' ? 'code' : '', rows: 4 }) : input({ value: start ?? '', list: lists[key] ?? undefined });
  const number = ['integer', 'number'].includes(schema.type);
  return wrap(control, () => (control.value === '' ? undefined : number && /^-?\d+(\.\d+)?$/.test(control.value.trim()) ? Number(control.value) : control.value), [schema.description, schema.default !== undefined && schema.default !== '' ? `Default: ${schema.default}` : null].filter(Boolean).join(' ') || undefined);
}

export function playbookEditor(main, { part, title }) {
  const place = h('div', { class: 'stack' });
  replace(main, h('p', {}, h('a', { href: '#/playbooks' }, 'All playbooks')), place);
  let changed = false;
  const warn = (event) => { if (changed) event.preventDefault(); };
  addEventListener('beforeunload', warn);
  load(place, async () => {
    const [{ tools }, playbook, { credentials }, { profiles }, { accounts }] = await Promise.all([get('/catalogue'), part === 'new' ? { name: '', description: '', params: [], steps: [] } : get(`/playbooks/${part}`), get('/credentials'), get('/profiles'), get('/mail-accounts')]);
    title(part === 'new' ? 'New playbook' : playbook.name);
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    const lists = {}; const dataLists = [['credential', credentials], ['profile', profiles], ['account', accounts]].map(([key, items]) => { lists[key] = newId('list'); return h('datalist', { id: lists[key] }, items.map((item) => h('option', { value: item.name }))); });
    const name = field('Name', input({ value: playbook.name, maxlength: 80 })); const description = field('What it does (optional)', area({ value: playbook.description, maxlength: 1000, rows: 2 }));

    const params = h('div', { class: 'stack' });
    const addParam = (param = {}) => {
      const key = input({ value: param.name ?? '', maxlength: 40 }); const label = input({ value: param.label ?? '', maxlength: 80 }); const type = select(PARAM_TYPES, param.type ?? 'text'); const start = input({ value: param.default ?? '' }); const needed = checkbox('Must be filled in', param.required ?? true);
      const options = area({ value: (param.options ?? []).join('\n'), rows: 2 }); const optionField = field('Entries, one per line', options);
      const fit = () => { optionField.hidden = type.value !== 'choice'; };
      type.addEventListener('change', fit); fit();
      const piece = h('div', { class: 'piece' }, h('div', { class: 'two' }, field('Short name', key, 'Small letters, used as {{name}}'), field('Label', label), field('Kind', type), field('Default (optional)', start)), optionField, h('div', { class: 'row apart' }, needed.element, button('Remove', () => { piece.remove(); changed = true; }, 'plain small')));
      piece.read = () => ({ name: key.value.trim(), label: label.value, type: type.value, default: start.value, required: needed.box.checked, options: type.value === 'choice' ? options.value.split('\n').map((line) => line.trim()).filter(Boolean) : [] });
      params.append(piece);
      return piece;
    };
    playbook.params.forEach(addParam);

    const steps = h('ol', { class: 'stack' });
    const number = () => [...steps.children].forEach((piece, index) => { piece.querySelector('.no').textContent = String(index + 1); });
    const groups = [...new Set(tools.map((tool) => tool.group))];
    const addStep = (step = { tool: 'browser_open', input: {} }) => {
      const kind = h('select', {}, groups.map((group) => h('optgroup', { label: group }, tools.filter((tool) => tool.group === group).map((tool) => h('option', { value: tool.name, selected: tool.name === step.tool }, tool.title)))));
      const label = input({ value: step.title ?? '', maxlength: 200 }); const saveAs = input({ value: step.save_as ?? '', maxlength: 40 }); const goOn = checkbox('Go on even if this step does not work', step.on_error === 'continue');
      const box = h('div', { class: 'stack' }); let fields = []; let kept = step.input;
      const build = () => { const { schema, description: help } = byName[kind.value]; fields = Object.entries(schema.properties ?? {}).map(([key, part_]) => stepField(key, part_, kept[key], schema.required?.includes(key), lists)); replace(box, h('p', { class: 'quiet small' }, help), h('div', { class: 'two' }, fields.map((item) => item.element))); };
      const read = () => Object.fromEntries(fields.map((item) => [item.key, item.read()]).filter(([, value]) => value !== undefined));
      kind.addEventListener('change', () => { kept = { ...kept, ...read() }; build(); });
      build();
      const move = (way) => (event) => { const other = way < 0 ? piece.previousElementSibling : piece.nextElementSibling; if (other) { if (way < 0) other.before(piece); else other.after(piece); number(); changed = true; event.target.focus(); } };
      const piece = h('li', { class: 'piece' }, h('div', { class: 'row apart' }, h('span', { class: 'row grow' }, h('span', { class: 'no' }), h('span', { class: 'grow' }, field('Kind of step', kind))), h('span', { class: 'row' }, button('Up', move(-1), 'plain small'), button('Down', move(1), 'plain small'), button('Remove', () => { piece.remove(); number(); changed = true; }, 'plain small'))),
        box, h('div', { class: 'two' }, field('Title (optional)', label, 'Shown while the step runs'), field('Save the result as (optional)', saveAs, 'Later steps use it as {{steps.name}}')), goOn.element);
      piece.read = () => ({ tool: kind.value, title: label.value, input: read(), save_as: saveAs.value.trim(), on_error: goOn.box.checked ? 'continue' : 'stop' });
      steps.append(piece); number();
      return piece;
    };
    playbook.steps.forEach(addStep);

    const unchecked = playbook.unchecked ? h('p', { class: 'warn' }, 'You have not checked this playbook yet: its steps come from a file or from Claude. Until you save it here, Deskhand asks before everything that is not surely harmless, and permanent permissions do not count. Read every step: above all where it opens addresses, enters texts or runs commands. When you save, you take it over as your own.') : h('p', { hidden: true });
    const problem = h('div'); const save = h('button', { type: 'submit', class: 'main' }, 'Save');
    const form = h('form', { class: 'stack', oninput: () => { changed = true; }, onsubmit: (event) => {
      event.preventDefault();
      for (const piece of steps.children) piece.classList.remove('bad');
      const body = { name: name.querySelector('input').value, description: description.querySelector('textarea').value, params: [...params.children].map((piece) => piece.read()), steps: [...steps.children].map((piece) => piece.read()) };
      busy(save, async () => {
        const saved = await (part === 'new' ? post('/playbooks', body) : put(`/playbooks/${part}`, body));
        changed = false; unchecked.hidden = true; replace(problem, notice('Saved.'));
        if (part === 'new') location.hash = `#/playbooks/${saved.id}`; else title(saved.name);
      }, (error) => { showError(error, { name }, problem); const index = /^steps\[(\d+)\]/.exec(error.field ?? '')?.[1]; if (index) { steps.children[index]?.classList.add('bad'); steps.children[index]?.scrollIntoView({ block: 'center' }); } });
    } }, unchecked, h('section', { class: 'sheet' }, name, description),
    h('section', { class: 'sheet' }, h('h2', {}, 'Values'), h('p', { class: 'quiet' }, 'Asked before each run. Write {{name}} in a step to use a value. {{today}} and {{now}} are always available.'), params, h('div', { class: 'row' }, button('Add a value', () => { addParam().querySelector('input').focus(); changed = true; }))),
    h('section', { class: 'sheet' }, h('h2', {}, 'Steps'), steps, h('div', { class: 'row' }, button('Add a step', () => { addStep().querySelector('select').focus(); changed = true; }))), problem, h('div', { class: 'row end' }, save), dataLists);
    return form;
  });
  return Object.assign(() => removeEventListener('beforeunload', warn), { unsaved: () => changed });
}

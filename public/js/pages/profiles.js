import { get, post, put, remove } from '../api.js';
import { button, field, h, input, replace } from '../dom.js';
import { confirm, dialog, load, showError } from '../parts.js';

function editor(kinds, profile) {
  return dialog(profile ? 'Change form data' : 'New form data', (close) => {
    const known = new Set(kinds.map((kind) => kind.key));
    const name = field('Name of this set', input({ value: profile?.name ?? '', maxlength: 60 }), 'For example the name of your company. Playbooks and goals use it.');
    const standard = kinds.map((kind) => { const box = field(kind.title, input({ value: profile?.fields[kind.key] ?? '', maxlength: 2000 })); box.key = kind.key; return box; });
    const own = h('div', { class: 'stack tight' });
    const addOwn = (label = '', value = '') => {
      const pair = h('div', { class: 'pair' }, input({ value: label, maxlength: 100, 'aria-label': 'Label of the field' }), input({ value, maxlength: 2000, 'aria-label': 'Value' }), button('Remove', () => pair.remove(), 'plain small'));
      own.append(pair); return pair;
    };
    for (const [key, value] of Object.entries(profile?.fields ?? {})) if (!known.has(key)) addOwn(key, value);
    const problem = h('div');
    const save = async (event) => {
      event.preventDefault();
      const fields = {};
      for (const box of standard) { const value = box.querySelector('input').value.trim(); if (value) fields[box.key] = value; }
      for (const pair of own.children) { const [label, value] = [...pair.querySelectorAll('input')].map((item) => item.value.trim()); if (label && value) fields[label] = value; }
      try { close(await (profile ? put(`/profiles/${profile.id}`, { name: name.querySelector('input').value, fields }) : post('/profiles', { name: name.querySelector('input').value, fields }))); } catch (error) { showError(error, { name }, problem); }
    };
    return h('form', { onsubmit: save }, name, h('div', { class: 'two' }, standard), h('h3', {}, 'Own fields'), h('p', { class: 'quiet small' }, 'For questions that your forms ask again and again. The label must be the same as in the form. No passwords or card numbers.'), own,
      h('div', { class: 'row' }, button('Add a field', () => addOwn().querySelector('input').focus(), 'small')), problem, h('div', { class: 'row end' }, button('Cancel', () => close()), h('button', { type: 'submit', class: 'main' }, 'Save')));
  });
}

export function profilesPage(main) {
  const place = h('div', { class: 'stack' }); const problem = h('div');
  replace(main, problem, place);
  const draw = () => load(place, async () => {
    const [{ profiles }, { kinds }] = await Promise.all([get('/profiles'), get('/catalogue')]);
    const titles = Object.fromEntries(kinds.map((kind) => [kind.key, kind.title]));
    const edit = async (profile) => { if (await editor(kinds, profile)) draw(); };
    if (!profiles.length) return h('section', { class: 'sheet' }, h('h2', {}, 'No form data yet'), h('p', {}, 'Enter name, address and contact of your company once. Deskhand then fills registration and contact forms by their labels, and you check them before they are sent.'), h('div', { class: 'row' }, button('Add my company', () => edit(), 'main')));
    return h('section', { class: 'sheet' }, h('div', { class: 'row end' }, button('New form data', () => edit(), 'main')), h('ul', { class: 'list' }, profiles.map((profile) => h('li', {}, h('div', { class: 'row apart' }, h('h2', { class: 'grow' }, profile.name), button('Edit', () => edit(profile), 'small'),
      button('Delete', async () => { if (await confirm('Delete this form data?', `"${profile.name}" is removed. Playbooks that use it stop at this step.`, 'Delete')) try { await remove(`/profiles/${profile.id}`); draw(); } catch (error) { showError(error, {}, problem); } }, 'small danger')),
    h('p', { class: 'quiet' }, Object.entries(profile.fields).map(([key, value]) => `${titles[key] ?? key}: ${value}`).join(', ') || 'No fields filled in')))));
  });
  draw();
}

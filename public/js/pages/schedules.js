import { get, listen, post, put, remove } from '../api.js';
import { busy, button, field, h, input, replace, select } from '../dom.js';
import { confirm, dialog, load, notice, showError, valueFields, when } from '../parts.js';

const KINDS = [['daily', 'Every day'], ['weekdays', 'Monday to Friday'], ['interval', 'At an interval'], ['once', 'Once']];

function sentence(item) {
  if (item.kind === 'once') return `Once on ${when(item.at)}`;
  if (item.kind === 'interval') return item.minutes % 60 ? `Every ${item.minutes} minutes` : item.minutes === 60 ? 'Every hour' : `Every ${item.minutes / 60} hours`;
  return `${item.kind === 'daily' ? 'Every day' : 'Monday to Friday'} at ${item.time}`;
}

function editor(playbooks, schedule) {
  return dialog(schedule ? 'Change schedule' : 'New schedule', (close) => {
    const playbook = select(playbooks.map((item) => [item.id, item.name]), schedule?.playbook_id); const kind = select(KINDS, schedule?.kind ?? 'daily');
    const fields = { time: field('Time', input({ type: 'time', value: schedule?.time ?? '08:00' })), minutes: field('Minutes between two runs', input({ inputmode: 'numeric', value: schedule?.minutes ?? 60 }), 'At least 5'), at: field('Date and time', input({ type: 'datetime-local', value: schedule?.at ?? '' })) };
    const box = h('div', { class: 'stack' }); const problem = h('div'); const save = h('button', { type: 'submit', class: 'main' }, 'Save'); let values;
    const fit = () => { fields.time.hidden = !['daily', 'weekdays'].includes(kind.value); fields.minutes.hidden = kind.value !== 'interval'; fields.at.hidden = kind.value !== 'once'; };
    const build = () => { const chosen = playbooks.find((item) => item.id === Number(playbook.value)); values = valueFields(chosen.params, chosen.id === schedule?.playbook_id ? schedule.params : {}); replace(box, values.elements.length ? [h('h3', {}, 'Values for every run'), values.elements] : null); };
    kind.addEventListener('change', fit); playbook.addEventListener('change', build); fit(); build();
    const entered = (key) => fields[key].querySelector('input').value;
    return h('form', { onsubmit: (event) => {
      event.preventDefault();
      const body = { playbook_id: Number(playbook.value), kind: kind.value, values: values.read(), ...(kind.value === 'once' ? { at: entered('at').slice(0, 16) } : kind.value === 'interval' ? { minutes: Number(entered('minutes')) } : { time: entered('time').slice(0, 5) }) };
      busy(save, async () => close(await (schedule ? put(`/schedules/${schedule.id}`, body) : post('/schedules', body))), (error) => showError(error, { ...values.fields, ...fields }, problem));
    } }, field('Playbook', playbook), box, field('When', kind), Object.values(fields), h('p', { class: 'quiet small' }, 'Schedules run while Deskhand is running. Steps that need your approval wait for you, unless you have allowed them always.'), problem, h('div', { class: 'row end' }, button('Cancel', () => close()), save));
  });
}

export function schedulesPage(main) {
  const place = h('div', { class: 'stack' }); const problem = h('div');
  replace(main, problem, place);
  const failed = (error) => replace(problem, notice(error.message, true));
  const draw = () => load(place, async () => {
    const [{ schedules }, { playbooks }] = await Promise.all([get('/schedules'), get('/playbooks')]);
    const edit = async (schedule) => { if (await editor(playbooks, schedule)) draw(); };
    if (!playbooks.length) return h('section', { class: 'sheet' }, h('p', {}, 'A schedule starts a playbook. There is no playbook yet.'), h('a', { href: '#/playbooks' }, 'Go to the playbooks'));
    return h('section', { class: 'sheet' }, h('div', { class: 'row apart' }, h('p', { class: 'quiet grow' }, 'Playbooks that start by themselves.'), button('New schedule', () => edit(), 'main')),
      schedules.length ? h('ul', { class: 'list' }, schedules.map((item) => h('li', {}, h('div', { class: 'row apart' }, h('h2', { class: 'grow' }, item.playbook_name),
        button(item.active ? 'Pause' : 'Switch on', (event) => busy(event.target, async () => { await post(`/schedules/${item.id}/active`, { active: !item.active }); draw(); }, failed), 'small'), button('Edit', () => edit(item), 'small'), button('Delete', async () => { if (await confirm('Delete this schedule?', `"${item.playbook_name}" no longer starts by itself. The playbook stays.`, 'Delete')) try { await remove(`/schedules/${item.id}`); draw(); } catch (error) { failed(error); } }, 'small danger')),
      h('p', {}, `${sentence(item)}. ${item.active ? `Next: ${when(item.next_run_at)}` : item.kind === 'once' && item.last_run_at ? 'Done' : 'Paused'}`), item.last_run_at ? h('p', { class: 'quiet small' }, `Last: ${when(item.last_run_at)}`) : null))) : h('p', {}, 'Nothing is planned. For example, "List unread mail" can run every morning.'));
  });
  draw();
  return listen((event) => { if (event.type === 'schedule') draw(); });
}

import { get, listen, post, remove } from '../api.js';
import { button, busy, field, h, input, replace, select } from '../dom.js';
import { STATE_NAMES, confirm, dialog, download, lasted, load, notice, stateWord, when, worksheet } from '../parts.js';

const SOURCES = { person: 'started by you', schedule: 'started by a schedule', claude: 'started by the Claude desktop app' };

const jobLine = (job) => h('li', {}, h('div', { class: 'row apart' }, h('a', { class: 'grow', href: `#/activity/${job.id}` }, job.title), stateWord(job.state)),
  job.error || job.summary ? h('p', { class: job.error ? '' : 'quiet' }, (job.error ?? job.summary).slice(0, 240)) : null, h('p', { class: 'quiet small' }, `${when(job.created_at)}, ${SOURCES[job.source]}`));

/** Search, filter and "Show older" for jobs and log entries. */
function searchable(main, { heading, filters, path, key, line, empty, extra, live }) {
  const words = input({ type: 'search', maxlength: 200 }); const list = h('ul', { class: 'list' }); const more = h('div', { class: 'row' }); const place = h('div', { class: 'stack' });
  let number = 0;
  const query = (before) => `${path}?${new URLSearchParams({ text: words.value, ...(filters ? { [filters.name]: filters.control.value } : {}), limit: '30', ...(before ? { before } : {}) })}`;
  const page = async (before) => {
    const mine = ++number;
    const items = (await get(query(before)))[key];
    if (mine !== number) return null;
    if (!before) replace(list);
    list.append(...items.map(line));
    replace(more, items.length === 30 ? button('Show older', (event) => busy(event.target, () => page(items.at(-1).id), (error) => replace(more, notice(error.message, true)))) : null);
    return list.children.length ? [list, more] : h('p', { class: 'quiet' }, words.value || filters?.control.value ? 'Nothing fits this search.' : empty);
  };
  const again = () => load(place, async () => await page() ?? [...place.childNodes]);
  let timer;
  const later = () => { clearTimeout(timer); timer = setTimeout(again, 250); };
  words.addEventListener('input', later);
  filters?.control.addEventListener('change', again);
  replace(main, h('section', { class: 'sheet' }, h('div', { class: 'two' }, field('Search', words), filters ? field(filters.label, filters.control) : null), extra, h('h2', { class: 'unseen' }, heading), place));
  again();
  const end = live ? listen((event) => { if (event.type === 'job' && !more.dataset.older && list.children.length <= 30) later(); }) : () => {};
  return () => { number++; clearTimeout(timer); end(); };
}

export const activityPage = (main) => searchable(main, {
  heading: 'Jobs', path: '/jobs', key: 'jobs', line: jobLine, empty: 'Finished work appears here with every step, result and decision.', live: true,
  filters: { name: 'state', label: 'State', control: select([['', 'All'], ...Object.entries(STATE_NAMES)]) }, extra: h('p', {}, h('a', { href: '#/log' }, 'Changes of settings, decisions and skipped schedules are in the log')),
});

export const logPage = (main) => searchable(main, {
  heading: 'Log', path: '/log', key: 'entries', empty: 'Nothing was recorded yet.', extra: h('p', {}, h('a', { href: '#/activity' }, 'Back to the jobs')),
  line: (entry) => h('li', {}, h('p', {}, entry.text), h('p', { class: 'quiet small' }, when(entry.at), entry.job_id ? [', ', h('a', { href: `#/activity/${entry.job_id}` }, `job ${entry.job_id}`)] : null)),
});

export function jobPage(main, { part, title }) {
  const place = h('div', { class: 'stack' }); const opened = new Set(); const problem = h('div');
  replace(main, h('p', {}, h('a', { href: '#/activity' }, 'All jobs')), problem, place);
  const failed = (error) => replace(problem, notice(error.message, true));
  const draw = () => load(place, async () => {
    const { job, steps } = await get(`/jobs/${part}`);
    title(job.title);
    const running = !job.ended_at;
    const values = Object.entries(job.values);
    const saveAs = () => dialog('Save as playbook', (close) => {
      const name = input({ value: job.title.slice(0, 70), maxlength: 80 }); const box = field('Name', name); const note = h('div');
      return h('form', { onsubmit: async (event) => { event.preventDefault(); try { const made = await post(`/jobs/${job.id}/playbook`, { name: name.value }); close(); location.hash = `#/playbooks/${made.id}`; } catch (error) { replace(note, notice(error.message, true)); } } },
        h('p', {}, 'The successful steps become a playbook that runs without AI. Read them in the editor and save them there; you can also replace fixed texts by values.'), box, note, h('div', { class: 'row end' }, button('Cancel', () => close()), h('button', { type: 'submit', class: 'main' }, 'Save')));
    });
    return [
      h('section', { class: 'sheet' }, h('div', { class: 'row apart' }, stateWord(job.state), h('span', { class: 'quiet small' }, `${when(job.created_at)}, ${SOURCES[job.source]}${job.started_at ? `, ${lasted(job.started_at, job.ended_at)}` : ''}`)),
        job.goal ? h('div', { class: 'stack tight' }, h('h2', {}, 'Goal'), h('p', {}, job.goal)) : null, job.summary ? h('div', { class: 'stack tight' }, h('h2', {}, 'Result'), h('p', {}, job.summary)) : null, job.error ? h('p', { class: 'error' }, job.error) : null,
        values.length ? h('p', { class: 'quiet' }, `Values: ${values.map(([name, value]) => `${name} = ${value}`).join(', ')}`) : null, job.tokens_in ? h('p', { class: 'quiet small' }, `${(job.tokens_in + job.tokens_out).toLocaleString('en')} tokens`) : null,
        h('div', { class: 'row' }, running ? button('Stop', (event) => busy(event.target, async () => { await post(`/jobs/${job.id}/stop`); await draw(); }, failed), 'danger') : null, !running && job.kind !== 'playbook' && steps.some((step) => step.state === 'done') ? button('Save as playbook', saveAs) : null,
          button('Export', async () => { try { download(`job ${job.id} ${job.title}`, await get(`/jobs/${job.id}/export`)); } catch (error) { failed(error); } }),
          running ? null : button('Delete', async () => { if (await confirm('Delete this job?', `"${job.title}" and its pictures are removed from the activity.`, 'Delete')) try { await remove(`/jobs/${job.id}`); location.hash = '#/activity'; } catch (error) { failed(error); } }, 'danger'))),
      h('section', { class: 'sheet' }, h('h2', {}, 'Steps'), steps.length ? worksheet(steps, opened) : h('p', { class: 'quiet' }, 'No step was carried out.')),
    ];
  });
  draw();
  let timer = null;
  const end = listen((event) => { if ((event.job_id ?? event.id) === Number(part) && ['job', 'step'].includes(event.type)) timer ??= setTimeout(() => { timer = null; draw(); }, 200); });
  return () => { clearTimeout(timer); timer = -1; end(); };
}

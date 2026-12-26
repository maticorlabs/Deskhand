import { get, post, put } from '../api.js';
import { area, busy, button, field, h, replace } from '../dom.js';
import { lasted, notice, say, showError, stateWord, when, worksheet } from '../parts.js';
import { slip } from '../slip.js';

/** The points of the first start. Each one leaves the list when it is done. */
function guide(state, runExample, hide) {
  const points = [
    ['job', 'Try the example "Check this PC". It reads free space and memory and writes one text file.', button('Run', runExample, 'small')],
    ['profile', 'Add the data of your company, so that forms fill themselves.', h('a', { class: 'button small', href: '#/form-data' }, 'Form data')],
    ['key', 'Connect Claude: with an API key for goals in your own words, or through the Claude desktop app.', h('a', { class: 'button small', href: '#/settings' }, 'Settings')],
    ['mail', 'Add a mail account, if Deskhand should read and write mail.', h('a', { class: 'button small', href: '#/sign-ins' }, 'Mail')],
  ];
  return h('section', { class: 'sheet' }, h('div', { class: 'row apart' }, h('h2', {}, 'First steps'), button('Hide this list', hide, 'plain')),
    h('ol', { class: 'guide' }, points.map(([key, text, action], index) => h('li', { class: state.guide[key] ? 'done' : '' }, h('span', { class: 'no' }, state.guide[key] ? '✓' : String(index + 1)), h('span', { class: 'what' }, text, state.guide[key] ? h('span', { class: 'unseen' }, ' (done)') : null), state.guide[key] ? null : action))));
}

export function workPage(main, { state: current, refresh }) {
  const goal = area({ maxlength: 8000, rows: 3 });
  const goalField = field('What should be done?', goal, 'Write it as you would tell a colleague, with names and addresses. Deskhand asks you before it sends, buys, deletes, installs or signs in.');
  const problem = h('div');
  const start = h('button', { class: 'main', type: 'submit' }, 'Start');
  const form = h('form', { class: 'sheet', onsubmit: (event) => {
    event.preventDefault();
    busy(start, async () => {
      await post('/jobs', { goal: goal.value });
      goal.value = ''; showError({}, {}, problem); replace(problem);
      await refresh();
    }, (error) => {
      showError(error, { goal: goalField }, problem);
      if (error.code === 'no_key') problem.append(h('p', {}, h('a', { href: '#/settings' }, 'Go to Settings'), ' or ', h('a', { href: '#/playbooks' }, 'run a playbook'), ', which needs no key.'));
    });
  } }, goalField, problem, h('div', { class: 'row end' }, start));

  const guideArea = h('div', { hidden: true }); const now = h('section', { class: 'sheet', 'aria-label': 'Current job' }); const slips = h('div', { class: 'stack' }); const recent = h('section', { class: 'sheet' });
  replace(main, slips, guideArea, form, now, recent);
  const shown = new Map(); const opened = new Set(); let gone = false; let round = 0;
  const drawn = new Map();
  /** Draws an area only when its content changed, so that focus and a press on a button are not lost. */
  const drawArea = (area_, content, build) => { const mark = JSON.stringify(content); if (drawn.get(area_) !== mark) { drawn.set(area_, mark); replace(area_, build()); } };
  const clock = h('span', { class: 'quiet small' }); let started = null;
  const tick = () => { if (started) clock.textContent = lasted(started); };
  const timer = setInterval(tick, 1000);

  async function runExample(event) {
    await busy(event.target, async () => {
      const { playbooks } = await get('/playbooks');
      const example = playbooks.find((item) => item.name === 'Check this PC');
      if (!example) throw new Error('The example was deleted.');
      await post(`/playbooks/${example.id}/run`, { values: {} });
      await refresh();
    }, (error) => replace(problem, notice(error.message, true)));
  }

  async function draw(state) {
    if (!state) return;
    const number = ++round;
    guideArea.hidden = state.guide.done;
    if (!state.guide.done) replace(guideArea, guide(state, runExample, async () => { await put('/settings', { guideDone: true }); await refresh(); }));

    // Open slips stay as they are, so that a half-written answer is not lost.
    for (const [id, element] of shown) if (!state.pending.some((item) => item.id === id)) { element.remove(); shown.delete(id); }
    for (const item of state.pending) if (!shown.has(item.id)) { const element = slip(item); shown.set(item.id, element); slips.append(element); }

    try {
      const [detail, { jobs }] = await Promise.all([state.current ? get(`/jobs/${state.current.id}`) : null, get('/jobs?limit=6')]);
      if (gone || number !== round) return;
      started = detail?.job.started_at ?? null; tick();
      if (detail) {
        const { job, steps } = detail;
        const stop = drawn.get('job') === job.id ? now.querySelector('.stop') : null;
        const focused = now.contains(document.activeElement) ? document.activeElement.closest('[data-step]')?.dataset.step : null;
        const inStop = stop && document.activeElement === stop;
        drawn.set('job', job.id);
        drawArea(now, [job.id, job.kind, steps, state.waiting_jobs.map((item) => item.title)], () => [h('div', { class: 'row apart' }, h('h2', { class: 'grow' }, `Now: ${job.title}`), clock, stop ?? button('Stop', (event) => busy(event.target, () => post(`/jobs/${job.id}/stop`), (error) => say(error.message)), 'small danger stop')),
          steps.length ? worksheet(steps, opened) : h('p', { class: 'quiet' }, job.kind === 'goal' ? 'Claude is planning the first step.' : 'The first step is about to begin.'),
          state.waiting_jobs.length ? h('p', { class: 'quiet small' }, `Next: ${state.waiting_jobs.map((item) => item.title).join(', ')}`) : null]);
        if (inStop) stop.focus(); else if (focused) now.querySelector(`[data-step="${focused}"] summary`)?.focus();
      } else drawArea(now, null, () => [h('h2', {}, 'Nothing is running'), h('p', { class: 'quiet' }, 'Write a goal above, or ', h('a', { href: '#/playbooks' }, 'run a playbook'), '.')]);
      const last = jobs.filter((job) => job.ended_at);
      recent.hidden = !last.length;
      drawArea(recent, last, () => [h('div', { class: 'row apart' }, h('h2', {}, 'Last jobs'), h('a', { href: '#/activity' }, 'All')), h('ul', { class: 'list' }, last.map((job) => h('li', {},
        h('div', { class: 'row apart' }, h('a', { class: 'grow', href: `#/activity/${job.id}` }, job.title), stateWord(job.state)), h('p', { class: job.error ? '' : 'quiet' }, job.error ?? job.summary ?? ''), h('p', { class: 'quiet small' }, when(job.ended_at)))))]);
    } catch (error) { if (!gone && error.code !== 'offline' && error.status !== 401) { drawn.clear(); replace(now, notice(error.message, true)); } }
  }

  const onState = (event) => draw(event.detail);
  addEventListener('state', onState);
  draw(current());
  return () => { gone = true; clearInterval(timer); removeEventListener('state', onState); };
}

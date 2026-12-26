import { picture } from './api.js';
import { button, field, h, newId, replace } from './dom.js';

const STATES = {
  queued: ['waits its turn', 'rest', '·'], running: ['running', 'rest', '›'], waiting: ['waits for you', 'wait', '!'], done: ['done', 'good', '✓'], failed: ['did not work', 'bad', '×'],
  refused: ['refused', 'bad', '×'], denied: ['not allowed', 'bad', '×'], stopped: ['stopped', 'bad', '■'], interrupted: ['interrupted', 'bad', '■'],
};
export const STATE_NAMES = Object.fromEntries(Object.entries(STATES).map(([key, [text]]) => [key, text]));
export const stateWord = (state) => { const [text, kind, sign] = STATES[state] ?? [state, 'rest', '']; return h('span', { class: `state ${kind}`, 'data-sign': sign }, text); };

export const when = (time) => (time ? new Date(time).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
export function lasted(from, to) {
  const seconds = Math.max(0, Math.round((new Date(to ?? Date.now()) - new Date(from)) / 1000));
  return seconds < 60 ? `${seconds} s` : seconds < 3600 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${Math.floor(seconds / 3600)} h ${Math.floor(seconds / 60) % 60} min`;
}

export function say(text) { const live = document.getElementById('live'); live.textContent = ''; setTimeout(() => { live.textContent = text; }, 50); }

export const notice = (text, bad = false) => h('p', { class: `notice${bad ? ' bad' : ''}`, role: bad ? 'alert' : 'status' }, text);

/** Loads and shows an area: "Loading", an explanation when it takes long, an error with "Try again". */
export async function load(area, work) {
  const late = setTimeout(() => replace(area, h('p', { class: 'quiet' }, 'This takes longer than usual.'), button('Try again', () => load(area, work))), 10_000);
  if (!area.childNodes.length) replace(area, h('p', { class: 'quiet' }, 'Loading'));
  try { const content = await work(); clearTimeout(late); replace(area, content); } catch (error) {
    clearTimeout(late);
    if (error.status === 401) return;
    if (!error.status && error.code !== 'offline') console.error(error);
    replace(area, notice(error.message, true), h('div', { class: 'row' }, button('Try again', () => load(area, work))));
  }
}

/** A dialog that returns focus when it closes. `build(close)` gives its content. Resolves with the value of close(). */
export function dialog(title, build) {
  return new Promise((done) => {
    const id = newId('title'); let result = null;
    const box = h('dialog', { 'aria-labelledby': id });
    const close = (value = null) => { result = value; box.close(); };
    box.append(h('div', { class: 'body' }, h('h2', { id }, title), build(close)));
    box.addEventListener('close', () => { box.remove(); done(result); });
    document.body.append(box);
    box.showModal();
  });
}

export const confirm = (title, text, verb) => dialog(title, (close) => [h('p', {}, text), h('div', { class: 'row end' }, button('Keep it', () => close(false)), button(verb, () => close(true), 'danger full'))]);

/** Shows the server's error at the field it belongs to, otherwise in `place`. */
export function showError(error, fields, place) {
  for (const box of Object.values(fields)) box.showError?.(null);
  const known = fields[error.field] ?? fields[(error.field ?? '').replace(/^values\./, '')];
  replace(place);
  if (known) { known.showError(error.message); known.querySelector('input,select,textarea')?.focus(); } else place.append(notice(error.message, true));
}

/** Input fields for the values of a playbook. */
export function valueFields(params, values = {}) {
  const fields = {};
  for (const param of params) {
    const start = values[param.name] ?? param.default ?? '';
    const control = param.type === 'long' ? h('textarea', { value: start }) : param.type === 'choice' ? h('select', {}, param.required ? null : h('option', { value: '' }, '(none)'), param.options.map((option) => h('option', { value: option, selected: option === start }, option)))
      : h('input', { type: param.type === 'date' ? 'date' : 'text', inputmode: param.type === 'number' ? 'decimal' : undefined, value: start, autocomplete: 'off' });
    fields[param.name] = field((param.label || param.name) + (param.required ? '' : ' (optional)'), control);
    fields[param.name].control = control;
  }
  return { fields, elements: Object.values(fields), read: () => Object.fromEntries(Object.entries(fields).map(([name, box]) => [name, box.control.value])) };
}

export async function copy(text, control) {
  try { await navigator.clipboard.writeText(text); control.textContent = 'Copied'; } catch { control.textContent = 'Select and copy by hand'; }
  setTimeout(() => { control.textContent = 'Copy'; }, 2500);
}

export function download(name, data) {
  const link = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: `${name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || 'deskhand'}.json` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const DECISIONS = { rule: 'Allowed by a permanent permission', approved: 'You approved it', denied: 'You did not allow it', expired: 'Nobody answered in time' };

const block = (title, text) => h('div', { class: 'stack tight' }, h('h3', {}, title), h('pre', { tabindex: 0 }, text));

function stepInside(step) {
  const box = h('div', { class: 'inside' });
  const input = Object.entries(step.input).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`).join('\n');
  if (input) box.append(block('Input', input));
  if (step.output) box.append(block('Result', step.output));
  if (step.error) box.append(h('p', { class: 'error' }, step.error), step.hint ? h('p', {}, step.hint) : '');
  if (step.picture) {
    const image = h('img', { alt: `Picture of step ${step.seq}: ${step.title}` });
    picture(step.picture).then((address) => { image.src = address; }, (error) => image.replaceWith(h('p', { class: 'quiet' }, error.message)));
    box.append(image);
  }
  box.append(h('p', { class: 'quiet small' }, [DECISIONS[step.decision], `${when(step.started_at)}, ${lasted(step.started_at, step.ended_at)}`].filter(Boolean).join('. ')));
  return box;
}

/** The worksheet of a job. Open steps stay open when it is drawn again. */
export function worksheet(steps, opened = new Set()) {
  return h('ol', { class: 'steps' }, steps.map((step) => {
    const line = [h('span', { class: 'no' }, String(step.seq)), h('span', { class: 'what' }, step.title), stateWord(step.state)];
    const live = ['running', 'waiting'].includes(step.state);
    if (live) return h('li', { class: 'step', 'data-step': step.id }, h('div', { class: 'plainstep' }, line));
    const details = h('details', { open: opened.has(step.id) }, h('summary', {}, line));
    const fill = () => { if (details.open && details.children.length < 2) details.append(stepInside(step)); };
    details.addEventListener('toggle', () => { opened[details.open ? 'add' : 'delete'](step.id); fill(); });
    fill();
    return h('li', { class: 'step', 'data-step': step.id }, details);
  }));
}

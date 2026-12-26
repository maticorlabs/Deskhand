import { post } from './api.js';
import { area, button, field, h, replace, select } from './dom.js';
import { notice } from './parts.js';

const VERBS = { mail: 'Send mail', submit: 'Send form', command: 'Run command', start: 'Start program', signin: 'Sign in', delete: 'Delete', install: 'Allow installation', pay: 'Pay or order', publish: 'Publish', send: 'Send', system: 'Change the system', read: 'Open' };
const ready = (control) => { control.disabled = true; setTimeout(() => { control.disabled = false; }, 500); return control; };

/** Characters without width or with a hidden effect on the reading direction. */
const HIDDEN = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const visible = (text) => text.replace(HIDDEN, (sign) => `[U+${sign.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`);
const disguised = (approval) => [approval.title, ...approval.details.flatMap((item) => [item.label, String(item.value)])].some((text) => text.search(HIDDEN) >= 0);

const detail = ({ label, value, kind }) => {
  const text = visible(String(value));
  const long = kind === 'code' || kind === 'long' || text.length > 200 || text.includes('\n');
  return [h('dt', {}, visible(label)), h('dd', {}, long ? h('pre', { tabindex: 0, 'aria-label': label }, text) : text, long && text.length > 600 ? h('span', { class: 'small' }, `${text.length.toLocaleString('en')} characters, scroll to read all`) : null)];
};

/** A question of Deskhand to the person. The buttons accept no press in the first half second. */
export function slip(approval) {
  const problem = h('div');
  const decide = (body) => async (event) => {
    const buttons = [...box.querySelectorAll('button')];
    for (const control of buttons) control.disabled = true;
    try { await post(`/approvals/${approval.id}`, body()); box.setAttribute('aria-busy', 'true'); } catch (error) {
      replace(problem, notice(error.message, true));
      for (const control of buttons) control.disabled = false;
      event.target.focus();
    }
  };
  const content = [h('h2', {}, visible(approval.title)), approval.reason && h('p', {}, approval.reason), approval.details.length ? h('dl', {}, approval.details.map(detail)) : null, [...approval.warnings, ...(disguised(approval) ? ['The text contains invisible characters. They are shown as [U+...]. Such characters can hide what a text really says.'] : [])].map((text) => h('p', { class: 'warn' }, visible(text)))];
  if (approval.kind === 'person') {
    const asks = approval.category === 'question';
    const answer = area({ maxlength: 20000 });
    content.push(asks && field('Your answer', answer), h('div', { class: 'row' }, ready(button(asks ? 'Answer' : 'It is done, continue', decide(() => ({ approve: true, answer: asks ? answer.value : null })), 'main')), button(asks ? 'No answer' : 'Cannot be done', decide(() => ({ approve: false })))));
  } else {
    const scope = select([['once', 'Only this time'], ['playbooks', 'Always in playbooks and schedules'], ['all', 'Always, also when Claude plans the step']], 'once');
    const verb = `Approve: ${VERBS[approval.category] ?? 'Do it'}`;
    content.push(approval.can_always && field('How long is this valid?', scope), h('div', { class: 'row' },
      ready(button(verb, decide(() => (scope.value === 'once' ? { approve: true } : { approve: true, always: true, scope: scope.value })), 'main')), button('Do not allow', decide(() => ({ approve: false })), 'danger')));
  }
  const box = h('section', { class: 'slip', 'aria-label': `Question: ${approval.title}` }, content, problem);
  return box;
}

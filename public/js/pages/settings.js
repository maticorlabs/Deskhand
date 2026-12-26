import { get, lock, post, put, remove } from '../api.js';
import { area, busy, button, field, h, input, replace, select } from '../dom.js';
import { confirm, copy, load, notice, showError, when } from '../parts.js';

const MODELS = [['claude-opus-5-6', 'Claude Opus 5.6 (recommended)'], ['claude-sonnet-5-6', 'Claude Sonnet 5.6 (cheaper)'], ['claude-haiku-5-5', 'Claude Haiku 5.5 (cheapest, for simple goals)']];

/** A sheet with fields that are saved together. `read` gives the values for the server. */
function group(title, text, fields, read) {
  const problem = h('div'); const save = h('button', { type: 'submit', class: 'main' }, 'Save');
  return h('form', { class: 'sheet', onsubmit: (event) => { event.preventDefault(); busy(save, async () => { await put('/settings', read()); for (const box of Object.values(fields)) box.showError(null); replace(problem, notice('Saved.')); }, (error) => showError(error, fields, problem)); } }, h('h2', {}, title), text ? h('p', { class: 'quiet' }, text) : null, h('div', { class: 'stack' }, Object.values(fields)), problem, h('div', { class: 'row end' }, save));
}

function keySheet(settings, draw) {
  const key = field('API key', input({ type: 'password', maxlength: 300, autocomplete: 'off' }), 'Create one at platform.claude.com. Anthropic bills the use of the key. It is encrypted by Windows and never shown again.');
  const problem = h('div'); const save = h('button', { type: 'submit', class: 'main' }, 'Save key');
  if (settings.has_key) return h('section', { class: 'sheet' }, h('h2', {}, 'Claude for goals in your own words'), h('p', {}, 'An API key is stored.'), problem, h('div', { class: 'row' }, button('Test the key', (event) => busy(event.target, async () => { await post('/settings/key/test'); replace(problem, notice('The key works with the chosen model.')); }, (error) => replace(problem, notice(error.message, true)))),
    button('Remove key', async () => { if (await confirm('Remove the API key?', 'Goals in your own words are then no longer possible. Playbooks and the Claude desktop app go on working.', 'Remove')) { await remove('/settings/key'); draw(); } }, 'danger')));
  return h('form', { class: 'sheet', onsubmit: (event) => { event.preventDefault(); busy(save, async () => { await put('/settings/key', { key: key.querySelector('input').value }); draw(); }, (error) => showError(error, { key }, problem)); } }, h('h2', {}, 'Claude for goals in your own words'), h('p', { class: 'quiet' }, 'Without a key you can use playbooks and the Claude desktop app.'), key, problem, h('div', { class: 'row end' }, save));
}

function desktopSheet({ desktop }) {
  const text = JSON.stringify({ mcpServers: { deskhand: desktop } }, null, 2);
  const take = button('Copy', () => copy(text, take), 'small');
  return h('section', { class: 'sheet' }, h('h2', {}, 'Claude desktop app'), h('p', {}, 'The Claude desktop app can work with Deskhand without an API key. In the app, open Settings, Developer, Edit Config, and add this entry. Then restart the app.'), h('pre', { tabindex: 0 }, text), h('div', { class: 'row' }, take),
    h('p', { class: 'quiet small' }, 'If the file already has "mcpServers", add only the part "deskhand" inside it. Approvals are given here, on the page Work, not in the Claude app.'));
}

export function settingsPage(main, { ended }) {
  const place = h('div', { class: 'stack' });
  replace(main, place);
  const draw = () => load(place, async () => {
    const [settings, { rules }] = await Promise.all([get('/settings'), get('/rules')]);
    const model = field('Model', select(MODELS, settings.model)); const number = (label, key, help) => field(label, input({ inputmode: 'numeric', value: settings[key] }), help);
    const read = (box) => box.querySelector('input,select,textarea').value;
    const limits = { model, maxSteps: number('Most steps for one goal', 'maxSteps'), maxTokens: number('Most tokens for one goal', 'maxTokens', 'A limit for the costs. Text that Claude has cached counts one tenth.') };
    const folders = { folders: field('Allowed folders, one per line', area({ value: settings.folders.join('\n'), rows: 3, class: 'code' }), `Deskhand always may use its own folder ${settings.files}. Files elsewhere are refused.`) };
    const work = { browser: field('Browser', select([['msedge', 'Microsoft Edge'], ['chrome', 'Google Chrome']], settings.browser), 'Deskhand uses its own window with its own sign-ins. It takes effect when that window is opened again.'), approvalMinutes: number('Minutes a question waits for you', 'approvalMinutes', 'After that the step is not carried out.'), keepDays: number('Days to keep finished jobs and pictures', 'keepDays') };
    const theme = select([['', 'Like Windows'], ['light', 'Light'], ['dark', 'Dark']], localStorage.getItem('deskhand-theme') ?? '');
    theme.addEventListener('change', () => { if (theme.value) { localStorage.setItem('deskhand-theme', theme.value); document.documentElement.dataset.theme = theme.value; } else { localStorage.removeItem('deskhand-theme'); delete document.documentElement.dataset.theme; } });
    const problem = h('div');
    return [
      keySheet(settings, draw), desktopSheet(settings), group('Limits for goals', null, limits, () => ({ model: read(model), maxSteps: Number(read(limits.maxSteps)), maxTokens: Number(read(limits.maxTokens)) })),
      group('Files', null, folders, () => ({ folders: read(folders.folders).split('\n').map((line) => line.trim()).filter(Boolean) })), group('Work', null, work, () => ({ browser: read(work.browser), approvalMinutes: Number(read(work.approvalMinutes)), keepDays: Number(read(work.keepDays)) })),
      h('section', { class: 'sheet' }, h('h2', {}, 'Permanent permissions'), rules.length ? h('ul', { class: 'list' }, rules.map((rule) => h('li', {}, h('div', { class: 'row apart' }, h('p', { class: 'grow' }, rule.label), button('Remove', (event) => busy(event.target, async () => { await remove(`/rules/${rule.id}`); draw(); }, (error) => replace(problem, notice(error.message, true))), 'small danger')),
        h('p', { class: 'quiet small' }, `${rule.scope === 'all' ? 'Also when Claude plans the step' : 'Playbooks and schedules'}, used ${rule.uses} times${rule.last_used_at ? `, last ${when(rule.last_used_at)}` : ''}`)))) : h('p', { class: 'quiet' }, 'There are none. You can allow a step always when Deskhand asks you.')),
      h('section', { class: 'sheet' }, h('h2', {}, 'This page'), field('Colours', theme), problem, h('div', { class: 'row' }, button('Lock this page', async () => { await remove('/session').catch(() => {}); lock(); location.reload(); }),
        button('End Deskhand', async () => { if (await confirm('End Deskhand?', 'Running jobs are stopped and schedules do not start until you start it again.', 'End Deskhand')) try { await post('/shutdown'); ended(); } catch (error) { replace(problem, notice(error.message, true)); } }, 'danger'))),
    ];
  });
  draw();
}

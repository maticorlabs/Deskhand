import { follow, get, isUnlocked, listen, post, unlock } from './api.js';
import { button, h, replace } from './dom.js';
import { notice, say } from './parts.js';
import { activityPage, jobPage, logPage } from './pages/activity.js';
import { playbookEditor, playbooksPage } from './pages/playbooks.js';
import { profilesPage } from './pages/profiles.js';
import { schedulesPage } from './pages/schedules.js';
import { settingsPage } from './pages/settings.js';
import { signInsPage } from './pages/signins.js';
import { workPage } from './pages/work.js';

/** [address, title, page, menu entry] */
const PAGES = [
  [/^work$/, 'Work', workPage, 'work'], [/^playbooks$/, 'Playbooks', playbooksPage, 'playbooks'], [/^playbooks\/(new|\d+)$/, 'Playbook', playbookEditor, 'playbooks'], [/^schedules$/, 'Schedules', schedulesPage, 'schedules'],
  [/^activity$/, 'Activity', activityPage, 'activity'], [/^activity\/(\d+)$/, 'Job', jobPage, 'activity'], [/^log$/, 'Log', logPage, 'activity'], [/^form-data$/, 'Form data', profilesPage, 'form-data'],
  [/^sign-ins$/, 'Sign-ins and mail', signInsPage, 'sign-ins'], [/^settings$/, 'Settings', settingsPage, 'settings'],
];
const MENU = [['work', 'Work'], ['playbooks', 'Playbooks'], ['schedules', 'Schedules'], ['activity', 'Activity'], ['form-data', 'Form data'], ['sign-ins', 'Sign-ins and mail'], ['settings', 'Settings']];

const theme = localStorage.getItem('deskhand-theme');
if (theme) document.documentElement.dataset.theme = theme;

const root = document.getElementById('app');
let leave = () => {};
let state = null;
let ended = false;

function locked(message) {
  leave(); leave = () => {};
  document.title = 'Deskhand, locked';
  replace(root, h('main', { id: 'main', tabindex: -1 }, h('div', { class: 'sheet' }, h('h1', {}, 'This page is not unlocked'),
    h('p', {}, message ?? 'Only pages that Deskhand has opened itself may use it. That keeps other programs and sites out.'),
    h('p', {}, 'Double-click start.cmd in the folder of Deskhand. It opens this page unlocked, also when Deskhand is already running.'))));
}

function frame() {
  const title = h('h1', {});
  const main = h('main', { id: 'main', tabindex: -1 });
  const count = h('span', { class: 'count', hidden: true });
  const bars = h('div');
  const links = Object.fromEntries(MENU.map(([key, text]) => [key, h('a', { href: `#/${key}` }, text, key === 'work' ? count : null)]));
  const toggle = h('button', { type: 'button', class: 'menu', 'aria-expanded': 'false', onclick: () => open(!side.classList.contains('open')) }, 'Menu');
  const side = h('nav', { class: 'side', 'aria-label': 'Pages' }, h('div', { class: 'head' }, h('a', { class: 'brand', href: '#/work' }, h('img', { src: '/icon.svg', alt: '' }), 'Deskhand'), toggle), h('ul', {}, Object.values(links).map((link) => h('li', {}, link))));
  const open = (wanted) => { side.classList.toggle('open', wanted); toggle.setAttribute('aria-expanded', String(wanted)); };
  const stop = button('Stop everything', async () => { try { await post('/stop'); say('Everything is stopped.'); } catch (error) { replace(bars, h('div', { class: 'bar', role: 'alert' }, error.message)); } }, 'danger');
  const shell = h('div', { class: 'frame' }, side, h('div', {}, bars, h('div', { class: 'top' }, title, stop), main));
  return { shell, title, main, count, bars, links, stop, open };
}

let view = null; let offline = false;

function drawState() {
  if (!view) return;
  const waiting = state?.pending.length ?? 0;
  view.count.hidden = !waiting;
  replace(view.count, String(waiting), h('span', { class: 'unseen' }, waiting === 1 ? ' question for you' : ' questions for you'));
  document.title = `${waiting ? `(${waiting}) ` : ''}${view.title.textContent} - Deskhand`;
  view.stop.hidden = Boolean(state?.halted) || ended;
  replace(view.bars,
    ended ? h('div', { class: 'bar', role: 'status' }, 'Deskhand was ended. Start it again with start.cmd.') : offline ? h('div', { class: 'bar', role: 'status' }, 'Deskhand is not running or not reachable. This page connects again by itself.') : null,
    !offline && state?.halted ? h('div', { class: 'bar', role: 'status' }, 'Stopped. Nothing runs until you resume.', button('Resume', async () => { await post('/resume'); await refresh(); })) : null);
}

let asked = 0;
async function refresh() {
  const number = ++asked;
  try {
    const fresh = await get('/state');
    if (number !== asked) return;
    const before = state;
    state = fresh; offline = false;
    const news = fresh.pending.filter((item) => !before?.pending.some((old) => old.id === item.id));
    if (before && news.length) say(`Question for you: ${news[0].title}`);
    if (before?.current && before.current.id !== fresh.current?.id) say(`${before.current.title} has ended.`);
  } catch (error) { if (error.code === 'offline') offline = true; else if (error.status !== 401) console.error(error); }
  drawState();
  dispatchEvent(new CustomEvent('state', { detail: state }));
}

function show() {
  const path = location.hash.replace(/^#\//, '') || 'work';
  const [, title, page, menu] = PAGES.find(([pattern]) => pattern.test(path)) ?? PAGES[0];
  const part = PAGES.find(([pattern]) => pattern.test(path))?.[0].exec(path)[1];
  leave();
  for (const open of document.querySelectorAll('dialog[open]')) open.close(); // for example after "Back"
  view.open(false);
  view.title.textContent = title;
  for (const [key, link] of Object.entries(view.links)) if (key === menu) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  replace(view.main);
  leave = page(view.main, { part, state: () => state, title: (text) => { view.title.textContent = text; drawState(); }, refresh, ended: () => { ended = true; drawState(); } }) ?? (() => {});
  drawState();
  if (show.started) { view.main.focus({ preventScroll: true }); scrollTo(0, 0); }
  show.started = true;
}

async function begin() {
  const code = /^#code=([\w-]+)$/.exec(location.hash)?.[1];
  if (code) {
    try { await unlock(code); } catch (error) { if (!isUnlocked()) return locked(error.message); }
  }
  if (!isUnlocked()) return locked();
  view = frame();
  replace(root, view.shell);
  let timer = null;
  listen((event) => {
    if (event.type === 'offline') { offline = true; return drawState(); }
    timer ??= setTimeout(() => { timer = null; refresh(); }, 120); // many events in a row cause one request
    return undefined;
  });
  let shown = location.hash;
  addEventListener('hashchange', () => {
    if (/^#code=/.test(location.hash)) return location.reload();
    if (location.hash === shown) return undefined;
    if (leave.unsaved?.() && !window.confirm('Leave this playbook without saving your changes?')) { history.pushState(null, '', shown || '#/work'); return undefined; }
    shown = location.hash;
    return view && show();
  });
  await refresh();
  if (!isUnlocked()) return undefined;
  show();
  return follow();
}
addEventListener('locked', () => { view = null; locked(); });
begin().catch((error) => { console.error(error); replace(root, notice('The page could not be shown. Load it again.', true)); });

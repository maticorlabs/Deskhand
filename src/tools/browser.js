import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NeedsApproval } from '../core/executor.js';
import { StepError } from '../errors.js';
import { categoryOfLabel, judgeLabel } from '../policy/actions.js';
import { KnownSites, LINKEDIN_PAGES_PER_DAY, isLinkedIn, linkedInRule, siteKey, webAddress } from '../policy/sites.js';
import { endWatch, hasOtherTarget, markHidden, setBox, watchRefusals } from '../browser/page-scripts.js';
import { originOf } from '../browser/session.js';
import { findButton, findField, findOption, matchProfile } from '../browser/match.js';
import { generatePassword, siteOrigin } from '../security/vault.js';

const TEXT_LIMIT = 60_000;
const allow = { level: 'allow', category: 'change' };
const read = { level: 'allow', category: 'read' };
const credentialField = { type: 'string', minLength: 1, maxLength: 60, description: 'Name of a stored credential. You never see its values.' };
const today = () => new Date().toISOString().slice(0, 10);

/** The user names that this job has used are shown as such, not in clear text. */
const users = (ctx) => (ctx.state.users ??= new Map());
function hideUsers(text, ctx) {
  let result = text;
  for (const [user, credential] of users(ctx)) if (user.length >= 4) result = result.replaceAll(user, `[user name of ${credential}]`);
  return result;
}

const sites = (ctx) => (ctx.state.sites ??= new KnownSites(ctx.job.goal));
const isWeb = (address) => /^https?:/i.test(address);

/**
 * True if Claude knows something that this site must not learn unseen: a mail, a file, a window, another site.
 * What else stands in a conversation of the Claude desktop app is not known here, so there it is always true.
 * An unchecked playbook gets values that the person has entered, so there it is always true as well.
 */
const knowsMore = (ctx, origin) => ['claude', 'playbook'].includes(ctx.job.kind) || ctx.state.private?.size > 0 || [...(ctx.state.pages ?? [])].some((page) => siteKey(page) !== siteKey(origin));

/** The complete name stands in the goal. */
const isNamed = (name, goal) => name.length > 2 && new RegExp(`(^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'iu').test(goal ?? '');

/** Remembers which site Claude has read and which links stood there. */
function remember(page, frames, ctx) {
  (ctx.state.pages ??= new Set()).add(originOf(page.url()));
  const links = ctx.state.links ??= new Set();
  for (const frame of frames) for (const { href } of frame.buttons) if (href && links.size < 20_000) links.add(href);
}

/**
 * Before Claude enters something: scripts of a site can read it at once, long before a form is sent.
 * So a site that was reached over a link or a redirect needs a yes first, and so does every text after Claude has read other contents.
 * `stored` is the name of form data of the person: Claude does not know the values, but the site would.
 * It is asked for once for each site, unless the goal itself names this form data.
 */
function mustBeKnown(page, frame, entries, ctx, stored = null) {
  if (!ctx.careful) return;
  const origin = originOf(frame.url.startsWith('about:') ? page.url() : frame.url);
  const known = isWeb(origin) && sites(ctx).has(origin);
  if (known && (stored ? isNamed(stored, ctx.job.goal) : !knowsMore(ctx, origin))) return;
  const mark = JSON.stringify(stored ? ['profile', origin, stored] : ['enter', origin, entries]);
  // Texts are agreed for this step, which can fill fields of several sites; form data for the whole job.
  const agreed = stored ? ctx.state.agreed ??= new Set() : ctx.agreed ??= new Set();
  if (ctx.grant?.facts === mark) {
    agreed.add(mark);
    if (isWeb(origin)) sites(ctx).add(origin);
  }
  if (agreed.has(mark)) return;
  throw new NeedsApproval({
    level: 'ask', category: 'send', title: 'Enter data on this site?', facts: mark,
    reason: known && stored ? `${ctx.chooser ?? 'Claude'} wants to enter your form data "${stored}" here. The site can read it at once, also before a form is sent.` : known ? 'Other contents were read before, and parts of them could be in this text. The site can read what is entered at once, also before a form is sent.' : 'The page was reached over a link or by itself. The site can read what is entered at once, also before a form is sent.',
    details: [{ label: 'Site', value: origin }, { label: 'Page', value: page.url() }, ...entries.map(([label, value]) => ({ label, value, ...(value.length > 120 ? { kind: 'long' } : {}) }))], ruleKey: !isWeb(origin) ? null : stored ? `profile:${origin}|${stored.toLowerCase()}` : `enter:${origin}`,
  });
}

/** The form as this button sends it. */
const sendingForm = (frame, button) => ({ ...frame.forms[button.form], ...(button.action === undefined ? {} : { action: button.action }), ...(button.method === undefined ? {} : { method: button.method }) });

/** A password goes only to the site it belongs to and never into an address. */
function checkSending({ action, method }, frame, target) {
  const to = originOf(new URL(action, frame.url).href);
  if (to !== target) throw new StepError(`The sign-in form sends its data to ${to}, not to ${target}. Nothing was entered.`);
  if (method === 'get') throw new StepError('The sign-in form would put the password into the address. Nothing was entered.', 'Let the person sign in.');
}

const fieldLine = (field) => {
  const parts = [`"${field.label || field.name || field.id}"`, field.type];
  if (field.required) parts.push('required');
  if (field.options) parts.push(`entries: ${field.options.filter(Boolean).slice(0, 40).join(' | ')}`);
  if (field.value) parts.push(`= ${JSON.stringify(field.value.slice(0, 500))}`);
  return `- ${parts.join(', ')}`;
};

function describeForms(frames) {
  const lines = [];
  for (const frame of frames) {
    if (frame.fields.length) lines.push('Fields:', ...frame.fields.map(fieldLine));
    const buttons = frame.buttons.filter((button) => button.kind !== 'link' && button.label);
    if (buttons.length) lines.push('Buttons:', ...buttons.slice(0, 60).map((button) => `- "${button.label}"${button.enabled ? '' : ' (switched off)'}`));
  }
  return lines.join('\n');
}

const TASKS = {
  captcha: 'Please solve the check "I am not a robot" in the browser window of Deskhand, then continue here.',
  code: 'Please enter the one-time code in the browser window of Deskhand and confirm it there, then continue here.',
};

/** A CAPTCHA or one-time code is a matter for the person: show the page and wait. `sending`: a form is about to be sent. */
async function checkForPerson(page, ctx, sending = false) {
  for (let i = 0; i < 3; i++) {
    const frames = await ctx.browser.scan(page);
    const code = !sending && frames.some((frame) => frame.fields.some((field) => field.code && !field.value));
    // A check inside a form is solved after filling, because it is valid only for a short time.
    const captcha = frames.some((frame) => frame.captcha) && (sending || !frames.some((frame) => frame.fields.length));
    if (!captcha && !code) return frames;
    if (i === 2) break;
    await ctx.browser.toFront(page);
    await ctx.askPerson({ title: captcha ? TASKS.captcha : TASKS.code, details: [{ label: 'Page', value: page.url() }] });
    await ctx.browser.settle(page);
  }
  throw new StepError('The page still waits for the person.', 'Solve the check or enter the code in the browser window, then run the step again.');
}

function countLinkedIn(address, ctx) {
  if (!isLinkedIn(address) || ctx.counted) return;
  if (!ctx.store.countUp('linkedin', today(), LINKEDIN_PAGES_PER_DAY)) {
    throw new StepError(`The limit of ${LINKEDIN_PAGES_PER_DAY} LinkedIn pages for today is reached.`, 'It protects your account. You can go on by hand.');
  }
  ctx.counted = true;
}

async function pageReport(page, ctx, start) {
  // A link, a redirect or "back" can end on LinkedIn, although the step was not judged as one for LinkedIn.
  if (isLinkedIn(page.url()) && ctx.grant?.category !== 'linkedin') {
    countLinkedIn(page.url(), ctx);
    return { text: [start, 'The browser is now on LinkedIn. The page was not read, because every step on LinkedIn needs its own question.', `Address: ${page.url()}`].filter(Boolean).join('\n'), value: page.url(), foreign: 'address of a web page' };
  }
  const frames = await checkForPerson(page, ctx);
  remember(page, frames, ctx);
  const notes = ctx.browser.takeNotes();
  if (frames.some((frame) => frame.captcha)) notes.push('The form has an "I am not a robot" check. The person is asked to solve it before the form is sent.');
  const text = await ctx.browser.text(page);
  const forms = describeForms(frames);
  const report = [start, `Page: ${await page.title()}`, `Address: ${page.url()}`, ...notes, '', text.slice(0, 4000) + (text.length > 4000 ? '\n(There is more text; read the page for all of it.)' : ''), forms && `\n${forms}`].filter((part) => part !== undefined && part !== '').join('\n');
  return { text: hideUsers(report, ctx), value: page.url(), foreign: `web page ${new URL(page.url()).host}` };
}

/** Adds a picture of the page to failures, so that the person can see what went wrong. */
const withPicture = (work) => async (input, ctx) => {
  try { return await work(input, ctx); } catch (error) {
    if (error instanceof StepError && !ctx.signal.aborted) {
      const picture = await ctx.browser.failurePicture();
      if (picture) {
        error.picture = ctx.pictureName();
        writeFileSync(join(ctx.config.paths.pictures, error.picture), picture);
      }
      error.message = hideUsers(error.message, ctx);
    }
    throw error;
  }
};

const onPage = (ctx, work) => ctx.browser.use(ctx.signal, work);

/** Finds a button in all frames; the exact page address, button and form content are what is approved. */
async function locate(page, ctx, choose) {
  const frames = await ctx.browser.scan(page);
  const problems = [];
  for (const frame of frames) {
    try { return describeTarget(page, frame, choose(frame), ctx); } catch (error) { problems.push(error); }
  }
  throw problems.find((error) => /Several/.test(error.message)) ?? problems[0];
}

function describeTarget(page, frame, button, ctx) {
  const form = button.form >= 0 ? sendingForm(frame, button) : null;
  const fields = form ? frame.fields.filter((field) => field.form === button.form) : button.inForm || button.kind === 'button' ? frame.fields : [];
  const values = fields.filter((field) => field.value && field.value !== 'no').map((field) => ({ label: field.label || field.name, value: hideUsers(field.value, ctx), ...(field.value.length > 120 ? { kind: 'long' } : {}) }));
  const missing = fields.filter((field) => field.required && (field.value === '' || field.value === 'no')).map((field) => field.label || field.name);
  return {
    frame, button, form, fields, missing, values,
    details: [
      { label: 'Page', value: page.url() }, ...(frame.main ? [] : [{ label: 'Embedded page', value: frame.url }]),
      { label: button.kind === 'link' ? 'Link' : 'Button', value: button.label || '(without a name)' },
      ...(form && leaves(form.action, frame) ? [{ label: 'Goes to', value: form.action }] : []), ...(button.href && leaves(button.href, frame) ? [{ label: 'Goes to', value: button.href }] : []), ...values,
    ],
    facts: [page.url(), frame.url, button.kind, button.label, button.href ?? null, form, fields.map((field) => [field.label, field.name, field.value])],
  };
}

const leaves = (address, frame) => { try { return new URL(address, frame.url).origin !== (frame.origin ?? originOf(frame.url)); } catch { return true; } };

export function judgeTarget(target, page, ctx) {
  const { button, form, fields, details, facts, missing } = target;
  const host = new URL(target.frame.url).host;
  const words = categoryOfLabel(button.label);
  const warnings = missing.length ? [`These required fields are empty: ${missing.join(', ')}.`] : [];
  const special = linkedInRule(page.url(), ctx);
  if (special) {
    const composer = /^(start a post|create a post|beitrag beginnen|write article)$/i.test(button.label.trim());
    if (special.level === 'refuse') return special;
    if (words && !composer && button.kind !== 'link') return { level: 'refuse', category: 'linkedin', reason: `On LinkedIn you press "${button.label}" yourself.`, hint: 'Everything is prepared in the browser window. LinkedIn does not allow software to act for members.' };
    return { ...special, title: 'Press this on LinkedIn?', reason: 'Every step on LinkedIn is asked for.', details, facts };
  }
  const judgement = judgeLabel(button.label, { careful: ctx.careful, plain: ['link', 'plain'].includes(button.kind) });
  const sends = button.kind === 'submit' && !(form?.method === 'get' && !leaves(form.action, target.frame) && judgement.level === 'allow' && !fields.some((field) => field.secret));
  if (judgement.level === 'allow' && !sends) {
    if (!ctx.careful || !button.href || !isWeb(button.href) || !leaves(button.href, target.frame) || sites(ctx).has(originOf(button.href))) return { ...judgement, facts };
    return { level: 'ask', category: 'read', title: 'Open this site?', reason: 'The link leads to another site.', details, warnings, facts, ruleKey: `open:${originOf(button.href)}` };
  }
  const category = words ?? (sends ? 'submit' : judgement.category);
  return {
    level: 'ask', category, title: sends && ['submit', 'change'].includes(category) ? 'Send this form?' : judgement.title ?? 'Send this form?',
    reason: sends ? 'This button sends the form.' : judgement.reason, details, warnings, facts,
    ruleKey: category === 'pay' || fields.some((field) => field.card) ? null : `press:${host}|${new URL(target.frame.url).pathname}|${button.kind}|${button.label.toLowerCase()}`,
  };
}

/** Carries out a press and finds out whether the page has really sent something. Fails if the browser refused fields of the form. */
async function observed(page, target, element, work) {
  let sent = false;
  const context = page.context();
  const seen = (request) => { if (request.isNavigationRequest() || ['fetch', 'xhr'].includes(request.resourceType())) sent = true; };
  const watch = ['submit', 'button'].includes(target.button.kind) ? await element.evaluateHandle(watchRefusals) : null;
  context.on('request', seen);
  let result;
  try { result = await work(); } finally { context.off('request', seen); }
  // After the page has changed there is nothing to ask any more, and nothing was refused.
  const refused = await watch?.evaluate(endWatch).catch(() => []) ?? [];
  if (refused.length) throw new StepError(`The form was not sent, because the browser does not accept these fields yet: ${refused.map((name) => `"${name}"`).join(', ')}.`, 'Fill in these fields and send the form again.');
  return { result, sent };
}

/** Presses a button and says whether something was sent. Without approval, a form that the page wants to send is held back and becomes a question. */
async function press(choose, page, ctx) {
  let target = await locate(page, ctx, choose);
  const same = ctx.grant && JSON.stringify(ctx.grant.facts) === JSON.stringify(target.facts);
  const judgement = judgeTarget(target, page, ctx);
  if (judgement.level === 'refuse') throw new NeedsApproval(judgement);
  if (judgement.level === 'ask' && !same) throw new NeedsApproval(judgement);
  if (target.button.kind === 'submit' && target.frame.captcha) {
    await checkForPerson(page, ctx, true);
    const again = await locate(page, ctx, choose);
    if (JSON.stringify(again.facts) !== JSON.stringify(target.facts)) throw new NeedsApproval({ ...judgeTarget(again, page, ctx), level: 'ask', title: 'The form has changed. Send it?' });
    target = again;
  }
  if (target.button.href) {
    const to = new URL(target.button.href);
    if (['http:', 'https:'].includes(to.protocol)) webAddress(to.href, ctx.port());
    countLinkedIn(to.href, ctx);
  }
  const element = await target.frame.element(target.button.at);
  const click = async () => {
    const opened = target.button.window ? page.context().waitForEvent('page', { timeout: 5000 }).catch(() => null) : null;
    await element.click();
    await opened;
  };
  if (same) {
    if (target.button.href && isWeb(target.button.href)) sites(ctx).add(originOf(target.button.href));
    return (await observed(page, target, element, () => ctx.browser.approved(page, click))).sent;
  }
  const { result: held, sent } = await observed(page, target, element, () => ctx.browser.guarded(page, click));
  if (held) {
    throw new NeedsApproval({
      ...judgement, category: 'submit', title: 'Send this form?', reason: 'The page wants to send data after this press. It was held back.',
      details: [...target.details, { label: 'Goes to', value: held.url }], facts: target.facts,
      ruleKey: isLinkedIn(page.url()) || target.fields.some((field) => field.card) ? null : `press:${new URL(target.frame.url).host}|${new URL(target.frame.url).pathname}|${target.button.kind}|${target.button.label.toLowerCase()}`,
    });
  }
  return sent;
}

/** The page that the browser shows after an action; a new window may have taken over. */
const current = (ctx, report) => onPage(ctx, async (page) => { await ctx.browser.settle(page); return report(page); });

async function enter(frame, field, value, ctx) {
  if (field.card) throw new StepError(`"${field.label}" asks for card or account data. Deskhand does not enter that.`, 'Let the person fill it in.');
  if (field.code) throw new StepError(`"${field.label}" asks for a one-time code. Deskhand does not enter that.`, 'Let the person enter it.');
  if (field.secret) throw new StepError(`"${field.label}" is a password field.`, 'Use a stored credential.');
  if (field.type === 'file') throw new StepError(`"${field.label}" expects a file. Deskhand does not upload files in this version.`);
  if (field.type === 'radio') {
    const at = field.choices[field.options.indexOf(findOption(field.options, value))];
    if (!await (await frame.element(at)).evaluate(setBox, true)) throw new StepError(`"${value}" could not be selected.`);
    return;
  }
  const element = await frame.element(field.at);
  if (field.type === 'checkbox') {
    if (!/^(yes|no|true|false|on|off)$/i.test(value.trim())) throw new StepError(`"${field.label}" is a tick box. Use "yes" or "no".`);
    const wanted = /^(yes|true|on)$/i.test(value.trim());
    if (!await element.evaluate(setBox, wanted)) throw new StepError(`"${field.label}" could not be changed.`);
    return;
  }
  if (field.type === 'list') { await element.selectOption({ index: field.options.indexOf(findOption(field.options, value)) }); return; }
  try { await element.fill(value, { timeout: 5000 }); } catch (error) {
    if (/Malformed value|Cannot type text/i.test(error.message)) throw new StepError(`"${value}" does not fit the field "${field.label}" (${field.type}).`, field.type === 'date' ? 'Use the form 2026-12-31.' : undefined);
    throw error;
  }
}

/** Types a credential into fields of exactly the site it belongs to. */
async function enterSecret(frame, field, value, origin) {
  const element = await frame.element(field.at);
  // The handle belongs to one document. When the page changes, it becomes invalid and nothing can be typed with it.
  if (originOf((await element.ownerFrame())?.url()) !== origin) throw new StepError('The page changed, so nothing was entered.');
  await element.evaluate(markHidden);
  await element.fill(value);
}

function assertSite(page, frames, target) {
  const origin = new URL(page.url()).origin;
  if (origin !== target) throw new StepError(`The open page belongs to ${origin}, but the credential belongs to ${target}. Nothing was entered.`, 'If this is really the right page, store a credential for its address.');
  return frames.filter((frame) => frame.origin === target);
}

const signInFields = (frames) => {
  for (const frame of frames) {
    const password = frame.fields.find((field) => field.type === 'password' && field.enabled && !field.code);
    const texts = frame.fields.filter((field) => ['text', 'email', 'tel'].includes(field.type) && field.enabled && !field.code && (!password || field.form === password.form));
    const user = texts.find((field) => /username|email/.test(field.auto)) ?? texts.find((field) => /user|e-?mail|login|benutzer|account|name/i.test(`${field.label} ${field.name} ${field.id}`)) ?? (password ? texts.filter((field) => field.at < password.at).pop() : null);
    if (password || user) return { frame, password, user };
  }
  return null;
};

export const browserTools = [
  {
    name: 'browser_open', group: 'Browser', title: 'Open a web page',
    description: 'Opens a web address in Deskhand\'s own browser window and returns text, fields and buttons of the page. A site that is new in this job is shown to the person first.',
    schema: { type: 'object', required: ['address'], properties: { address: { type: 'string', minLength: 1, maxLength: 4000, description: 'For example https://portal.example/register' } } },
    sentence: (input) => `Open ${input.address.slice(0, 150)}`,
    assess(input, ctx) {
      const url = webAddress(input.address, ctx.port());
      const special = linkedInRule(url.href, ctx);
      if (special) return special.level === 'refuse' ? special : { ...special, title: 'Open LinkedIn?', reason: 'Every step on LinkedIn is asked for.', details: [{ label: 'Address', value: url.href }] };
      const known = sites(ctx).has(url.origin);
      // An address can carry contents to the site, so one that Claude has put together is shown as soon as Claude knows something else.
      const free = sites(ctx).isGiven(url) || ctx.state.links?.has(url.href) || !knowsMore(ctx, url.origin);
      if (!ctx.careful || (known && free)) return read;
      return { level: 'ask', category: 'read', title: known ? 'Open this address?' : 'Open this site?', details: [{ label: 'Address', value: url.href }], facts: url.href, ruleKey: free ? `open:${url.origin}` : `address:${url.href}`,
        reason: free ? `${ctx.chooser ?? 'Claude'} chose this address. Opening a page also tells the site the address with everything in it.` : `${ctx.chooser ?? 'Claude'} knows other contents and put this address together itself. The site learns everything that stands in it.` };
    },
    run: withPicture(async (input, ctx) => {
      const url = webAddress(input.address, ctx.port());
      countLinkedIn(url.href, ctx);
      return ctx.browser.use(ctx.signal, async (page) => {
        const answer = await page.goto(url.href, { waitUntil: 'domcontentloaded' });
        await ctx.browser.settle(page);
        sites(ctx).add(url.origin);
        (ctx.state.links ??= new Set()).add(url.href);
        const status = answer?.status() ?? 200;
        return pageReport(page, ctx, status >= 400 ? `The site answered with an error (${status}).` : undefined);
      }, { open: true });
    }),
  },
  {
    name: 'browser_read', group: 'Browser', title: 'Read the page',
    description: 'Reads the open page: its text, its fields and buttons, or its links.',
    schema: { type: 'object', properties: { part: { type: 'string', enum: ['text', 'form', 'links'], default: 'text' } } },
    sentence: (input) => ({ text: 'Read the page', form: 'Read fields and buttons', links: 'Read the links' }[input.part] ?? 'Read the page'),
    assess(input, ctx) {
      const special = linkedInRule(ctx.browser.address, ctx);
      if (!special) return read;
      return special.level === 'refuse' ? special : { ...special, title: 'Read this LinkedIn page?', reason: 'Every step on LinkedIn is asked for.', details: [{ label: 'Address', value: ctx.browser.address }], facts: ctx.browser.address };
    },
    run: withPicture((input, ctx) => onPage(ctx, async (page) => {
      let text;
      if (input.part === 'text') { text = await ctx.browser.text(page); remember(page, [], ctx); }
      else {
        const frames = await ctx.browser.scan(page);
        remember(page, frames, ctx);
        text = input.part === 'form' ? describeForms(frames) : frames.flatMap((frame) => frame.buttons.filter((button) => button.kind === 'link')).map((link) => `${link.label || '(no text)'} -> ${link.href}`).join('\n');
      }
      text = hideUsers(text || '(nothing)', ctx);
      const cut = text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}\n(The page is longer and was cut off here.)` : text;
      return { text: `${await page.title()}\n${page.url()}\n\n${cut}`, value: text.slice(0, TEXT_LIMIT), foreign: `web page ${new URL(page.url()).host}` };
    })),
  },
  {
    name: 'browser_fill', group: 'Browser', title: 'Fill fields',
    description: 'Fills fields of the open page by their labels: text, lists, radio buttons and tick boxes ("yes" or "no"). It does not send the form. Not for passwords, one-time codes and card data.',
    schema: { type: 'object', required: ['fields'], properties: { fields: { type: 'object', minItems: 1, maxProperties: 60, additionalProperties: { type: 'string', maxLength: 20000 }, description: 'Label of the field as key, its value as value.' } } },
    sentence: (input) => `Fill ${Object.keys(input.fields ?? {}).slice(0, 6).join(', ')}`,
    assess(input, ctx) {
      const special = linkedInRule(ctx.browser.address, ctx);
      if (!special) return allow;
      return special.level === 'refuse' ? special : { ...special, title: 'Prepare this text on LinkedIn?', reason: 'You press the last button yourself.', facts: ctx.browser.address,
        details: [{ label: 'Address', value: ctx.browser.address }, ...Object.entries(input.fields).map(([label, value]) => ({ label, value, kind: 'long' }))] };
    },
    run: withPicture((input, ctx) => onPage(ctx, async (page) => {
      const done = [];
      const held = await ctx.browser.guarded(page, async () => {
        for (const [label, value] of Object.entries(input.fields)) {
          const frames = await ctx.browser.scan(page); // again each time, because fields can appear while filling
          let found = null; let problem = null;
          for (const frame of frames) { try { found = { frame, field: findField(frame.fields, label) }; break; } catch (error) { if (!problem || /Several/.test(error.message)) problem = error; } }
          if (!found) throw problem;
          mustBeKnown(page, found.frame, Object.entries(input.fields), ctx);
          await enter(found.frame, found.field, value, ctx);
          done.push(found.field.label || label);
        }
      });
      return { text: `Filled: ${done.join(', ')}.${held ? ' The page wanted to send the form by itself; this was held back.' : ''}`, foreign: 'labels of a web page' };
    })),
  },
  {
    name: 'browser_fill_profile', group: 'Browser', title: 'Fill the form with stored data',
    description: 'Fills the open form with a named set of form data (name, company, address and so on), matched by labels. With "credential" it also fills new password fields and the user name. It does not send the form and reports which fields stayed empty.',
    schema: { type: 'object', required: ['profile'], properties: { profile: { type: 'string', minLength: 1, maxLength: 60, description: 'Name of the form data.' }, credential: credentialField } },
    sentence: (input) => `Fill the form with "${input.profile}"`,
    assess(input, ctx) {
      if (!ctx.store.profiles.byName(input.profile)) throw new StepError(`There is no form data named "${input.profile}".`, `Existing: ${ctx.store.profiles.list().map((profile) => profile.name).join(', ') || 'none yet. Add it under Form data.'}`);
      const special = linkedInRule(ctx.browser.address, ctx);
      return special ? { level: 'refuse', category: 'linkedin', reason: 'Stored form data is not used on LinkedIn.' } : allow;
    },
    run: withPicture((input, ctx) => onPage(ctx, async (page) => {
      const profile = ctx.store.profiles.byName(input.profile);
      const filled = []; let open = [];
      const credential = input.credential ? ctx.vault.find(input.credential) : null;
      const held = await ctx.browser.guarded(page, async () => {
        const frames = await ctx.browser.scan(page);
        if (credential) {
          for (const frame of assertSite(page, frames, credential.target)) {
            for (const { form } of frame.fields.filter((field) => field.type === 'password' && field.form >= 0)) {
              checkSending(frame.forms[form], frame, credential.target);
              for (const button of frame.buttons.filter((item) => item.kind === 'submit' && item.form === form)) checkSending(sendingForm(frame, button), frame, credential.target);
            }
          }
          const mark = `password:${credential.target}|${credential.name}`;
          if (ctx.grant?.facts === mark) (ctx.agreed ??= new Set()).add(mark);
          if (ctx.careful && !ctx.agreed?.has(mark) && !ctx.state.created?.has(credential.name)) {
            throw new NeedsApproval({ level: 'ask', category: 'signin', title: 'Enter this stored password here?', reason: 'The password was not made in this job. The site can read it as soon as it is entered.', facts: mark,
              details: [{ label: 'Site', value: credential.target }, { label: 'Page', value: page.url() }, { label: 'Credential', value: credential.name }], ruleKey: null });
          }
        }
        const secret = credential && { frames: assertSite(page, frames, credential.target), ...await ctx.vault.open(credential.name, { kind: 'site', target: credential.target }) };
        if (secret) users(ctx).set(secret.username, credential.name);
        for (const frame of frames) {
          const taken = new Set();
          if (secret?.frames.includes(frame)) {
            for (const field of frame.fields.filter((item) => item.enabled && !item.code && !item.card)) {
              const isUser = field.type === 'text' && /\b(user ?name|user id|login name|benutzername)\b/i.test(field.label);
              if (field.type !== 'password' && !isUser) continue;
              await enterSecret(frame, field, isUser ? secret.username : secret.secret, credential.target);
              taken.add(field); filled.push(`${field.label} (from credential "${credential.name}")`);
            }
          }
          const result = matchProfile(frame.fields.filter((field) => !taken.has(field)), profile.fields);
          if (result.matches.length) mustBeKnown(page, frame, result.matches.map(({ field, value }) => [field.label || field.name, value]), ctx, profile.name);
          for (const { field, value } of result.matches) {
            try { await enter(frame, field, value, ctx); filled.push(field.label || field.name); } catch (error) {
              if (!(error instanceof StepError)) throw error;
              open.push({ ...field, note: error.message });
            }
          }
          open = open.concat(result.open, frame.fields.filter((field) => field.secret && !taken.has(field) && !field.value));
        }
      });
      if (!filled.length) throw new StepError('No field of this page fits the stored form data.', 'Read the fields and fill them one by one.');
      const rest = open.map((field) => `- "${field.label || field.name}"${field.required ? ' (required)' : ''}${field.note ? `: ${field.note}` : ''}`);
      return { text: `Filled ${filled.length} fields: ${filled.join(', ')}.${rest.length ? `\nNot filled:\n${rest.join('\n')}` : '\nEvery field is filled.'}${held ? '\nThe page wanted to send the form by itself; this was held back.' : ''}`, foreign: 'labels of a web page' };
    })),
  },
  {
    name: 'browser_click', group: 'Browser', title: 'Press a button or link',
    description: 'Presses a button or link of the open page by its text and returns the page afterwards. Anything that sends, orders, publishes, deletes or agrees is shown to the person first, with all values of the form.',
    schema: { type: 'object', required: ['text'], properties: { text: { type: 'string', minLength: 1, maxLength: 300, description: 'Text on the button or link.' }, kind: { type: 'string', enum: ['button', 'link'], description: 'If a button and a link have the same text.' }, position: { type: 'integer', minimum: 1, maximum: 200, description: 'Which one, counted from 1.' } } },
    sentence: (input) => `Press "${input.text}"`,
    assess: (input, ctx) => onPage(ctx, async (page) => judgeTarget(await locate(page, ctx, (frame) => findButton(frame.buttons, input)), page, ctx)),
    run: withPicture(async (input, ctx) => {
      await onPage(ctx, (page) => press((frame) => findButton(frame.buttons, input), page, ctx));
      return current(ctx, (page) => pageReport(page, ctx, `Pressed "${input.text}".`));
    }),
  },
  {
    name: 'browser_submit', group: 'Browser', title: 'Send the form',
    description: 'Sends the form of the open page with its main button, after the person has approved address and values. Fails if the browser or the page does not accept the values.',
    schema: { type: 'object', properties: {} },
    sentence: () => 'Send the form',
    assess: (input, ctx) => onPage(ctx, async (page) => judgeTarget(await locate(page, ctx, mainButton), page, ctx)),
    run: withPicture(async (input, ctx) => {
      const sent = await onPage(ctx, (page) => press(mainButton, page, ctx));
      if (!sent) throw new StepError('The button was pressed, but the page has not sent anything.', 'Read the page: it may say what is missing. A button that only leads to the next part of a form is pressed with "Press a button or link".');
      return current(ctx, (page) => pageReport(page, ctx, 'The form was sent.'));
    }),
  },
  {
    name: 'browser_sign_in', group: 'Browser', title: 'Sign in',
    description: 'Signs in on the open page with a stored credential. Works only on the exact address the credential belongs to. You never see the values.',
    schema: { type: 'object', required: ['credential'], properties: { credential: credentialField } },
    sentence: (input) => `Sign in with "${input.credential}"`,
    assess: (input, ctx) => onPage(ctx, async (page) => {
      const credential = ctx.vault.find(input.credential);
      if (credential.kind !== 'site') throw new StepError(`"${credential.name}" is a credential for mail, not for a site.`);
      if (isLinkedIn(page.url())) return { level: 'refuse', category: 'linkedin', reason: 'On LinkedIn you sign in yourself.', hint: 'Use "Let the person do something".' };
      const origin = new URL(page.url()).origin;
      if (origin !== credential.target) return { level: 'refuse', category: 'signin', reason: `The open page belongs to ${origin}, but the credential "${credential.name}" belongs to ${credential.target}. Nothing was entered.`, hint: 'Look closely at the address. If it is right, store a credential for it.' };
      return { level: 'ask', category: 'signin', title: 'Sign in here?', reason: 'User name and password are sent to this site.', facts: origin,
        details: [{ label: 'Site', value: origin }, { label: 'Credential', value: credential.name }], ruleKey: `signin:${origin}|${credential.name.toLowerCase()}` };
    }),
    run: withPicture(async (input, ctx) => {
      const credential = ctx.vault.find(input.credential);
      if (ctx.grant?.facts !== credential.target) throw new StepError('The sign-in was not approved for this site.');
      const opened = await ctx.vault.open(credential.name, { kind: 'site', target: credential.target });
      users(ctx).set(opened.username, credential.name);
      sites(ctx).add(credential.target);
      let sent = false;
      for (let stage = 0; stage < 3; stage++) {
        const again = await onPage(ctx, async (page) => {
          const frames = assertSite(page, await ctx.browser.scan(page), credential.target);
          const found = signInFields(frames);
          if (!found) {
            if (stage === 0) throw new StepError('This page has no sign-in fields.', 'Open the sign-in page first.');
            return false;
          }
          const { frame, password, user } = found;
          const form = (password ?? user).form;
          const buttons = frame.buttons.filter((button) => button.enabled && button.form === form);
          const button = buttons.find((item) => item.kind === 'submit') ?? frame.buttons.find((item) => item.enabled && ['button', 'submit'].includes(item.kind) && (categoryOfLabel(item.label) === 'signin' || /^(next|continue|weiter|suivant|siguiente)$/i.test(item.label)));
          if (password && form >= 0) checkSending(frame.forms[form], frame, credential.target);
          if (password && button?.kind === 'submit' && button.form >= 0) checkSending(sendingForm(frame, button), frame, credential.target);
          const last = await frame.element((password ?? user).at);
          if (password && !button && await last.evaluate(hasOtherTarget)) throw new StepError('It is not clear where the sign-in form sends its data. Nothing was entered.', 'Let the person sign in.');
          if (user && !(stage > 0 && user.value)) await enterSecret(frame, user, opened.username, credential.target);
          if (password) { await enterSecret(frame, password, opened.secret, credential.target); sent = true; }
          if (frame.captcha) await checkForPerson(page, ctx, true);
          await ctx.browser.approved(page, async () => (button ? (await frame.element(button.at)).click() : last.press('Enter')));
          await page.waitForTimeout(300);
          return !password;
        });
        if (!again) break;
      }
      if (!sent) throw new StepError('The page did not ask for the password.', 'Let the person sign in.');
      return current(ctx, async (page) => {
        const report = await pageReport(page, ctx, 'Signed in.');
        const frames = await ctx.browser.scan(page);
        if (frames.some((frame) => frame.origin === credential.target && frame.fields.some((field) => field.type === 'password' && field.enabled && !field.code))) {
          throw new StepError(`The site still shows the sign-in page, so the sign-in did not work. It says: ${hideUsers((await ctx.browser.text(page)).slice(0, 400), ctx)}`, `Check the credential "${credential.name}" under Sign-ins and mail.`);
        }
        return report;
      });
    }),
  },
  {
    name: 'credential_create', group: 'Browser', title: 'Create a password for a registration',
    description: 'Creates a stored credential with a new random password for the site of the open page, for a registration. Use it afterwards by name in browser_fill_profile.',
    schema: { type: 'object', required: ['name', 'username'], properties: { name: credentialField, username: { type: 'string', trim: true, minLength: 1, maxLength: 200, description: 'User name or e-mail address for the new account.' }, length: { type: 'integer', minimum: 12, maximum: 64, default: 20 } } },
    sentence: (input) => `Create the credential "${input.name}"`,
    assess: (input, ctx) => onPage(ctx, async (page) => {
      const origin = siteOrigin(page.url());
      if (isLinkedIn(origin)) return { level: 'refuse', category: 'linkedin', reason: 'Accounts on LinkedIn are created by the person.' };
      return { level: 'ask', category: 'signin', title: 'Store a new password for this site?', reason: 'Deskhand makes a random password and keeps it encrypted.', facts: origin,
        details: [{ label: 'Site', value: origin }, { label: 'Credential', value: input.name }, { label: 'User name', value: input.username }] };
    }),
    run: (input, ctx) => onPage(ctx, async (page) => {
      const origin = siteOrigin(page.url());
      if (ctx.grant?.facts !== origin) throw new StepError('The page changed since the approval, so nothing was stored.');
      sites(ctx).add(origin);
      const saved = await ctx.vault.save({ name: input.name, kind: 'site', target: origin, username: input.username, secret: generatePassword(input.length) });
      (ctx.state.created ??= new Set()).add(saved.name);
      return { text: `The credential "${saved.name}" for ${origin} is stored. Its password is known to nobody.`, value: saved.name };
    }),
  },
  {
    name: 'browser_picture', group: 'Browser', title: 'Take a picture of the page', description: 'Takes a picture of the visible part of the open page. Password and card fields are covered.',
    schema: { type: 'object', properties: {} },
    assess(input, ctx) {
      const special = linkedInRule(ctx.browser.address, ctx);
      return !special ? read : special.level === 'refuse' ? special : { ...special, title: 'Take a picture of this LinkedIn page?', reason: 'Every step on LinkedIn is asked for.', details: [{ label: 'Address', value: ctx.browser.address }], facts: ctx.browser.address };
    },
    run: (input, ctx) => onPage(ctx, async (page) => {
      const picture = await ctx.browser.picture(page); const name = ctx.pictureName();
      writeFileSync(join(ctx.config.paths.pictures, name), picture);
      return { text: `Picture of ${page.url()}`, picture: name, image: { type: 'image/png', data: picture.toString('base64') }, foreign: 'picture of a web page' };
    }),
  },
  {
    name: 'browser_back', group: 'Browser', title: 'Go back one page', description: 'Goes back to the previous page.',
    schema: { type: 'object', properties: {} },
    assess: (input, ctx) => (linkedInRule(ctx.browser.address, ctx)?.level === 'refuse' ? linkedInRule(ctx.browser.address, ctx) : read),
    run: withPicture((input, ctx) => onPage(ctx, async (page) => {
      if (!await page.goBack({ waitUntil: 'domcontentloaded' })) throw new StepError('There is no previous page.');
      await ctx.browser.settle(page);
      return pageReport(page, ctx, 'Went back.');
    })),
  },
  {
    name: 'browser_close', group: 'Browser', title: 'Close the browser', description: 'Closes Deskhand\'s browser window. Signed-in sites stay signed in for the next time.',
    schema: { type: 'object', properties: {} },
    assess: () => read,
    async run(input, ctx) { await ctx.browser.close(); return { text: 'The browser is closed.' }; },
  },
];

function mainButton(frame) {
  const forms = frame.forms.map((form, index) => ({ index, filled: frame.fields.filter((field) => field.form === index && field.value && field.value !== 'no').length, button: frame.buttons.find((button) => button.form === index && button.kind === 'submit') }));
  const best = forms.filter((form) => form.button).sort((a, b) => b.filled - a.filled)[0];
  if (!best) throw new StepError('This page has no form with a send button.', 'Read the page and press the right button by its text.');
  if (!best.button.enabled) throw new StepError(`The button "${best.button.label}" is switched off at the moment.`, 'A required field may still be empty.');
  return best.button;
}

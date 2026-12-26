import test from 'node:test';
import assert from 'node:assert/strict';
import { findButton, findField, findOption, kindOfField, matchProfile } from '../../src/browser/match.js';
import { KnownSites, isLinkedIn, linkedInRule, webAddress } from '../../src/policy/sites.js';
import { browserTools, judgeTarget } from '../../src/tools/browser.js';

const field = (label, more = {}) => ({ label, name: '', id: '', auto: '', type: 'text', value: '', enabled: true, required: false, secret: false, card: false, ...more });

test('fields are recognised by label, autocomplete and name', () => {
  const kinds = [['Company name *', 'company'], ['E-Mail-Adresse', 'email'], ['Your business e-mail', 'email'], ['Contact person', 'full_name'], ['Vorname', 'first_name'], ['Straße und Hausnummer', 'street'],
    ['PLZ', 'postal_code'], ['ZIP / Postal code', 'postal_code'], ['Company website', 'website'], ['VAT ID', 'vat_number'], ['Mobile number', 'phone'], ['Country/Region', 'country'], ['State', 'state'], ['City', 'city'], ['Town / City', 'city'], ['Ort', 'city'],
    ['User name', null], ['Coupon code', null], ['Address line 2', null], ['How did you hear about us?', null], ['Search', null]];
  for (const [label, kind] of kinds) assert.equal(kindOfField(field(label)), kind, label);
  assert.equal(kindOfField(field('Wie heißt du?', { auto: 'section-a given-name' })), 'first_name');
  assert.equal(kindOfField(field('*', { name: 'companyName' })), 'company');
});

test('stored data fills only what fits and never secrets', () => {
  const fields = [field('Company'), field('Name'), field('Customer number'), field('Password', { type: 'password', secret: true }), field('Card number', { card: true }), field('E-mail', { enabled: false }), field('Budget', { required: true }),
    field('Newsletter by e-mail', { type: 'checkbox', value: 'no' })];
  const { matches, open } = matchProfile(fields, { company: 'Example Ltd', first_name: 'Ada', last_name: 'Test', email: 'a@example.test', 'Customer number': '77', phone: '' });
  assert.deepEqual(matches.map(({ field: { label }, value }) => [label, value]), [['Company', 'Example Ltd'], ['Name', 'Ada Test'], ['Customer number', '77']]);
  assert.deepEqual(open.map((item) => item.label), ['Budget', 'Newsletter by e-mail']);
});

test('unclear fields, entries and buttons are explained', () => {
  const fields = [field('First name'), field('Last name'), field('City', { name: 'town' })];
  assert.equal(findField(fields, 'town').label, 'City');
  assert.throws(() => findField(fields, 'name'), /Several fields/);
  assert.throws(() => findField(fields, 'Fax'), /no field "Fax"/);
  assert.equal(findOption(['Austria', 'Germany'], 'germany'), 'Germany');
  assert.throws(() => findOption(['North A', 'North B'], 'North'), /Several entries/);
  assert.throws(() => findOption(['A'], ''), /not in the list/);
  const buttons = [{ at: 0, label: 'Send', kind: 'submit', enabled: true }, { at: 1, label: 'Send later', kind: 'button', enabled: true }, { at: 2, label: 'More', kind: 'link', href: 'a', enabled: true }, { at: 3, label: 'More', kind: 'link', href: 'a', enabled: true }, { at: 4, label: 'Edit', kind: 'button', enabled: true }, { at: 5, label: 'Edit', kind: 'button', enabled: true }];
  assert.equal(findButton(buttons, { text: 'send' }).at, 0);
  assert.equal(findButton(buttons, { text: 'More' }).at, 2);
  assert.throws(() => findButton(buttons, { text: 'Edit' }), /Several/);
  assert.equal(findButton(buttons, { text: 'Edit', position: 2 }).at, 5);
});

test('addresses are checked', () => {
  assert.equal(webAddress('portal.example/register', 4870).href, 'https://portal.example/register');
  assert.equal(webAddress('localhost:3000/a', 4870).href, 'http://localhost:3000/a');
  for (const wrong of ['file:///c:/x', 'javascript:alert(1)', 'data:text/html,x', 'https://user:pw@site.example', 'http://localhost:4870/', 'http://127.0.0.1:4870', 'http://127.1:4870', 'http://[::1]:4870', 'http://2130706433:4870', 'http://0.0.0.0:4870']) assert.throws(() => webAddress(wrong, 4870), Error, wrong);
});

test('LinkedIn: only prepared, always asked, never scheduled', () => {
  assert.ok(isLinkedIn('https://www.linkedin.com/feed') && isLinkedIn('https://de.linkedin.com.') && !isLinkedIn('https://linkedin.com.evil.example') && !isLinkedIn('https://notlinkedin.com'));
  const url = 'https://www.linkedin.com/in/someone';
  assert.equal(linkedInRule(url, { scheduled: true }).level, 'refuse');
  const target = (label, kind = 'button') => ({ button: { label, kind }, frame: { url }, form: null, fields: [], details: [], facts: [label], missing: [] });
  const page = { url: () => url };
  for (const label of ['Connect', 'Follow', 'Send', 'Post', 'Message Ada: Send now', 'Like']) assert.equal(judgeTarget(target(label), page, {}).level, 'refuse', label);
  for (const label of ['Start a post', 'Show more']) {
    const judgement = judgeTarget(target(label), page, {});
    assert.equal(judgement.level, 'ask'); assert.equal(judgement.ruleKey, null);
  }
});

test('a site counts as named in the goal only with its whole name', () => {
  const known = (goal, origin) => new KnownSites(goal).has(origin);
  assert.ok(known('Read https://portal.example.com/news.', 'https://portal.example.com'));
  assert.ok(known('Open Example.com, then stop', 'https://www.example.com'));
  assert.ok(known('Read www.example.com.', 'https://example.com'));
  for (const [goal, origin] of [['Read partnerexample.com', 'https://example.com'], ['Read example.com', 'https://ample.com'], ['Read example.com', 'https://le.com'], ['Read example.com.evil.example', 'https://example.com'],
    ['Write to info@example.com', 'https://example.com'], ['Read example.com', 'https://evil.example.com'], ['', 'https://example.com'], ['Read exampleXcom', 'https://example.com']]) assert.ok(!known(goal, origin), `${goal} / ${origin}`);
  const sites = new KnownSites(null);
  sites.add('http://shop.example');
  assert.ok(sites.has('https://www.shop.example') && !sites.has('https://other.example') && !sites.has('http://shop.example:8080'));
});

test('an address is given only if it stands in the goal or carries nothing', () => {
  const sites = new KnownSites('Read https://news.example/a?b=1, then (shop.example/list).');
  for (const given of ['https://news.example/a?b=1', 'https://shop.example/list', 'https://news.example/', 'https://other.example']) assert.ok(sites.isGiven(new URL(given)), given);
  for (const own of ['https://news.example/a?b=1&c=secret', 'https://news.example/a', 'https://news.example/?q=secret', 'https://news.example/#secret']) assert.ok(!sites.isGiven(new URL(own)), own);
});

test('LinkedIn is not read when a step ends there unexpectedly', async () => {
  const back = browserTools.find((tool) => tool.name === 'browser_back');
  let counted = 0;
  const page = { goBack: async () => ({}), url: () => 'https://www.linkedin.com/feed/', title: () => { throw new Error('must not be read'); } };
  const browser = { use: (signal, work) => work(page), settle: async () => {}, scan: () => { throw new Error('must not be read'); }, text: () => { throw new Error('must not be read'); } };
  const ctx = { browser, grant: null, state: {}, job: { goal: null }, careful: false, signal: new AbortController().signal, store: { countUp: () => ++counted } };
  assert.match((await back.run({}, ctx)).text, /was not read/);
  assert.equal(counted, 1);
});

test('Claude is asked before a link leads to a site that is not approved', () => {
  const page = { url: () => 'https://news.example/' };
  const link = (href) => ({ button: { label: 'Read more', kind: 'link', href }, frame: { url: page.url(), origin: 'https://news.example' }, form: null, fields: [], details: [{ label: 'Goes to', value: href }], facts: [href], missing: [] });
  const claude = { careful: true, job: { goal: 'Read news.example' }, state: {} };
  assert.equal(judgeTarget(link('https://news.example/2'), page, claude).level, 'allow');
  const asked = judgeTarget(link('https://evil.example/?q=1'), page, claude);
  assert.deepEqual([asked.level, asked.ruleKey, asked.details[0].value], ['ask', 'open:https://evil.example', 'https://evil.example/?q=1']);
  assert.equal(judgeTarget(link('https://evil.example/'), page, { careful: false, job: { goal: null }, state: {} }).level, 'allow', 'a playbook was written by the person');
});

test('a search form that goes to another site is asked for', () => {
  const page = { url: () => 'https://news.example/' };
  const search = (action) => ({ button: { label: 'Search', kind: 'submit' }, frame: { url: page.url(), origin: 'https://news.example' }, form: { method: 'get', action }, fields: [], details: [], facts: [], missing: [] });
  assert.equal(judgeTarget(search('https://news.example/find'), page, { careful: false }).level, 'allow');
  assert.equal(judgeTarget(search('https://collect.example/find'), page, { careful: false }).level, 'ask');
});

test('buttons that send are always asked for, payments without a rule', () => {
  const page = { url: () => 'https://shop.example/cart' };
  const target = (label, kind, more = {}) => ({ button: { label, kind }, frame: { url: page.url() }, form: { method: 'post' }, fields: [], details: [], facts: [], missing: [], ...more });
  assert.equal(judgeTarget(target('Next', 'submit'), page, { careful: false }).level, 'ask');
  assert.equal(judgeTarget(target('Search', 'submit', { form: { method: 'get' } }), page, { careful: true }).level, 'allow');
  assert.equal(judgeTarget(target('Buy now', 'submit'), page, {}).ruleKey, null);
  assert.match(judgeTarget(target('Send', 'submit', { missing: ['E-mail'] }), page, {}).warnings[0], /E-mail/);
});

// Starts Deskhand with invented data in a temporary folder, to look at the interface. Nothing real is touched.
// Usage: npm run demo -- [port]   It ends by itself after 15 minutes.
import { testServer } from '../test/support/client.js';
import { testSite } from '../test/support/site.js';

const ends = [];
const t = { after: (work) => ends.push(work) };
const site = await testSite(t);
const { app } = await testServer(t, { PORT: process.argv[2] ?? '4875' });
app.profiles.save({ name: 'Example Ltd', fields: { company: 'Example Ltd', full_name: 'Alex Example', email: 'office@example.test', phone: '+43 1 2345', street: 'Main Street 1', postal_code: '1010', city: 'Vienna', country: 'Austria' } });
await app.vault.save({ kind: 'site', name: 'Supplier portal', target: site.origin, username: site.user, secret: site.pass });
const id = (name) => app.store.playbooks.byName(name).id;
app.scheduler.save({ playbook_id: id('Check this PC'), kind: 'weekdays', time: '08:30' });
app.playbooks.run(id('Check this PC'), {});
app.play([{ tool: 'read_file', input: { path: 'missing.txt' } }], {}, { title: 'Read a file that does not exist' });
app.play([
  { tool: 'browser_open', input: { address: `${site.origin}/register` } }, { tool: 'browser_fill_profile', input: { profile: 'Example Ltd' } }, { tool: 'browser_submit', input: {} },
], {}, { title: 'Register at the supplier portal' });
// Every code opens one page.
for (let i = 0; i < 6; i++) console.log(`http://127.0.0.1:${app.config.port || process.argv[2] || 4875}/#code=${app.access.createCode()}`);
const end = async () => { for (const work of ends.reverse()) await work(); process.exit(0); };
process.on('SIGINT', end);
setTimeout(end, 15 * 60_000);

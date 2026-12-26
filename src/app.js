import { join } from 'node:path';
import { Planner } from './ai/planner.js';
import { BrowserSession } from './browser/session.js';
import { loadConfig } from './config.js';
import { Approvals } from './core/approvals.js';
import { Bridge } from './core/bridge.js';
import { startCleanUp } from './core/cleanup.js';
import { Engine } from './core/engine.js';
import { Events } from './core/events.js';
import { addExamples } from './core/examples.js';
import { Executor } from './core/executor.js';
import { Logger } from './core/logger.js';
import { Playbooks } from './core/playbooks.js';
import { Profiles } from './core/profiles.js';
import { Scheduler } from './core/scheduler.js';
import { Settings } from './core/settings.js';
import { MailAccounts } from './mail/accounts.js';
import { MailClient } from './mail/client.js';
import { prepareDataFolder } from './platform/data-folder.js';
import { Helper } from './platform/helper.js';
import { allowedPath } from './security/paths.js';
import { Redactor } from './security/redactor.js';
import { Vault } from './security/vault.js';
import { Store } from './store/db.js';
import { Tools } from './tools/index.js';
import { Access } from './web/access.js';
import { createRoutes } from './web/routes.js';
import { createWebServer } from './web/server.js';

const PUBLIC = join(import.meta.dirname, '..', 'public');

/** Creates and connects all parts. The returned object is the running program. */
export async function createApp(config = loadConfig()) {
  // Order of the parts: storage, services for steps, executor and engine, web interface.
  const folder = await prepareDataFolder(config.paths, config.data);
  const redactor = new Redactor();
  const logger = new Logger(config.paths.log, redactor);
  if (!folder.protectedNow) logger.error('The rights of the data folder could not be limited to this user.');
  const store = new Store(config.paths.database);
  store.jobs.interruptAll();
  const events = new Events();
  const settings = new Settings({ store, paths: config.paths });
  const helper = new Helper({ logger });
  const vault = new Vault({ store, helper, redactor });
  const approvals = new Approvals({ store, settings, events, redactor });
  const tools = new Tools();
  const profiles = new Profiles({ store });
  const mailAccounts = new MailAccounts({ store, vault });
  const mail = new MailClient({ accounts: mailAccounts });
  const browser = new BrowserSession({ config, settings, logger });
  let port = config.port;
  const services = {
    config, store, settings, helper, vault, logger, browser, mail, mailAccounts, port: () => port,
    allowedPath: (path) => allowedPath(path, settings.fileRules(config.data)),
  };
  const executor = new Executor({ store, tools, approvals, events, redactor, logger, services });
  // An invisible browser serves nobody after the last job. A visible one stays open for the person.
  const onIdle = async () => { if (config.headless && !config.keepBrowser) await browser.close(); };
  const engine = new Engine({ store, executor, events, logger, redactor, onIdle });
  const playbooks = new Playbooks({ store, tools, engine });
  addExamples({ store, playbooks });
  const planner = new Planner({ store, settings, vault, tools, executor, profiles, mailAccounts, config, redactor, logger });
  engine.setRunner('goal', (run) => planner.run(run));
  const bridge = new Bridge({ engine, store, tools, config });
  const scheduler = new Scheduler({ store, playbooks, engine, events, logger });
  let endCleanUp = () => {};
  const access = new Access({ store });
  const app = {
    config, store, access, events, logger, redactor, settings, profiles, helper, vault, browser, mail, mailAccounts, approvals, tools, executor, engine, planner, bridge, playbooks, scheduler, services,
    /** Set by the program entry: ends the process. */
    onShutdown: null,
    async start(wanted = config.port) {
      port = await web.listen(wanted);
      endCleanUp = startCleanUp({ store, settings, config, logger });
      scheduler.start();
      logger.info(`Started on port ${port}.`);
      return port;
    },
    async close() {
      scheduler.close();
      endCleanUp();
      await engine.close();
      await browser.close();
      await web.close();
      helper.close();
      store.close();
    },
  };
  const web = createWebServer({ port: config.port, folder: PUBLIC, routes: createRoutes(app), access, redactor, logger, events });
  return app;
}

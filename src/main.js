import { loadConfig } from './config.js';
import { prepareDataFolder } from './platform/data-folder.js';
import { setTimeout as pause } from 'node:timers/promises';
import { call, isAlive, openPage, publish, release, reserve, running } from './platform/instance.js';

const [command = 'start', ...options] = process.argv.slice(2);

/** Opens the page unlocked. The one-time code is behind the #, so it is never sent to a server or written to a log. */
function show(port, code) {
  const address = `http://127.0.0.1:${port}/#code=${code}`;
  if (process.env.DESKHAND_NO_OPEN === '1') console.log(`Open this address: ${address}`);
  else openPage(address);
}

async function start(config) {
  const other = await running(config.paths.runtime);
  if (other) {
    console.log(`Deskhand is already running on http://127.0.0.1:${other.port}`);
    if (options.includes('--open')) show(other.port, (await call(other, 'POST', '/session/code')).code);
    return;
  }
  const folder = await prepareDataFolder(config.paths, config.data);
  if (!await reserve(config.paths.runtime)) throw new Error('another Deskhand is just starting or ending with this data folder. Try again in a moment.');
  let app;
  try {
    const { createApp } = await import('./app.js'); // not needed by the other commands, which answer faster without it
    app = await createApp(config);
    if (folder.foreign) app.store.log.add('access', 'The data folder existed before the first start. Its rights were not changed, so check that other users of this PC cannot read it.');
    if (!folder.protectedNow) app.logger.error('The rights of the data folder could not be limited to this user.');
    let port;
    try { port = await app.start(); } catch (error) {
      if (!['EADDRINUSE', 'EACCES'].includes(error.code) || process.env.PORT) throw error;
      port = await app.start(0); // the usual port belongs to another program; any free one will do
    }
    publish(config.paths.runtime, port, app.access.bridgeToken);
    console.log(`Deskhand is running on http://127.0.0.1:${port}`);
    if (options.includes('--open')) {
      console.log('Keep this window open while you use Deskhand. Close it, or run stop.cmd, to end the program.');
      show(port, app.access.createCode());
    }
  } catch (error) {
    release(config.paths.runtime);
    await app?.close().catch(() => {});
    throw error;
  }
  let ending = false;
  const end = async () => {
    if (ending) return;
    ending = true;
    setTimeout(() => process.exit(1), 8000).unref();
    await app.close().catch((error) => app.logger.error('Closing', error));
    release(config.paths.runtime);
    process.exit(0);
  };
  app.onShutdown = end;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(signal, end);
  // A fault in one job must not end the service for all others.
  process.on('uncaughtException', (error) => app.logger.error('Unexpected error', error));
  process.on('unhandledRejection', (error) => app.logger.error('Unexpected error', error));
}

const commands = {
  start,
  async open(config) {
    const other = await running(config.paths.runtime);
    if (!other) throw new Error('it is not running. Start it with start.cmd.');
    show(other.port, (await call(other, 'POST', '/session/code')).code);
  },
  async stop(config) {
    const other = await running(config.paths.runtime);
    if (!other) return void console.log('Deskhand is not running.');
    await call(other, 'POST', '/shutdown');
    for (let i = 0; i < 100 && isAlive(other.pid); i++) await pause(100);
    if (isAlive(other.pid)) throw new Error('it was told to end, but is still running after ten seconds.');
    console.log('Deskhand was ended.');
  },
  /** For the Claude desktop app. Standard output belongs to the protocol. */
  mcp: async (config) => new (await import('./mcp/server.js')).McpServer({ config }).listen(),
};

if (!commands[command]) {
  console.error(`Unknown command "${command.slice(0, 40)}". Known: ${Object.keys(commands).join(', ')}`);
  process.exit(2);
}
try { await commands[command](loadConfig()); } catch (error) {
  console.error(['EADDRINUSE', 'EACCES'].includes(error.code) && error.syscall === 'listen' ? 'The port is already in use. Close the other program or set PORT.' : `Deskhand could not do this: ${error.message}`);
  process.exit(1);
}

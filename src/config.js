import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { AppError } from './errors.js';

export const VERSION = '1.0.0';
export const DEFAULT_PORT = 4870;

export function loadConfig(env = process.env) {
  const port = env.PORT === undefined || env.PORT === '' ? DEFAULT_PORT : Number(env.PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new AppError(500, 'config', `PORT must be a whole number from 0 to 65535, not "${env.PORT}".`);
  }
  const local = env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const data = resolve(env.DESKHAND_DATA || join(local, 'Deskhand'));
  const browser = env.DESKHAND_BROWSER || '';
  if (browser && !['msedge', 'chrome'].includes(browser)) {
    throw new AppError(500, 'config', 'DESKHAND_BROWSER must be "msedge" or "chrome".');
  }
  const stepWait = Number(env.DESKHAND_STEP_WAIT || 25);
  if (!(stepWait >= 1 && stepWait <= 600)) throw new AppError(500, 'config', 'DESKHAND_STEP_WAIT must be a number of seconds from 1 to 600.');
  return {
    port,
    stepWait,
    data,
    browser,
    headless: env.DESKHAND_HEADLESS === '1',
    aiUrl: env.DESKHAND_AI_URL || '',
    paths: {
      database: join(data, 'deskhand.db'),
      runtime: join(data, 'runtime.json'),
      log: join(data, 'deskhand.log'),
      pictures: join(data, 'pictures'),
      browser: join(data, 'browser'),
      files: join(data, 'files'),
    },
  };
}

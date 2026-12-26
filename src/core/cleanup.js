import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const DAY = 86_400_000;

/** Removes jobs, pictures and log entries that are older than the chosen number of days. */
export function cleanUp({ store, settings, config, logger }, now = Date.now()) {
  const limit = now - settings.get('keepDays') * DAY;
  const time = new Date(limit).toISOString();
  const jobs = store.jobs.olderThan(time);
  store.transaction(() => { for (const id of jobs) store.jobs.remove(id); });
  store.log.removeBefore(time);
  const gone = new Set(jobs.map(String));
  let pictures = 0;
  for (const name of readdirSync(config.paths.pictures)) {
    const path = join(config.paths.pictures, name);
    try {
      if (!gone.has(name.split('-')[0]) && statSync(path).mtimeMs >= limit) continue;
      rmSync(path);
      pictures++;
    } catch (error) { logger.error(`Clean-up of ${name}`, error); }
  }
  if (jobs.length) store.log.add('cleanup', `${jobs.length} old jobs were removed.`);
  return { jobs: jobs.length, pictures };
}

/** Once at the start and then once a day. */
export function startCleanUp(services) {
  const work = () => { try { cleanUp(services); } catch (error) { services.logger.error('Clean-up', error); } };
  work();
  const timer = setInterval(work, DAY);
  timer.unref();
  return () => clearInterval(timer);
}

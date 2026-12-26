import { existsSync, mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { userInfo } from 'node:os';

const systemFolder = () => join(process.env.SystemRoot || 'C:\\Windows', 'System32');

/** Creates the data folder; a new one is readable only for this user, SYSTEM and administrators. */
export async function prepareDataFolder(paths, data) {
  const isNew = !existsSync(data);
  // A folder that was there before Deskhand used it: its rights belong to someone else and stay as they are.
  const foreign = !isNew && !existsSync(paths.database) && !existsSync(paths.files);
  mkdirSync(data, { recursive: true });
  let protectedNow = true;
  if (isNew) {
    const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${userInfo().username}` : userInfo().username;
    protectedNow = await new Promise((done) => {
      execFile(join(systemFolder(), 'icacls.exe'), [data, '/inheritance:r', '/grant:r',
        `${user}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'], { windowsHide: true, timeout: 15000 }, (error) => done(!error));
    });
  }
  for (const folder of [paths.pictures, paths.browser, paths.files]) mkdirSync(folder, { recursive: true });
  return { isNew, protectedNow, foreign };
}

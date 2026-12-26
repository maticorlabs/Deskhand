import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, basename, parse } from 'node:path';
import { StepError } from '../errors.js';

const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;

const inside = (root, path) => {
  const way = relative(root.toLowerCase(), path.toLowerCase());
  return way === '' || (!way.startsWith('..') && !isAbsolute(way));
};

/** The real location: links are followed as far as the path exists. */
function realLocation(path) {
  const missing = [];
  let current = path;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) throw new StepError(`The drive of "${path}" does not exist.`);
    missing.unshift(basename(current));
    current = parent;
  }
  return join(realpathSync.native(current), ...missing);
}

/**
 * Returns the absolute path if it is really inside an allowed folder, otherwise throws.
 * Relative paths are taken from the first allowed folder. `denied` folders win, except `free` ones inside.
 */
export function allowedPath(input, { roots, denied = [], free = [] }) {
  const text = String(input).trim().replace(/\//g, '\\');
  if (!text) throw new StepError('The file path is empty.');
  if (/^\\\\/.test(text)) throw new StepError('Network and device paths are not allowed.');
  if (/^[a-z]:(?!\\)/i.test(text)) throw new StepError(`"${text}" cannot be used as a file name. Write the full path, for example C:\\Folder\\note.txt.`);
  if (!roots.length) throw new StepError('No folder is allowed yet.', 'Add a folder in Settings under Folders.');
  const absolute = isAbsolute(text) && /^[a-z]:\\/i.test(text) ? resolve(text) : resolve(roots[0], text);
  const drive = parse(absolute).root;
  for (const part of absolute.slice(drive.length).split('\\')) {
    if (DEVICE.test(part) || /[<>:"|?*\u0000-\u001f]/.test(part) || /[. ]$/.test(part)) {
      throw new StepError(`"${part}" cannot be used as a file name.`);
    }
  }
  const real = realLocation(absolute);
  const realRoots = roots.filter((root) => existsSync(root)).map((root) => realpathSync.native(root));
  const isFree = free.some((folder) => existsSync(folder) && inside(realpathSync.native(folder), real));
  const isDenied = denied.some((folder) => existsSync(folder) && inside(realpathSync.native(folder), real));
  if (!realRoots.some((root) => inside(root, real)) || (isDenied && !isFree)) {
    throw new StepError(`"${absolute}" is outside the allowed folders.`, 'Allowed folders are set in Settings under Folders.');
  }
  return real;
}

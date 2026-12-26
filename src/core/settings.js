import { existsSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { InputError } from '../errors.js';
import { check } from './schema.js';

/** Settings that the person can change, with limits and defaults. */
export const SETTINGS = {
  type: 'object',
  properties: {
    folders: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 3, maxLength: 240 }, default: [] },
    approvalMinutes: { type: 'integer', minimum: 1, maximum: 720, default: 30 },
    keepDays: { type: 'integer', minimum: 1, maximum: 3650, default: 90 },
    browser: { type: 'string', enum: ['msedge', 'chrome'], default: 'msedge' },
    model: { type: 'string', enum: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'], default: 'claude-opus-5-6' },
    maxSteps: { type: 'integer', minimum: 5, maximum: 300, default: 60 },
    maxTokens: { type: 'integer', minimum: 20000, maximum: 5000000, default: 600000 },
    guideDone: { type: 'boolean', default: false },
  },
};

export class Settings {
  constructor({ store, paths }) {
    this.store = store;
    this.paths = paths;
  }

  get(key) { return this.store.settings.get(key, structuredClone(SETTINGS.properties[key].default)); }

  all() { return Object.fromEntries(Object.keys(SETTINGS.properties).map((key) => [key, this.get(key)])); }

  change(input) {
    const known = Object.fromEntries(Object.entries(SETTINGS.properties).map(([key, { default: _, ...rest }]) => [key, rest]));
    const values = check({ type: 'object', properties: known }, input);
    if (values.folders) values.folders = [...new Set(values.folders.map((folder) => this.#folder(folder)))];
    this.store.transaction(() => { for (const [key, value] of Object.entries(values)) this.store.settings.set(key, value); });
    return this.all();
  }

  #folder(folder) {
    const text = folder.trim();
    if (/^[\\/]{2}/.test(text) || !isAbsolute(text) || !/^[a-z]:/i.test(text)) throw new InputError('Give the full path of a folder on this PC, for example C:\\Work.', 'folders');
    const path = resolve(text);
    if (!existsSync(path) || !statSync(path).isDirectory()) throw new InputError(`The folder "${path}" does not exist.`, 'folders');
    if (/^[a-z]:\\$/i.test(path) || path.toLowerCase().startsWith((process.env.SystemRoot || 'C:\\Windows').toLowerCase())) {
      throw new InputError('A whole drive or the Windows folder cannot be allowed.', 'folders');
    }
    return path;
  }

  /** The rules for file paths; the first folder is where relative paths begin. */
  fileRules(dataFolder) {
    return { roots: [this.paths.files, ...this.get('folders')], denied: [dataFolder], free: [this.paths.files] };
  }
}

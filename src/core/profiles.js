import { AppError, notFound } from '../errors.js';
import { check } from './schema.js';

export const PROFILE = {
  type: 'object', required: ['name', 'fields'],
  properties: {
    name: { type: 'string', trim: true, minLength: 1, maxLength: 60 },
    fields: { type: 'object', maxProperties: 60, additionalProperties: { type: 'string', maxLength: 2000 } },
  },
};

/** Named sets of data for forms. */
export class Profiles {
  constructor({ store }) { this.store = store; }

  list() { return this.store.profiles.list(); }

  save(input, id) {
    const profile = check(PROFILE, input);
    const same = this.store.profiles.byName(profile.name);
    if (id && !this.store.profiles.get(id)) throw notFound('The form data');
    if (same && same.id !== id) throw new AppError(409, 'name_taken', `There already is form data named "${profile.name}".`, 'name');
    return id ? this.store.profiles.update(id, profile) : this.store.profiles.create(profile);
  }

  remove(id) { if (!this.store.profiles.remove(id)) throw notFound('The form data'); }
}

import { StepError } from '../errors.js';

export const NAME = '^[a-z][a-z0-9_]{0,39}$';
const PLACE = /\{\{\s*([a-z][a-z0-9_.]*)\s*\}\}/gi;

const two = (value) => String(value).padStart(2, '0');

/** Names that are always available, in local time. */
export function builtIn(date = new Date()) {
  const today = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return { today, now: `${today} ${two(date.getHours())}:${two(date.getMinutes())}` };
}

/** All names used in a text or structure. */
export function namesIn(value, found = new Set()) {
  if (typeof value === 'string') for (const match of value.matchAll(PLACE)) found.add(match[1].toLowerCase());
  else if (value && typeof value === 'object') for (const item of Object.values(value)) namesIn(item, found);
  return found;
}

/** Fills {{name}} and {{steps.name}} into all texts. A filled-in value is never searched again. */
export function fill(value, values) {
  if (typeof value === 'string') {
    return value.replace(PLACE, (_, name) => {
      const key = name.toLowerCase();
      if (!Object.hasOwn(values, key)) throw new StepError(`The value "${name}" is not known at this step.`);
      return String(values[key]);
    });
  }
  if (Array.isArray(value)) return value.map((item) => fill(item, values));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item, values)]));
  return value;
}

/** For program code: the place becomes a variable, so that a value can never become part of the command. */
export function fillCode(code, values) {
  const used = {};
  const text = code.replace(PLACE, (_, name) => {
    const key = name.toLowerCase();
    if (!Object.hasOwn(values, key)) throw new StepError(`The value "${name}" is not known at this step.`);
    const variable = `dh_${key.replace(/\./g, '_')}`;
    used[variable] = String(values[key]);
    return `\${${variable}}`;
  });
  return { code: text, values: used };
}

/** Numbers and yes/no fields that were given as text, for example from a parameter. */
export function convert(schema, input) {
  const result = { ...input };
  for (const [key, part] of Object.entries(schema.properties ?? {})) {
    if (typeof result[key] !== 'string') continue;
    if (['integer', 'number'].includes(part.type) && /^-?\d+(\.\d+)?$/.test(result[key].trim())) result[key] = Number(result[key]);
    if (part.type === 'boolean' && /^(true|yes|false|no)$/i.test(result[key].trim())) result[key] = /^(true|yes)$/i.test(result[key].trim());
  }
  return result;
}

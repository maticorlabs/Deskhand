import { InputError } from '../errors.js';

/**
 * Checks a value against a small part of JSON Schema: type, properties, required, enum, limits,
 * items and additionalProperties. Objects accept no unknown fields unless the schema says so.
 * Returns a clean copy with defaults filled in.
 */
export function check(schema, value, field = '') {
  const name = field || 'input';
  const fail = (text) => { throw new InputError(`${name} ${text}`, name); };

  if (value === undefined && 'default' in schema) return structuredClone(schema.default);
  if (value === null && schema.nullable) return null;
  if (schema.enum && !schema.enum.includes(value)) fail(`must be one of: ${schema.enum.join(', ')}.`);

  switch (schema.type) {
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('must be an object.');
      const at = (key) => (field ? `${field}.${key}` : key);
      const result = {};
      for (const key of Object.keys(value)) {
        if (Object.hasOwn(schema.properties ?? {}, key)) continue;
        if (!schema.additionalProperties) throw new InputError(`"${at(key).slice(0, 80)}" is not a known field.`, at(key).slice(0, 80));
        if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new InputError(`"${key}" is not allowed as a name.`, key);
        if (key.length > 100) fail('has a name that is too long.');
        result[key] = check(schema.additionalProperties, value[key], at(key));
      }
      if (schema.maxProperties !== undefined && Object.keys(value).length > schema.maxProperties) fail(`may have at most ${schema.maxProperties} entries.`);
      for (const [key, part] of Object.entries(schema.properties ?? {})) {
        const given = Object.hasOwn(value, key) ? value[key] : undefined;
        if (given === undefined && !('default' in part)) {
          if (schema.required?.includes(key)) throw new InputError(`${at(key)} is missing.`, at(key));
          continue;
        }
        result[key] = check(part, given, at(key));
      }
      return result;
    }
    case 'array': {
      if (!Array.isArray(value)) fail('must be a list.');
      if (value.length < (schema.minItems ?? 0)) fail(`needs at least ${schema.minItems} entries.`);
      if (value.length > (schema.maxItems ?? 1000)) fail(`may have at most ${schema.maxItems ?? 1000} entries.`);
      return value.map((item, index) => check(schema.items, item, `${name}[${index}]`));
    }
    case 'string': {
      if (typeof value !== 'string') fail('must be text.');
      const text = schema.trim ? value.trim() : value;
      if (text.length < (schema.minLength ?? 0)) fail(schema.minLength === 1 ? 'must not be empty.' : `needs at least ${schema.minLength} characters.`);
      if (text.length > (schema.maxLength ?? 20000)) fail(`may have at most ${schema.maxLength ?? 20000} characters.`);
      if (text.includes('\0')) fail('contains a character that is not allowed.');
      if (schema.pattern && !new RegExp(schema.pattern, 'u').test(text)) fail(schema.patternHint ?? 'has the wrong format.');
      return text;
    }
    case 'integer':
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) fail('must be a number.');
      if (schema.type === 'integer' && !Number.isInteger(value)) fail('must be a whole number.');
      if (value < (schema.minimum ?? -Infinity)) fail(`must be at least ${schema.minimum}.`);
      if (value > (schema.maximum ?? Infinity)) fail(`must be at most ${schema.maximum}.`);
      return value;
    }
    case 'boolean':
      if (typeof value !== 'boolean') fail('must be true or false.');
      return value;
    case 'any': // checked later by the owner of the value; only the size is limited here
      if (JSON.stringify(value).length > 200_000) fail('is too large.');
      return value;
    default:
      throw new Error(`Unknown schema type ${schema.type}`);
  }
}

/** The same schema without our own additions, as Claude and MCP clients expect it. */
export function toJsonSchema(schema) {
  const { trim, patternHint, nullable, maxProperties, ...rest } = schema;
  if (rest.properties) {
    rest.properties = Object.fromEntries(Object.entries(rest.properties).map(([key, part]) => [key, toJsonSchema(part)]));
  }
  if (rest.items) rest.items = toJsonSchema(rest.items);
  if (rest.type === 'object') rest.additionalProperties = rest.additionalProperties ? toJsonSchema(rest.additionalProperties) : false;
  return rest;
}

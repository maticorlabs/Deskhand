/** Replaces known secrets in everything that leaves the program: results, log, answers, AI messages. */
export class Redactor {
  #secrets = new Map();

  /** Registers a secret in the forms in which it could appear. Short values would destroy normal text. */
  add(label, value) {
    if (typeof value !== 'string' || value.length < 4) return;
    const json = JSON.stringify(value).slice(1, -1);
    const html = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const url = encodeURIComponent(value);
    const forms = [
      value, json, html, html.replace(/'/g, '&#39;'), url, url.replace(/%20/g, '+'),
      Buffer.from(value, 'utf8').toString('base64').replace(/=+$/, ''),
      Buffer.from(value, 'utf16le').toString('base64').replace(/=+$/, ''),
    ];
    for (const form of forms) if (form.length >= 4) this.#secrets.set(form, `[hidden: ${label}]`);
    this.#order = [...this.#secrets.keys()].sort((a, b) => b.length - a.length);
  }

  #order = [];

  clean(text) {
    if (typeof text !== 'string') return text;
    let result = text;
    for (const secret of this.#order) {
      if (result.includes(secret)) result = result.replaceAll(secret, () => this.#secrets.get(secret));
    }
    return result;
  }

  /** The same for all texts inside an object or list, names included. */
  cleanAll(value) {
    if (typeof value === 'string') return this.clean(value);
    if (Array.isArray(value)) return value.map((item) => this.cleanAll(item));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [this.clean(key), this.cleanAll(item)]));
    }
    return value;
  }
}

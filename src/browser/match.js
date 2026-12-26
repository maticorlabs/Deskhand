import { StepError } from '../errors.js';

/** Known kinds of personal and company data with the words forms use for them. The order decides between partial matches. */
export const KINDS = [
  { key: 'email', title: 'E-mail', auto: ['email'], words: ['email', 'e mail', 'email address', 'e mail address', 'mail address', 'mail', 'courriel', 'correo electrónico', 'correo', 'e mail adresse', 'mailadresse'] },
  { key: 'phone', title: 'Phone', auto: ['tel', 'tel-national'], words: ['phone', 'phone number', 'telephone', 'telephone number', 'mobile', 'mobile number', 'mobile phone', 'cell phone', 'telefon', 'telefonnummer', 'handy', 'mobilnummer', 'téléphone', 'teléfono', 'telefono'] },
  { key: 'website', title: 'Website', auto: ['url'], words: ['website', 'web site', 'homepage', 'company website', 'internet address', 'webseite', 'site web', 'sitio web'] },
  { key: 'vat_number', title: 'VAT number', auto: [], words: ['vat', 'vat number', 'vat id', 'tax id', 'tax number', 'gst number', 'gstin', 'ust id', 'ust idnr', 'umsatzsteuer id', 'steuernummer', 'nif', 'partita iva'] },
  { key: 'postal_code', title: 'Postal code', auto: ['postal-code'], words: ['postal code', 'postcode', 'post code', 'zip', 'zip code', 'pin code', 'pincode', 'plz', 'postleitzahl', 'code postal', 'código postal', 'cap'] },
  { key: 'street', title: 'Street and number', auto: ['street-address', 'address-line1'], words: ['street', 'street address', 'street and number', 'address', 'address line 1', 'address 1', 'company address', 'straße', 'strasse', 'straße und hausnummer', 'anschrift', 'adresse', 'dirección', 'indirizzo', 'rue'] },
  { key: 'city', title: 'City', auto: ['address-level2'], words: ['city', 'town', 'city town', 'town city', 'stadt', 'ort', 'ville', 'ciudad', 'città', 'plaats'] },
  { key: 'state', title: 'State or region', auto: ['address-level1'], words: ['state', 'region', 'province', 'county', 'state province', 'state region', 'bundesland', 'provincia'] },
  { key: 'country', title: 'Country', auto: ['country', 'country-name'], words: ['country', 'country region', 'land', 'pays', 'país', 'paese'] },
  { key: 'first_name', title: 'First name', auto: ['given-name'], words: ['first name', 'given name', 'forename', 'vorname', 'prénom', 'nombre', 'nome'] },
  { key: 'last_name', title: 'Last name', auto: ['family-name'], words: ['last name', 'surname', 'family name', 'nachname', 'nom', 'nom de famille', 'apellido', 'apellidos', 'cognome'] },
  { key: 'job_title', title: 'Position', auto: ['organization-title'], words: ['job title', 'position', 'role', 'title position', 'funktion', 'berufsbezeichnung', 'cargo', 'poste'] },
  { key: 'company', title: 'Company', auto: ['organization'], words: ['company', 'company name', 'organization', 'organisation', 'organization name', 'organisation name', 'business name', 'firm', 'employer', 'firma', 'firmenname', 'unternehmen', 'entreprise', 'société', 'empresa', 'azienda'] },
  { key: 'full_name', title: 'Full name', auto: ['name'], words: ['name', 'full name', 'your name', 'contact name', 'contact person', 'name of contact', 'vollständiger name', 'ihr name', 'ansprechpartner', 'nom complet', 'nombre completo'] },
];
const NEVER = /\b(user ?name|benutzername|login|search|suche|coupon|promo|gift|password|passwort|line 2|address 2|zusatz|suite|apartment|country code|extension|card|konto|account|captcha|code)\b/;

const normal = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const fromName = (text) => normal(text.replace(/([a-z])([A-Z])/g, '$1 $2'));
const hasWords = (text, words) => ` ${text} `.includes(` ${words} `);

/** The kind of data a field asks for, or null. */
export function kindOfField(field) {
  const auto = field.auto.split(/\s+/).pop();
  for (const kind of KINDS) if (auto && kind.auto.includes(auto)) return kind.key;
  const label = normal(field.label);
  for (const kind of KINDS) if (kind.words.includes(label)) return kind.key;
  if (NEVER.test(label.replace('postal code', 'postal').replace('zip code', 'zip').replace('pin code', 'pin').replace('post code', 'post'))) return null;
  if (field.type === 'email') return 'email';
  for (const name of [fromName(field.name), fromName(field.id)]) {
    if (!name) continue;
    for (const kind of KINDS) if (kind.words.includes(name) || name === normal(kind.key)) return kind.key;
  }
  for (const kind of KINDS) if (kind.words.some((words) => words.length > 3 && hasWords(label, words))) return kind.key;
  return null;
}

const TEXT_TYPES = new Set(['text', 'email', 'tel', 'url', 'search', 'number', 'date', 'text area', 'list']);

/** Which field gets which value of a profile. Nothing is guessed: what does not fit stays open. */
export function matchProfile(fields, profile) {
  const values = Object.fromEntries(Object.entries(profile).filter(([, value]) => value !== ''));
  if (!values.full_name && values.first_name && values.last_name) values.full_name = `${values.first_name} ${values.last_name}`;
  const known = new Set(KINDS.map((kind) => kind.key));
  const own = new Map(Object.entries(values).filter(([key]) => !known.has(key)).map(([key, value]) => [normal(key), value]));
  const matches = []; const open = [];
  for (const field of fields) {
    if (!field.enabled || field.secret || field.card || field.type === 'file') continue;
    const label = normal(field.label);
    if (own.has(label)) { matches.push({ field, value: own.get(label) }); continue; }
    const kind = TEXT_TYPES.has(field.type) ? kindOfField(field) : null;
    if (kind && values[kind]) matches.push({ field, value: values[kind] });
    else if (['', 'no'].includes(field.value) || field.empty) open.push(field);
  }
  return { matches, open };
}

/** Finds one field by its label. */
export function findField(fields, label) {
  const wanted = normal(label);
  const by = (test) => fields.filter((field) => field.enabled && test(field));
  let found = by((field) => normal(field.label) === wanted);
  if (!found.length) found = by((field) => [field.name, field.id].some((name) => name && name.toLowerCase() === label.trim().toLowerCase()));
  if (!found.length && wanted) found = by((field) => hasWords(normal(field.label), wanted));
  if (found.length === 1) return found[0];
  if (found.length) throw new StepError(`Several fields fit "${label}": ${found.map((field) => `"${field.label}"`).join(', ')}.`, 'Use the complete label or the internal name of the field.');
  throw new StepError(`There is no field "${label}" on this page.`, `Fields: ${fields.map((field) => field.label).filter(Boolean).slice(0, 25).join(', ') || 'none'}`);
}

/** Finds one entry of a list or radio group. */
export function findOption(options, value) {
  const wanted = normal(value);
  const exact = options.filter((option) => normal(option) === wanted);
  const found = exact.length ? exact : options.filter((option) => wanted && normal(option).startsWith(wanted));
  if (found.length === 1 || (exact.length && new Set(exact).size === 1)) return found[0];
  throw new StepError(found.length ? `Several entries fit "${value}": ${found.slice(0, 10).join(', ')}.` : `"${value}" is not in the list.`, `Entries: ${options.slice(0, 30).join(', ')}`);
}

/** Finds one button or link by its text. */
export function findButton(buttons, { text, kind, position }) {
  const wanted = normal(text);
  const raw = text.trim().toLowerCase();
  const usable = buttons.filter((button) => !kind || (kind === 'link' ? button.kind === 'link' : button.kind !== 'link'));
  let found = usable.filter((button) => (wanted ? normal(button.label) === wanted : button.label.toLowerCase() === raw));
  if (!found.length && wanted) found = usable.filter((button) => hasWords(normal(button.label), wanted));
  if (!found.length) throw new StepError(`There is no button or link "${text}" on this page.`, `Visible: ${[...new Set(usable.map((button) => button.label).filter(Boolean))].slice(0, 25).join(', ') || 'none'}`);
  if (position) {
    if (!found[position - 1]) throw new StepError(`There are only ${found.length} buttons or links "${text}".`);
    return found[position - 1];
  }
  const enabled = found.filter((button) => button.enabled);
  const targets = new Set(enabled.map((button) => button.href ?? button.at));
  if (enabled.length && targets.size === 1) return enabled[0];
  if (!enabled.length) throw new StepError(`"${found[0].label}" is switched off at the moment.`, 'A required field may still be empty.');
  throw new StepError(`Several buttons or links fit "${text}": ${enabled.slice(0, 10).map((button, index) => `${index + 1}. ${button.kind} "${button.label}"`).join(', ')}.`, 'Give the kind or the position.');
}

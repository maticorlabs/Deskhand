/** Creates an element. Texts become text nodes, never HTML. */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (name === 'class') element.className = value;
    else if (['value', 'checked', 'disabled', 'selected', 'open', 'hidden'].includes(name)) element[name] = value;
    else element.setAttribute(name, value === true ? '' : value);
  }
  element.append(...children.flat(3).filter((child) => child !== null && child !== undefined && child !== false && child !== ''));
  return element;
}

export const replace = (parent, ...children) => parent.replaceChildren(...children.flat(3).filter((child) => child !== null && child !== undefined && child !== false && child !== ''));

let last = 0;
export const newId = (word = 'id') => `${word}-${++last}`;

/** Label above, help below. `control` may be any input. Returns the wrapper with `showError`. */
export function field(label, control, help) {
  control.id ||= newId('field');
  const error = h('span', { class: 'error', id: newId('error'), hidden: true });
  const note = help && h('span', { class: 'help', id: newId('help') }, help);
  if (note) control.setAttribute('aria-describedby', note.id);
  const box = h('div', { class: 'field' }, h('label', { for: control.id }, label), control, note, error);
  box.showError = (text) => {
    error.textContent = text ?? '';
    error.hidden = !text;
    if (text) { control.setAttribute('aria-invalid', 'true'); control.setAttribute('aria-describedby', [note?.id, error.id].filter(Boolean).join(' ')); } else control.removeAttribute('aria-invalid');
  };
  return box;
}

export const input = (props = {}) => h('input', { type: 'text', autocomplete: 'off', ...props });
export const area = (props = {}) => h('textarea', { spellcheck: 'false', ...props });
export const select = (options, value, props = {}) => {
  const list = h('select', props, options.map(([key, text]) => h('option', { value: key }, text)));
  if (value !== undefined) list.value = value;
  return list;
};
export const button = (text, onclick, kind = '') => h('button', { type: 'button', class: kind, onclick }, text);
export const checkbox = (text, checked = false) => { const box = h('input', { type: 'checkbox', checked }); return { box, element: h('label', { class: 'check' }, box, text) }; };

/** Runs work for a button: locked meanwhile, errors go to `failed`. */
export async function busy(control, work, failed) {
  if (control.disabled) return;
  control.disabled = true;
  try { await work(); } catch (error) { failed(error); } finally { control.disabled = false; }
}

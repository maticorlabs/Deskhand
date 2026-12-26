/* These functions are sent to the page and run there. They use nothing from outside. */

/** Collects forms, fields and buttons. Returns { elements, info }; elements stay in the page. */
export function scanPage() {
  const clean = (text) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const all = [];
  const walk = (root) => {
    for (const element of root.querySelectorAll('*')) {
      all.push(element);
      if (element.shadowRoot) walk(element.shadowRoot);
    }
  };
  walk(document);
  const visible = (element) => {
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && box.right > 0 && box.bottom + scrollY > 0
      && element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const textWithout = (element, control) => {
    const copy = element.cloneNode(true);
    for (const inner of copy.querySelectorAll('input,select,textarea,button,script,style')) inner.remove();
    return clean(copy.textContent) || (control ? '' : clean(element.textContent));
  };
  const labelOf = (control) => {
    const root = control.getRootNode();
    const named = (control.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map((id) => clean(root.getElementById?.(id)?.textContent)).filter(Boolean).join(' ');
    if (named) return named;
    if (control.getAttribute('aria-label')) return clean(control.getAttribute('aria-label'));
    const labels = [...(control.labels ?? [])].map((label) => textWithout(label, control)).filter(Boolean);
    if (labels.length) return labels.join(' ');
    return clean(control.placeholder || control.title || control.name || control.id);
  };
  const labelVisible = (control) => [...(control.labels ?? [])].some(visible);
  const elements = [];
  const forms = [];
  const formIndex = (control) => {
    if (!control.form) return -1;
    let index = forms.indexOf(control.form);
    if (index < 0) index = forms.push(control.form) - 1;
    return index;
  };
  // A button can send its form to another address, or in another way, than the form itself says.
  const sending = (control) => ({
    ...(control.hasAttribute('formaction') ? { action: control.formAction } : {}), ...(control.hasAttribute('formmethod') ? { method: control.formMethod.toLowerCase() } : {}),
  });
  const fields = []; const buttons = []; const radios = new Map();
  for (const control of all) {
    const tag = control.tagName;
    const editable = control.isContentEditable && !control.parentElement?.isContentEditable;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag) || editable) {
      const type = editable ? 'text area' : tag === 'SELECT' ? 'list' : tag === 'TEXTAREA' ? 'text area' : (control.type || 'text').toLowerCase();
      if (['submit', 'image', 'button', 'reset'].includes(type)) {
        if (visible(control)) buttons.push({ at: elements.push(control) - 1, label: clean(control.value || control.alt || control.getAttribute('aria-label') || (type === 'submit' ? 'Submit' : '')), kind: type === 'reset' ? 'button' : type === 'button' ? 'button' : 'submit', form: formIndex(control), enabled: !control.disabled, ...(['submit', 'image'].includes(type) ? sending(control) : {}) });
        continue;
      }
      if (type === 'hidden') continue;
      const box = ['checkbox', 'radio'].includes(type);
      if (!visible(control) && !(box && labelVisible(control)) && type !== 'file') continue;
      const auto = (control.getAttribute('autocomplete') ?? '').toLowerCase();
      const code = /one-time-code/.test(auto) || (/^(text|tel|number|password)$/.test(type) && /\b(otp|one[- ]time|verification code|security code|2fa|mfa|einmalcode|bestätigungscode)\b/i.test(`${labelOf(control)} ${control.name} ${control.id}`));
      const secret = type === 'password' || control.hasAttribute('data-deskhand-hidden') || /^cc-|current-password|new-password/.test(auto) || code;
      const base = { at: 0, label: labelOf(control), name: control.name ?? '', id: control.id ?? '', type, auto, form: formIndex(control), required: Boolean(control.required || control.getAttribute('aria-required') === 'true'), enabled: !control.disabled && !control.readOnly, secret, code, card: /^cc-(number|csc|exp)/.test(auto) || /\b(card number|cvc|cvv|kartennummer|iban)\b/i.test(labelOf(control)) };
      if (type === 'radio') {
        const key = `${base.form}|${control.name}`;
        let group = radios.get(key);
        if (!group) {
          const legend = control.closest('fieldset')?.querySelector('legend') ?? control.closest('[role=radiogroup]');
          const name = legend?.tagName === 'LEGEND' ? clean(legend.textContent) : clean(legend?.getAttribute('aria-label'));
          radios.set(key, group = { ...base, label: name || control.name, value: '', options: [], choices: [] });
          fields.push(group);
        }
        group.options.push(base.label || control.value);
        group.choices.push(elements.push(control) - 1);
        group.required ||= base.required;
        if (control.checked) group.value = base.label || control.value;
        continue;
      }
      base.at = elements.push(control) - 1;
      if (type === 'checkbox') base.value = control.checked ? 'yes' : 'no';
      else if (tag === 'SELECT') {
        base.options = [...control.options].slice(0, 400).map((option) => clean(option.textContent));
        base.value = [...control.selectedOptions].map((option) => clean(option.textContent)).join(', ');
        base.empty = control.value === '';
      } else base.value = secret ? (control.value ? '(hidden)' : '') : String(editable ? control.innerText : control.value).slice(0, 20000);
      fields.push(base);
      continue;
    }
    const role = control.getAttribute('role');
    if (tag === 'BUTTON' || role === 'button' || (tag === 'A' && control.href) || ['link', 'tab', 'menuitem', 'option', 'switch'].includes(role) || tag === 'SUMMARY') {
      if (!visible(control)) continue;
      // A link without a destination runs a script, so it counts as a button. A menu entry only moves around if it opens a further menu.
      const link = tag === 'A' && control.href && role !== 'button' && !/^\s*(#\s*$|javascript:)/i.test(control.getAttribute('href') ?? '');
      const moves = ['tab', 'option', 'link'].includes(role) || tag === 'SUMMARY' || (role === 'menuitem' && !['', 'false'].includes(control.getAttribute('aria-haspopup') ?? ''));
      const label = clean(control.getAttribute('aria-label') || control.innerText || control.title || control.querySelector('img')?.alt);
      const submit = tag === 'BUTTON' && control.type === 'submit' && control.form;
      buttons.push({ at: elements.push(control) - 1, label, kind: submit ? 'submit' : link ? 'link' : moves ? 'plain' : 'button',
        form: tag === 'BUTTON' ? formIndex(control) : -1, inForm: Boolean(control.closest('form')), enabled: !control.disabled && control.getAttribute('aria-disabled') !== 'true', ...(link ? { href: control.href.slice(0, 2000), window: control.target === '_blank' } : {}), ...(submit ? sending(control) : {}) });
    }
  }
  const checks = all.filter((element) => element.tagName === 'IFRAME' && visible(element) && element.getBoundingClientRect().height > 40
    && /recaptcha\/(api2|enterprise)\/(anchor|bframe)|hcaptcha\.com|challenges\.cloudflare\.com|arkoselabs|funcaptcha|captcha/i.test(element.src) && !/size=invisible/.test(element.src));
  const words = clean(document.body?.innerText).length < 1500 ? document.body?.innerText ?? '' : '';
  const human = /verify (that )?you are (a )?human|are you a robot|i'?m not a robot|checking if the site connection is secure|bestätigen sie, dass sie ein mensch sind/i.test(words);
  const solved = all.some((element) => /^(g-recaptcha|h-captcha|cf-turnstile)-response$/.test(element.name ?? '') && element.value);
  return { elements, info: {
    title: clean(document.title), fields, buttons, captcha: (checks.length > 0 || human) && !solved, code: fields.some((field) => field.code),
    forms: forms.map((form) => ({ action: typeof form.action === 'string' ? form.action : form.getAttribute('action') ?? location.href, method: (form.getAttribute('method') || 'get').toLowerCase() })),
  } };
}

export function readText() {
  const text = document.body?.innerText ?? '';
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Sets a tick box or radio button like a person does, by pressing it. */
export function setBox(element, wanted) {
  if (element.checked !== wanted) element.click();
  return element.checked === wanted;
}


/** Notes which fields the browser refuses while a button is pressed: it then says "invalid" to each of them and does not send the form. */
export function watchRefusals(button) {
  const names = []; const root = button.getRootNode();
  const note = ({ target }) => {
    const label = [...(target.labels ?? [])].map((item) => item.innerText).join(' ') || target.getAttribute('aria-label') || target.placeholder || target.name || target.id || target.type;
    const name = String(label).replace(/\s+/g, ' ').trim().slice(0, 100);
    if (names.length < 20 && !names.includes(name)) names.push(name);
  };
  root.addEventListener('invalid', note, true);
  return { names, stop: () => root.removeEventListener('invalid', note, true) };
}
export const endWatch = (watch) => { watch.stop(); return watch.names; };

/** True if pressing Enter could use a button that sends the form elsewhere. */
export const hasOtherTarget = (element) => Boolean(element.form && [...element.form.elements].some((item) => item.hasAttribute('formaction') || item.hasAttribute('formmethod')));

export const markHidden = (element) => element.setAttribute('data-deskhand-hidden', '');

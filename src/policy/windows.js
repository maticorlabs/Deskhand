/** Programs whose windows a step must not operate, because that would go around a protection. */
const BROWSERS = new Set(['msedge', 'chrome', 'firefox', 'brave', 'opera', 'vivaldi', 'iexplore', 'arc', 'chromium', 'tor']);
const PROTECTED = {
  consent: 'Windows security', credentialuibroker: 'Windows security', logonui: 'Windows security', securityhealthui: 'Windows security', lockapp: 'Windows security',
  taskmgr: 'the Task Manager', regedit: 'the registry', mmc: 'Windows administration', keepass: 'a password manager', keepassxc: 'a password manager',
  '1password': 'a password manager', bitwarden: 'a password manager', claude: 'the Claude app', mstsc: 'another computer', powershell_ise: 'a command window',
};
const TERMINAL_CLASSES = new Set(['consolewindowclass', 'cascadia_hosting_window_class', 'mintty', 'putty', 'virtualconsoleclass']);
const TERMINALS = new Set(['windowsterminal', 'wezterm-gui', 'alacritty', 'mintty', 'putty', 'conemu64', 'conemu']);

/** Programs in which typing has no effect outside the document. */
export const WRITING_PROGRAMS = new Set(['notepad', 'wordpad', 'mspaint', 'calculatorapp', 'win32calc']);

/** Null, or the reason why this window is not operated. */
export function refusedWindow({ process, class: className, title }) {
  const name = process.toLowerCase();
  if (BROWSERS.has(name)) return { reason: 'Websites are not operated through window steps.', hint: 'Use the browser steps. They work in Deskhand\'s own browser window.' };
  if (TERMINAL_CLASSES.has(className.toLowerCase()) || TERMINALS.has(name)) return { reason: 'Command windows are not operated through window steps.', hint: 'Use the steps for commands.' };
  if (name === 'explorer' && className === '#32770') return { reason: 'Windows dialogs that can start programs are not operated.', hint: 'Use the step "Start a program".' };
  if (Object.hasOwn(PROTECTED, name)) return { reason: `This window belongs to ${PROTECTED[name]} and is not operated by Deskhand.`, hint: 'Let the person do it.' };
  if (name === '') return { reason: `It is not known which program "${title}" belongs to.`, hint: 'It may run as administrator. Let the person do it.' };
  return null;
}

const DISMISS = /^(cancel|close|abbrechen|schlie(ß|ss)en|annuler|fermer|cancelar|cerrar|annulla|chiudi|annuleren|sluiten|fechar)$/i;

/**
 * Dialogs of any program can open and save files anywhere, so in steps that Claude chose they are operated only after a question.
 * Windows shows a dialog as a window of its own and also among the controls of the window it belongs to.
 */
export const inDialog = (window, control) => window.class === '#32770' || control.dialog === true;
/** Also entries that name a file, such as "1 Report.docx" in a menu. */
export const reachesFiles = (window, control) => (inDialog(window, control) && !DISMISS.test(control.name.replace(/&/g, '').trim())) || /[\\/]|\.[a-z][a-z0-9]{1,4}\b/i.test(control.name);

/** Programs that open without a question when nothing is handed over to them. */
export const HARMLESS_PROGRAMS = new Set(['notepad', 'calc', 'mspaint', 'write', 'snippingtool', 'charmap']);

const NAMED = {
  enter: '{ENTER}', tab: '{TAB}', esc: '{ESC}', escape: '{ESC}', space: ' ', backspace: '{BACKSPACE}', delete: '{DELETE}', insert: '{INSERT}',
  up: '{UP}', down: '{DOWN}', left: '{LEFT}', right: '{RIGHT}', home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}',
  ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`f${index + 1}`, `{F${index + 1}}`])),
};
const HARMLESS_KEYS = /^(shift\+)?(tab|esc|escape|up|down|left|right|home|end|pageup|pagedown)$|^ctrl\+(a|c|f|home|end)$/;

/** Translates "Ctrl+Shift+S" for Windows. Returns null for an unknown key. */
export function translateKey(text) {
  const parts = text.trim().toLowerCase().split('+').map((part) => part.trim());
  const key = parts.pop();
  const marks = { ctrl: '^', strg: '^', shift: '+', alt: '%' };
  if (new Set(parts).size !== parts.length || parts.some((part) => !Object.hasOwn(marks, part))) return null;
  const code = Object.hasOwn(NAMED, key) ? NAMED[key] : /^[\p{L}\p{N}]$/u.test(key) && parts.length ? key : null;
  return code && parts.map((part) => marks[part]).join('') + code;
}

export const isHarmlessKey = (text) => HARMLESS_KEYS.test(text.trim().toLowerCase().replace(/\s/g, ''));

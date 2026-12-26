import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join, extname } from 'node:path';
import { StepError } from '../errors.js';

/** Commands that only read and whose arguments cannot turn them into something else. */
const READ_ONLY = new Set([
  'get-childitem', 'get-item', 'get-date', 'get-location', 'get-process', 'get-service', 'get-computerinfo', 'get-volume', 'get-psdrive',
  'get-netipaddress', 'get-netadapter', 'get-netipconfiguration', 'get-hotfix', 'get-culture', 'get-timezone', 'get-host', 'get-command',
  'get-printer', 'get-startapps', 'get-random', 'get-member', 'test-path', 'resolve-path', 'split-path', 'join-path',
  'select-object', 'where-object', 'foreach-object', 'sort-object', 'group-object', 'measure-object', 'compare-object',
  'format-table', 'format-list', 'format-wide', 'out-string', 'out-null', 'write-output', 'write-host',
  'convertto-json', 'convertto-csv', 'convertfrom-json', 'convertfrom-csv', 'new-timespan', 'start-sleep',
]);

const ALIASES = {
  ls: 'get-childitem', dir: 'get-childitem', gci: 'get-childitem', gi: 'get-item', gl: 'get-location', pwd: 'get-location',
  ps: 'get-process', gps: 'get-process', gsv: 'get-service', select: 'select-object', where: 'where-object', '?': 'where-object',
  foreach: 'foreach-object', '%': 'foreach-object', sort: 'sort-object', group: 'group-object', measure: 'measure-object',
  ft: 'format-table', fl: 'format-list', fw: 'format-wide', echo: 'write-output', write: 'write-output', gm: 'get-member',
  gcm: 'get-command', sleep: 'start-sleep', gdr: 'get-psdrive', compare: 'compare-object',
};

/** Parts of the PowerShell syntax that cannot have an effect by themselves. Everything else needs a question. */
const HARMLESS_SYNTAX = new Set([
  'ScriptBlockAst', 'NamedBlockAst', 'StatementBlockAst', 'PipelineAst', 'CommandAst', 'CommandParameterAst', 'CommandExpressionAst',
  'StringConstantExpressionAst', 'ExpandableStringExpressionAst', 'ConstantExpressionAst', 'VariableExpressionAst',
  'ArrayLiteralAst', 'ArrayExpressionAst', 'ScriptBlockExpressionAst', 'MemberExpressionAst', 'BinaryExpressionAst',
  'UnaryExpressionAst', 'ParenExpressionAst', 'SubExpressionAst', 'HashtableAst', 'AssignmentStatementAst', 'IfStatementAst',
  'ForEachStatementAst', 'IndexExpressionAst', 'MergingRedirectionAst',
]);

/** Parameters that lead to another computer. PowerShell also accepts every beginning of a name, such as "-Comp". */
const REMOTE_PARAMETERS = ['computername', 'cn', 'cimsession', 'session', 'online', 'credential', 'asjob', 'vmname', 'vmid', 'hostname', 'connectionuri'];
const isRemote = (name) => REMOTE_PARAMETERS.some((remote) => remote.startsWith(name.toLowerCase()) || name.toLowerCase().startsWith(remote));

/** Reading commands that open what their argument names. A network path would make Windows contact another computer and offer the sign-in of the user. */
const OPENS_PATH = new Set(['get-childitem', 'get-item', 'test-path', 'resolve-path', 'split-path', 'join-path', 'get-command', 'get-volume', 'get-printer', 'get-psdrive']);

/** True if everything handed to the command is visible in the text or comes from Deskhand, so that it could be checked. */
function isVisible(command, info, values) {
  if (!command.first) return false; // input from the pipeline
  const changes = info.assigned.length > 0 || info.kinds.includes('ForEachStatementAst');
  const known = (name) => /^(true|false|null)$/i.test(name) || (!changes && Object.keys(values).some((key) => key.toLowerCase() === name.toLowerCase()));
  return command.parts.every(({ kind, text }) => {
    if (['parameter', 'StringConstantExpressionAst', 'ConstantExpressionAst'].includes(kind)) return true;
    if (kind === 'VariableExpressionAst') return known(text.replace(/^\$\{?|\}$/g, ''));
    return kind === 'ExpandableStringExpressionAst' && !/\$\(|`/.test(text) && [...text.matchAll(/\$\{?([^\s"'\\/.,;:(){}\[\]$-]*)/g)].every((match) => known(match[1]));
  });
}
const SPECIAL_VARIABLES = /^(psdefaultparametervalues|executioncontext|psmoduleautoloadingpreference|host|psscriptroot)$/i;

/** Programs that may run without a question, with exactly these arguments. */
const READ_ONLY_PROGRAMS = {
  hostname: [[]], whoami: [[], ['/user'], ['/groups'], ['/all']], ipconfig: [[], ['/all']], systeminfo: [[]], tasklist: [[], ['/v']],
  getmac: [[]], node: [['--version'], ['-v']], git: [['--version']], python: [['--version']], dotnet: [['--version'], ['--info']], winget: [['--version']],
};
const WINDOWS_PROGRAMS = new Set(['hostname', 'whoami', 'ipconfig', 'systeminfo', 'tasklist', 'getmac']);

const GROUPS = [
  ['delete', /^(remove-|clear-|del$|erase$|rm$|rmdir$|rd$|ri$|cipher$|format$|format-volume$|diskpart$)/],
  ['install', /^(install-|uninstall-|update-module|add-appxpackage|msiexec$|winget$|choco$|scoop$|npm$|npx$|pip3?$|add-windowscapability|enable-windowsoptionalfeature)/],
  ['send', /^(invoke-webrequest|invoke-restmethod|iwr$|irm$|curl$|wget$|send-mailmessage|start-bitstransfer|ssh$|scp$|sftp$|ftp$|tftp$|bitsadmin$|certutil$|test-netconnection|enter-pssession|invoke-command)/],
  ['system', /^(set-itemproperty|new-itemproperty|reg$|regedit$|regsvr32$|sc$|stop-|restart-|suspend-|start-service|set-service|new-service|shutdown$|taskkill$|netsh$|set-executionpolicy|schtasks$|register-scheduledtask|new-localuser|add-localgroupmember|net1?$|takeown$|icacls$|bcdedit$|set-acl|set-mppreference|add-mppreference|wmic$|set-ciminstance|invoke-cimmethod|setx$|powercfg$|rundll32$)/],
];

const TITLES = {
  delete: 'Run a command that deletes?', install: 'Run a command that installs or removes software?', send: 'Run a command that uses the network?',
  system: 'Run a command that changes the system?', command: 'Run this command?',
};

const programName = (name) => name.toLowerCase().split(/[\\/]/).pop().replace(/\.(exe|com|cmd|bat)$/, '');

function categoryOf(names) {
  for (const [category, pattern] of GROUPS) if (names.some((name) => pattern.test(name))) return category;
  return 'command';
}

function warningsFor(text) {
  const warnings = [];
  let disguised = false;
  if (/(^|\s)[-/]e(nc|ncodedcommand|c)?\s+[A-Za-z0-9+/=]{16,}/i.test(text) || /frombase64string|invoke-expression|\biex\b|downloadstring|\[char\]|[A-Za-z0-9+/=]{200,}/i.test(text)) {
    disguised = true;
    warnings.push('Part of this command is disguised or is created while it runs. Approve it only if you know exactly where it comes from.');
  }
  if (/\brunas\b/i.test(text)) warnings.push('It asks for administrator rights. Windows will show its own question.');
  return { warnings, disguised };
}

/** Text values that reach outside this PC or into the registry, environment and similar stores. */
const reachesOutside = (text) => /^\s*(\\|\/(?!\w+$))/.test(text) || /^\s*[a-z][\w.]+:(\S|$)/i.test(text) || text.includes('::') || /[\\/]{2}/.test(text);

/**
 * Judges a PowerShell text by the description that the helper made of its syntax tree.
 * `values` are the variables that Deskhand hands over.
 */
export function judgePowershell(info, script, values = {}) {
  if (info.errors.length) throw new StepError(`The PowerShell text has a mistake. ${info.errors[0]}`);
  const names = info.commands.map((command) => ALIASES[command.name.toLowerCase()] ?? command.name.toLowerCase());
  const reasons = [];
  const odd = info.kinds.filter((kind) => !HARMLESS_SYNTAX.has(kind));
  if (odd.length) reasons.push('It contains more than simple reading commands.');
  if (info.assigned.some((kind) => kind !== 'VariableExpressionAst')) reasons.push('It changes a property.');
  if (info.splat) reasons.push('It passes arguments that are not visible.');
  if (info.variables.some((name) => name.includes(':') || SPECIAL_VARIABLES.test(name))) reasons.push('It uses a special variable.');
  if ([...info.strings, ...Object.values(values)].some(reachesOutside)) reasons.push('It names a place outside normal folders of this PC.');

  info.commands.forEach((command, index) => {
    const name = names[index];
    if (!name || command.operator !== 'Unknown') return reasons.push('It starts something whose name is only known while it runs.');
    if (READ_ONLY.has(name)) {
      const parameters = command.parts.filter((part) => part.kind === 'parameter');
      if (parameters.some((part) => isRemote(part.text))) reasons.push(`"${command.name}" is used for another computer or the internet.`);
      if (OPENS_PATH.has(name) && !isVisible(command, info, values)) reasons.push(`What "${command.name}" opens is only known while the command runs.`);
      if (name === 'foreach-object' && command.parts.some((part) => part.kind !== 'ScriptBlockExpressionAst' && !/^(begin|process|end)$/i.test(part.text))) {
        reasons.push(`"${command.name}" can call functions of objects.`);
      }
      return undefined;
    }
    const args = command.parts.map((part) => (part.kind === 'parameter' ? `-${part.text}` : part.text));
    const constant = command.parts.every((part) => ['parameter', 'StringConstantExpressionAst', 'ConstantExpressionAst'].includes(part.kind));
    if (/[\\/]/.test(command.name) || !constant || !isReadOnlyProgram(programName(command.name), args)) {
      reasons.push(`"${command.name}" is not on the list of commands that only read.`);
    }
    return undefined;
  });

  const { warnings, disguised } = warningsFor(script);
  if (!reasons.length && !disguised) return { level: 'allow', category: 'read' };
  const category = categoryOf(names.map((name) => (name ? programName(name) : '')));
  return { level: 'ask', category, title: TITLES[category], reason: reasons[0] ?? 'The command is disguised.', warnings, permanent: !disguised };
}

const isReadOnlyProgram = (name, args) =>
  (Object.hasOwn(READ_ONLY_PROGRAMS, name) ? READ_ONLY_PROGRAMS[name] : [])
    .some((allowed) => allowed.length === args.length && allowed.every((arg, index) => arg === args[index].toLowerCase()));

/** Judges a program that is started directly, without a command interpreter. `file` is its full path. */
export function judgeProgram(file, args) {
  const name = programName(file);
  const windows = `${(process.env.SystemRoot || 'C:\\Windows').toLowerCase()}\\`;
  const trusted = !WINDOWS_PROGRAMS.has(name) || file.toLowerCase().startsWith(windows);
  const { warnings, disguised } = warningsFor([name, ...args].join(' '));
  if (trusted && !disguised && isReadOnlyProgram(name, args)) return { level: 'allow', category: 'read' };
  const category = categoryOf([name]);
  return {
    level: 'ask', category, title: category === 'command' ? 'Run this program?' : TITLES[category], warnings, permanent: !disguised,
    reason: `"${name}" with these arguments is not on the list of commands that only read.`,
  };
}

/** Finds a program in the search path. The current folder is never searched. */
export function findProgram(name, env = process.env) {
  const text = name.trim();
  const usable = (path) => existsSync(path) && statSync(path).isFile();
  if (/^\\\\/.test(text) || text.startsWith('//')) throw new StepError('Programs on network drives are not started.');
  if (isAbsolute(text) && /^[a-z]:[\\/]/i.test(text)) {
    if (!usable(text)) throw new StepError(`The program "${text}" does not exist.`);
    if (!/^\.(exe|com)$/i.test(extname(text))) throw new StepError(`"${text}" is not a program file (.exe).`, 'Use a PowerShell step for scripts.');
    return text;
  }
  if (/[\\/:]/.test(text)) throw new StepError('Give the name of the program or its full path.');
  const folders = (env.Path ?? env.PATH ?? '').split(';').map((folder) => folder.replace(/"/g, '').trim()).filter((folder) => /^[a-z]:\\/i.test(folder));
  let script = null;
  for (const folder of folders) {
    for (const ending of /\.(exe|com)$/i.test(text) ? [''] : ['.exe', '.com']) {
      const path = join(folder, text + ending);
      if (usable(path)) return path;
    }
    if (!script && ['.cmd', '.bat'].some((ending) => usable(join(folder, text.replace(/\.(cmd|bat)$/i, '') + ending)))) script = folder;
  }
  if (script) throw new StepError(`"${text}" is a script, not a program.`, 'Use a PowerShell step for it, for example: npm --version');
  throw new StepError(`The program "${text}" was not found.`, 'Check the spelling, or give the full path.');
}

import { mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { StepError } from '../errors.js';
import { powershellPath } from '../platform/helper.js';
import { runProcess } from '../platform/process.js';
import { findProgram, judgePowershell, judgeProgram } from '../policy/commands.js';

const folder = { type: 'string', maxLength: 240, description: 'Working folder inside the allowed folders. Default: the first allowed folder.' };
const timeout = { type: 'integer', minimum: 1, maximum: 3600, default: 60, description: 'Time limit in seconds.' };

// PowerShell noted errors. It also notes those that a command hides on purpose or by itself, such as a drive without a disk.
const NOTED_ERRORS = 87_001;

// Reads one Base64 line with the script and its values, so that nothing has to be quoted.
const START = `
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$OutputEncoding = [Console]::OutputEncoding
$dh_in = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine())) | ConvertFrom-Json
foreach ($dh_part in $dh_in.values.PSObject.Properties) { Set-Variable -Name $dh_part.Name -Value ([string]$dh_part.Value) }
$dh_script = [ScriptBlock]::Create($dh_in.script)
Remove-Variable dh_in, dh_part -ErrorAction SilentlyContinue
$Error.Clear(); $global:LASTEXITCODE = 0
try { . $dh_script | Out-String -Stream -Width 220 } catch { [Console]::Error.WriteLine(($_ | Out-String).Trim()); exit 1 }
if ($LASTEXITCODE) { exit $LASTEXITCODE }
if ($Error.Count) { exit ${NOTED_ERRORS} }
exit 0
`;
const ENCODED_START = Buffer.from(START, 'utf16le').toString('base64');

function workFolder(input, ctx) {
  const path = ctx.allowedPath(input.folder || '.');
  mkdirSync(path, { recursive: true });
  return path;
}

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);
const quoted = (arg) => (/^[\w./:\\=-]+$/.test(arg) ? arg : JSON.stringify(arg));

/** The text of the result; a failed command is a failed step, but its output is kept in the message. */
function report(result, seconds) {
  const output = [result.stdout.trimEnd(), result.stderr.trim() && `Error output:\n${result.stderr.trim()}`].filter(Boolean).join('\n\n');
  const note = result.cut ? '\n\n(The output was longer and was cut off.)' : '';
  if (result.timedOut) throw new StepError(`The time limit of ${seconds} seconds was reached, so the command was ended.${output ? `\n\n${output}` : ''}`, 'Give the step more time if it needs it.');
  // Only errors that were shown count as a failure.
  const code = result.code !== NOTED_ERRORS ? result.code : result.stderr.trim() ? 1 : 0;
  if (code !== 0) throw new StepError(`The command ended with code ${code}.${output ? `\n\n${output}${note}` : ''}`);
  return { text: (output || '(no output)') + note, value: result.stdout.trimEnd(), foreign: 'output of a command' };
}

const valueLines = (values) => Object.entries(values).map(([name, value]) => ({ label: `$${name}`, value, kind: 'code' }));

export const commandTools = [
  {
    name: 'run_powershell', group: 'Commands', title: 'Run a PowerShell command',
    description: 'Runs a Windows PowerShell 5.1 script as the current user and returns its output. Simple reading commands run at once; everything else is shown to the person for approval first. Do not use it to operate websites or windows.',
    codeFields: ['script'],
    schema: {
      type: 'object', required: ['script'],
      properties: { script: { type: 'string', minLength: 1, maxLength: 20000, description: 'The PowerShell text.' }, folder, timeout_seconds: timeout },
    },
    sentence: ({ script }) => `Run PowerShell: ${script.trim().split('\n')[0].slice(0, 100)}`,
    async assess(input, ctx) {
      const cwd = ctx.allowedPath(input.folder || '.');
      const info = await ctx.helper.call('parse', { script: input.script }, { signal: ctx.signal });
      const judgement = judgePowershell(info, input.script, ctx.codeValues);
      return {
        ...judgement,
        details: [{ label: 'Command', value: input.script, kind: 'code' }, ...valueLines(ctx.codeValues), { label: 'Folder', value: cwd }],
        ruleKey: judgement.permanent ? `powershell:${hash([input.script, ctx.codeValues, cwd])}` : null,
      };
    },
    async run(input, ctx) {
      const result = await runProcess({
        file: powershellPath(), cwd: workFolder(input, ctx), timeout: input.timeout_seconds * 1000, signal: ctx.signal,
        args: ['-NoProfile', '-NonInteractive', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-InputFormat', 'None', '-OutputFormat', 'Text', '-EncodedCommand', ENCODED_START],
        input: `${Buffer.from(JSON.stringify({ script: input.script, values: ctx.codeValues }), 'utf8').toString('base64')}\n`,
      });
      return report(result, input.timeout_seconds);
    },
  },
  {
    name: 'run_program', group: 'Commands', title: 'Run a command line program',
    description: 'Runs a command line program (.exe) directly, without a shell, and returns its output. Give each argument as its own list entry. For scripts such as npm use run_powershell; for programs with a window use start_program.',
    schema: {
      type: 'object', required: ['program'],
      properties: {
        program: { type: 'string', minLength: 1, maxLength: 260, description: 'Name in the search path or full path of an .exe file.' },
        args: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 4000 }, default: [], description: 'Arguments, one per entry.' },
        folder, timeout_seconds: timeout,
      },
    },
    sentence: ({ program, args = [] }) => `Run ${[program, ...args].join(' ').slice(0, 120)}`,
    assess(input, ctx) {
      const file = findProgram(input.program);
      const cwd = ctx.allowedPath(input.folder || '.');
      const judgement = judgeProgram(file, input.args);
      return {
        ...judgement, facts: file,
        details: [{ label: 'Command', value: [quoted(input.program), ...input.args.map(quoted)].join(' '), kind: 'code' }, { label: 'Program', value: file }, { label: 'Folder', value: cwd }],
        ruleKey: judgement.permanent ? `program:${hash([file.toLowerCase(), input.args, cwd])}` : null,
      };
    },
    async run(input, ctx) {
      const file = findProgram(input.program);
      if (ctx.grant && ctx.grant.facts !== file) throw new StepError('The program was found at another place than approved.');
      return report(await runProcess({ file, args: input.args, cwd: workFolder(input, ctx), timeout: input.timeout_seconds * 1000, signal: ctx.signal }), input.timeout_seconds);
    },
  },
];

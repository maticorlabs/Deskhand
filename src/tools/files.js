import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync, constants } from 'node:fs';
import { dirname, extname, basename, join } from 'node:path';
import { StepError } from '../errors.js';

const LIMIT = 300_000;
const EXECUTABLE = new Set(('.exe .com .scr .pif .bat .cmd .ps1 .ps1xml .psc1 .psm1 .psd1 .cjs .pyw .pyz .xll .wll .wsc .sct .application .gadget .settingcontent-ms .search-ms .library-ms .msc .mst .diagcab .cab .img .vhd .vhdx .rdp .theme .docm .dotm .xlsm .xltm .xlam .pptm .potm .ppam .ppsm .sldm .slk .iqy .oqy .rb .pl .sh .ahk .vbs .vbe .js .jse .mjs .wsf .wsh .hta .msi .msp .lnk .url .reg .dll .cpl .jar .py .inf .scf .chm .iso .appref-ms').split(' '));

const path = { type: 'string', minLength: 1, maxLength: 260, description: 'File path inside the allowed folders. A name without folder means the first allowed folder.' };
const stamp = (file) => { const info = statSync(file); return [info.size, info.mtimeMs]; };
/** desktop.ini and similar files make Windows open what they name, also on other computers, when somebody only looks at the folder. */
const isExecutable = (file) => EXECUTABLE.has(extname(file).toLowerCase()) || /^(desktop\.ini|folder\.htt)$|\.searchconnector-ms$/i.test(basename(file));
const folderSafe = (file) => mkdirSync(dirname(file), { recursive: true });
const mustBeFile = (file) => {
  if (!existsSync(file)) throw new StepError(`The file "${file}" does not exist.`);
  if (!statSync(file).isFile()) throw new StepError(`"${file}" is a folder, not a file.`);
};

export function readText(file) {
  mustBeFile(file);
  if (statSync(file).size > 20_000_000) throw new StepError('The file is larger than 20 MB and is not read as text.');
  const bytes = readFileSync(file);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  if (bytes.subarray(0, 4000).includes(0)) throw new StepError(`"${basename(file)}" is not a text file.`);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

const allow = { level: 'allow', category: 'change' };
const executableQuestion = (file, details) => ({
  level: 'ask', category: 'change', title: 'Save a file that can be run as a program?', details,
  reason: `Files of the type "${extname(file)}" can start commands when they are opened.`,
});

/** Used by the Notepad step too: the judgement for writing a text into a file. */
export function assessWrite(input, ctx) {
  const file = ctx.allowedPath(input.path);
  const exists = existsSync(file);
  const details = [{ label: 'File', value: file }, { label: 'Text', value: input.text, kind: 'long' }];
  if (exists && !statSync(file).isFile()) throw new StepError(`"${file}" is a folder, not a file.`);
  if (isExecutable(file) && !(input.mode === 'create' && exists)) {
    return { ...executableQuestion(file, details), facts: exists ? stamp(file) : null, warnings: input.mode === 'replace' && exists ? [`The present content (${statSync(file).size} bytes) will be lost.`] : [] };
  }
  if (input.mode === 'create' && exists) throw new StepError(`The file "${file}" already exists.`, 'Choose another name, or "replace" or "append".');
  if (input.mode === 'replace' && exists) {
    return { level: 'ask', category: 'delete', title: 'Replace this file?', reason: `The present content (${statSync(file).size} bytes) will be lost.`, details, facts: stamp(file), ruleKey: `replace:${file.toLowerCase()}` };
  }
  return allow;
}

export function writeText(input, ctx) {
  const file = ctx.allowedPath(input.path);
  folderSafe(file);
  try {
    if (input.mode === 'append') appendFileSync(file, input.text, 'utf8');
    // Without a question for replacing, an existing file is never overwritten, not even one that appeared just now.
    else writeFileSync(file, input.text, { encoding: 'utf8', flag: input.mode === 'replace' && ctx.grant ? 'w' : 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw new StepError(`The file "${file}" already exists.`, 'Choose another name, or "replace" or "append".');
    if (['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw new StepError(`Windows does not allow writing "${file}".`, 'The file may be open in another program or protected.');
    throw error;
  }
  return file;
}

export const fileTools = [
  {
    name: 'list_files', group: 'Files', title: 'List files', description: 'Lists files and folders inside an allowed folder.',
    schema: { type: 'object', properties: { folder: { type: 'string', maxLength: 260, default: '.', description: 'Folder; "." is the first allowed folder.' } } },
    sentence: ({ folder }) => `List files in ${folder === '.' ? 'the first allowed folder' : folder}`,
    assess: () => ({ level: 'allow', category: 'read' }),
    run(input, ctx) {
      const folder = ctx.allowedPath(input.folder);
      if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new StepError(`The folder "${folder}" does not exist.`);
      const entries = readdirSync(folder, { withFileTypes: true }).slice(0, 1000);
      const lines = entries.map((entry) => {
        if (entry.isDirectory()) return `${entry.name}\\`;
        const info = statSync(join(folder, entry.name), { throwIfNoEntry: false });
        return info ? `${entry.name}  ${info.size} bytes  ${info.mtime.toISOString().slice(0, 16).replace('T', ' ')} UTC` : entry.name;
      });
      return { text: `${folder}\n${lines.join('\n') || '(empty)'}`, value: entries.map((entry) => entry.name).join('\n'), foreign: 'file names' };
    },
  },
  {
    name: 'read_file', group: 'Files', title: 'Read a text file', description: 'Reads a text file inside the allowed folders.',
    schema: { type: 'object', required: ['path'], properties: { path } },
    sentence: (input) => `Read ${input.path}`,
    assess: () => ({ level: 'allow', category: 'read' }),
    run(input, ctx) {
      const file = ctx.allowedPath(input.path);
      const text = readText(file);
      return { text: text.length > LIMIT ? `${text.slice(0, LIMIT)}\n(The file is longer and was cut off here.)` : text, value: text.slice(0, LIMIT), foreign: `file ${basename(file)}` };
    },
  },
  {
    name: 'write_file', group: 'Files', title: 'Write a text file',
    description: 'Creates a text file, adds to its end, or replaces it. Replacing an existing file needs approval.',
    schema: {
      type: 'object', required: ['path', 'text'],
      properties: { path, text: { type: 'string', maxLength: 500000, description: 'The complete text to write.' }, mode: { type: 'string', enum: ['create', 'append', 'replace'], default: 'create' } },
    },
    sentence: (input) => `${{ create: 'Create', append: 'Add to', replace: 'Replace' }[input.mode] ?? 'Write'} ${input.path}`,
    assess: assessWrite,
    run(input, ctx) {
      const file = writeText(input, ctx);
      return { text: `Saved ${file} (${statSync(file).size} bytes).`, value: file };
    },
  },
  {
    name: 'copy_file', group: 'Files', title: 'Copy a file', description: 'Copies one file inside the allowed folders. The target must not exist.',
    schema: { type: 'object', required: ['from', 'to'], properties: { from: path, to: path } },
    sentence: (input) => `Copy ${input.from} to ${input.to}`,
    assess: assessTransfer,
    run: (input, ctx) => transfer(input, ctx, (from, to) => copyFileSync(from, to, constants.COPYFILE_EXCL), 'Copied'),
  },
  {
    name: 'move_file', group: 'Files', title: 'Move or rename a file', description: 'Moves or renames one file inside the allowed folders. The target must not exist.',
    schema: { type: 'object', required: ['from', 'to'], properties: { from: path, to: path } },
    sentence: (input) => `Move ${input.from} to ${input.to}`,
    assess: assessTransfer,
    run: (input, ctx) => transfer(input, ctx, (from, to) => {
      try { renameSync(from, to); } catch (error) {
        if (error.code === 'EXDEV') throw new StepError('The target is on another drive. Copy the file and delete the original.');
        throw error;
      }
    }, 'Moved'),
  },
  {
    name: 'delete_file', group: 'Files', title: 'Delete a file', description: 'Moves one file inside the allowed folders to the Recycle Bin, after approval.',
    schema: { type: 'object', required: ['path'], properties: { path } },
    sentence: (input) => `Delete ${input.path}`,
    assess(input, ctx) {
      const file = ctx.allowedPath(input.path);
      mustBeFile(file);
      return { level: 'ask', category: 'delete', title: 'Delete this file?', reason: 'It goes to the Recycle Bin.', facts: stamp(file),
        details: [{ label: 'File', value: file }, { label: 'Size', value: `${statSync(file).size} bytes` }], ruleKey: `delete:${file.toLowerCase()}` };
    },
    async run(input, ctx) {
      const file = ctx.allowedPath(input.path);
      await ctx.helper.call('recycle', { path: file }, { signal: ctx.signal });
      return { text: `Moved ${file} to the Recycle Bin.` };
    },
  },
];

function assessTransfer(input, ctx) {
  const from = ctx.allowedPath(input.from); const to = ctx.allowedPath(input.to);
  mustBeFile(from);
  if (existsSync(to)) throw new StepError(`"${to}" already exists.`, 'Choose another target name.');
  return isExecutable(to) ? executableQuestion(to, [{ label: 'From', value: from }, { label: 'To', value: to }]) : allow;
}

function transfer(input, ctx, work, word) {
  const from = ctx.allowedPath(input.from); const to = ctx.allowedPath(input.to);
  if (existsSync(to)) throw new StepError(`"${to}" already exists.`, 'Choose another target name.');
  folderSafe(to);
  work(from, to);
  return { text: `${word} to ${to}.`, value: to };
}

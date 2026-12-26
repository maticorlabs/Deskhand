import { commandTools } from './commands.js';
import { fileTools } from './files.js';
import { basicTools } from './basic.js';
import { browserTools } from './browser.js';
import { mailTools } from './mail.js';
import { windowTools } from './windows.js';

/**
 * All steps that Deskhand knows. A tool is
 * { name, group, title, description, schema, codeFields?, sentence?(input), assess(input, ctx), run(input, ctx) }.
 */
export class Tools {
  #tools = new Map();

  constructor(lists = [browserTools, mailTools, commandTools, windowTools, fileTools, basicTools]) {
    for (const tool of lists.flat()) {
      if (this.#tools.has(tool.name)) throw new Error(`Two tools are named ${tool.name}.`);
      this.#tools.set(tool.name, tool);
    }
  }

  get(name) { return this.#tools.get(name) ?? null; }
  list() { return [...this.#tools.values()]; }
}

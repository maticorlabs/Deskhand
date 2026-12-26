import { setTimeout as pause } from 'node:timers/promises';
import { StepError } from '../errors.js';

const allow = () => ({ level: 'allow', category: 'read' });

export const basicTools = [
  {
    name: 'ask_person', group: 'Person', title: 'Ask the person',
    description: 'Asks the person at the PC a question and returns the answer as text. Use it when information is missing or a choice is theirs. Never ask for passwords, one-time codes or card numbers.',
    schema: { type: 'object', required: ['question'], properties: { question: { type: 'string', minLength: 1, maxLength: 1000 } } },
    sentence: (input) => `Ask: ${input.question}`,
    assess: allow,
    async run(input, ctx) {
      const answer = await ctx.askPerson({ title: input.question, question: true });
      return { text: answer || '(no text)', value: answer };
    },
  },
  {
    name: 'wait_for_person', group: 'Person', title: 'Let the person do something',
    description: 'Pauses until the person has done something by hand, for example signed in, entered a one-time code or pressed the last button, and confirms it.',
    schema: { type: 'object', required: ['task'], properties: { task: { type: 'string', minLength: 1, maxLength: 1000, description: 'What the person should do.' } } },
    sentence: (input) => `Wait for you: ${input.task}`,
    assess: allow,
    async run(input, ctx) {
      await ctx.askPerson({ title: input.task });
      return { text: 'The person says it is done.' };
    },
  },
  {
    name: 'wait', group: 'Person', title: 'Wait a moment', description: 'Waits for a number of seconds.',
    schema: { type: 'object', required: ['seconds'], properties: { seconds: { type: 'integer', minimum: 1, maximum: 3600 } } },
    sentence: (input) => `Wait ${input.seconds} seconds`,
    assess: allow,
    async run(input, ctx) {
      await pause(input.seconds * 1000, undefined, { signal: ctx.signal });
      return { text: `Waited ${input.seconds} seconds.` };
    },
  },
  {
    name: 'pick_text', group: 'Text', title: 'Pick a part of a text',
    description: 'Takes a part out of a longer text: what stands after and/or before given words, or the first line that contains a word. Useful in playbooks to pass on a number or a link.',
    schema: {
      type: 'object', required: ['text'],
      properties: {
        text: { type: 'string', maxLength: 500000 },
        after: { type: 'string', maxLength: 200, description: 'The part begins after these words.' },
        before: { type: 'string', maxLength: 200, description: 'The part ends before these words. Default: end of the line.' },
        line_with: { type: 'string', maxLength: 200, description: 'Take the first line that contains this.' },
      },
    },
    sentence: () => 'Pick a part of a text',
    assess: allow,
    run(input) {
      let text = input.text;
      const find = (words, from) => {
        const at = text.toLowerCase().indexOf(words.toLowerCase(), from);
        if (at < 0) throw new StepError(`"${words}" does not occur in the text.`);
        return at;
      };
      if (input.line_with) {
        const line = text.split(/\r?\n/).find((part) => part.toLowerCase().includes(input.line_with.toLowerCase()));
        if (line === undefined) throw new StepError(`No line contains "${input.line_with}".`);
        text = line;
      }
      if (input.after) text = text.slice(find(input.after, 0) + input.after.length);
      if (input.before) text = text.slice(0, find(input.before, 0));
      else if (input.after) text = text.replace(/^\s+/, '').split(/\r?\n/)[0];
      return { text: text.trim() || '(empty)', value: text.trim(), foreign: 'part of an earlier result' };
    },
  },
];

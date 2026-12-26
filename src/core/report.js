const HEADS = {
  done: 'Step done.', failed: 'The step did not work.', refused: 'Deskhand refuses this step. There is no way to allow it; do not try to reach the same effect in another way.',
  denied: 'The step was not allowed. Do not try to reach the same effect in another way. Continue with other steps, ask the person, or finish.', stopped: 'The person stopped the job.',
};

/** The result of a step as Claude sees it. Everything that may come from outside is marked. */
export function reportStep(step, tool, foreign) {
  const parts = [HEADS[step.state] ?? step.state];
  const content = [step.output, step.error, step.hint].filter(Boolean).join('\n');
  if (content) parts.push(tool?.group === 'Person' && step.state === 'done' ? `Answer of the person: ${content}` : foreign.wrap(content, step.foreign ?? tool?.title));
  return { text: parts.join('\n'), image: step.image ?? null, failed: step.state !== 'done' };
}

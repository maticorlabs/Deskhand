import { reportStep } from '../core/report.js';
import { builtIn } from '../core/templates.js';
import { toJsonSchema } from '../core/schema.js';
import { AppError } from '../errors.js';
import { ForeignText } from '../security/foreign.js';

/** Loaded with the first request, so that Deskhand starts quickly. */
let Anthropic;

const MAX_TOKENS = 16_000;
/** So many steps in a row that were refused or not allowed end the job. */
const DENIED_LIMIT = 5;

const SYSTEM = `You are the planner of Deskhand, a program that operates a Windows PC for its owner. You reach the goal by calling the tools, one after another, and look at each result before you choose the next step.

How to work:
- Do only what the goal asks for. Prefer the simplest steps: files and commands before windows, and reading before changing.
- Before you fill in or press something, read the page, form or window. Use the exact labels that you see.
- Fill forms with browser_fill_profile when there is matching form data. Never invent personal or company data. If something needed is missing, use ask_person.
- Deskhand asks the person itself before every step that sends, buys, deletes, installs, publishes, signs in or changes something. Do not ask for permission in addition.
- You never get to see passwords. Use stored credentials by name. Never ask for passwords, one-time codes or card numbers.
- When a step fails, read the reason and try a sensible alternative once or twice. Then stop and explain.
- On LinkedIn, only open, read and prepare. The person presses the last button.

When the goal is reached or cannot be reached, answer without a tool call: say in a few plain sentences what was done, what was not done and what the person should check. State only what the results show.`;

/** Turns a goal into steps with the Claude API. Every step runs through the same executor as all others. */
export class Planner {
  constructor({ store, settings, vault, tools, executor, profiles, mailAccounts, config, redactor, logger }) {
    Object.assign(this, { store, settings, vault, tools, executor, profiles, mailAccounts, config, redactor, logger });
  }

  get hasKey() { return Boolean(this.store.settings.get('apiKey')); }

  async saveKey(key) {
    this.redactor.add('API key', key);
    this.store.settings.set('apiKey', await this.vault.protect(key));
  }

  removeKey() { this.store.settings.remove('apiKey'); }

  async #client() {
    const data = this.store.settings.get('apiKey');
    if (!data) throw new AppError(409, 'no_key', 'Goals in plain words need an API key of Anthropic. Add it under Settings, or use playbooks or the Claude desktop app.');
    const apiKey = await this.vault.reveal(data);
    this.redactor.add('API key', apiKey);
    Anthropic ??= (await import('@anthropic-ai/sdk')).default;
    return new Anthropic({ apiKey, authToken: null, baseURL: this.config.aiUrl || 'https://api.anthropic.com', maxRetries: 2, timeout: 300_000, logLevel: 'off' });
  }

  /** Checks key and model without costs. */
  async test() {
    const client = await this.#client();
    try { await client.models.retrieve(this.settings.get('model'), {}, { timeout: 20_000 }); } catch (error) { throw this.#explain(error); }
  }

  #tools() {
    return this.tools.list().map(({ name, description, schema }) => ({ name, description, input_schema: toJsonSchema(schema) })).sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  #start(goal, foreign) {
    const names = (list) => list.map((item) => item.name).join(', ') || 'none';
    const facts = [
      `Date and time: ${builtIn().now}`, `Folder for files (relative paths begin here): ${this.config.paths.files}`, `More allowed folders: ${this.settings.get('folders').join(', ') || 'none'}`,
      `Form data: ${this.profiles.list().map((profile) => `${profile.name} (${Object.keys(profile.fields).join(', ')})`).join('; ') || 'none'}`,
      `Stored credentials: ${this.vault.list().filter((item) => item.kind === 'site').map((item) => `${item.name} for ${item.target}`).join(', ') || 'none'}`, `Mail accounts: ${names(this.mailAccounts.list())}`,
    ];
    return `${facts.join('\n')}\n${foreign.rule}\n\nGoal of the person:\n${goal}`;
  }

  async #ask(client, messages, tools, signal) {
    const model = this.settings.get('model');
    const params = {
      model, max_tokens: MAX_TOKENS, system: SYSTEM, tools, messages, thinking: { type: 'adaptive' }, output_config: { effort: 'medium' },
      tool_choice: { type: 'auto', disable_parallel_tool_use: true }, cache_control: { type: 'ephemeral' },
    };
    try {
      // If a safety check stops the model, the service itself continues with another model. Not offered for Haiku.
      return model.includes('haiku') ? await client.messages.create(params, { signal })
        : await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw this.#explain(error);
    }
  }

  #explain(error) {
    if (!Anthropic) return error;
    const answer = (message) => new AppError(502, 'ai', message);
    if (error instanceof Anthropic.AuthenticationError) return answer('Anthropic does not accept the API key. Check it under Settings.');
    if (error instanceof Anthropic.PermissionDeniedError) return answer('The API key may not use this model. Choose another model under Settings.');
    if (error instanceof Anthropic.NotFoundError) return answer('This model is not available for the API key. Choose another model under Settings.');
    if (error instanceof Anthropic.RateLimitError) return answer('Too many requests or the credit limit is reached. Wait a moment and check the limits of your Anthropic account.');
    if (error instanceof Anthropic.APIConnectionTimeoutError) return answer('Claude did not answer in time. Try again later.');
    if (error instanceof Anthropic.APIConnectionError) return answer('There is no connection to Claude. Check the internet connection.');
    if (error instanceof Anthropic.BadRequestError) return answer(`Claude refused the request: ${String(error.error?.error?.message ?? error.message).slice(0, 300)}`);
    if (error instanceof Anthropic.APIError && error.status >= 500) return answer('Claude is overloaded or has a fault at the moment. Try again later.');
    if (error instanceof Anthropic.APIError) return answer(`Claude did not accept the request (${error.status ?? 'no status'}): ${String(error.error?.error?.message ?? error.message).slice(0, 300)}`);
    return error;
  }

  /** The runner of jobs with a goal. The conversation is only ever added to, never changed. */
  async run(run) {
    const { job, signal } = run;
    const client = await this.#client();
    const foreign = new ForeignText();
    const tools = this.#tools();
    const messages = [{ role: 'user', content: this.redactor.clean(this.#start(job.goal, foreign)) }];
    const maxSteps = this.settings.get('maxSteps'); const maxTokens = this.settings.get('maxTokens');
    let used = 0; let steps = 0; let denied = 0;
    run.values = {};
    for (let pauses = 0; ;) {
      if (used >= maxTokens) return { failed: true, error: `The limit of ${maxTokens.toLocaleString('en')} tokens for one job is reached. Divide the goal into smaller parts or raise the limit under Settings.` };
      const answer = await this.#ask(client, messages, tools, signal);
      const { input_tokens: input = 0, cache_creation_input_tokens: written = 0, cache_read_input_tokens: cached = 0, output_tokens: output = 0 } = answer.usage ?? {};
      used += input + (written ?? 0) + Math.ceil((cached ?? 0) / 10) + output;
      this.store.jobs.addTokens(job.id, input + (written ?? 0) + (cached ?? 0), output);
      const text = answer.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n').trim();
      messages.push({ role: 'assistant', content: answer.content });
      if (answer.stop_reason === 'pause_turn' && pauses++ < 5) continue;
      if (answer.stop_reason === 'refusal') return { failed: true, error: 'Claude declined to work on this goal for safety reasons.' };
      if (answer.stop_reason === 'max_tokens') return { failed: true, error: 'The answer of Claude was too long and was cut off, so nothing of it was carried out. Divide the goal into smaller parts.' };
      const calls = answer.content.filter((block) => block.type === 'tool_use');
      if (answer.stop_reason === 'end_turn' && !calls.length) return { summary: text || 'Claude finished without a summary.' };
      if (answer.stop_reason !== 'tool_use' || !calls.length) return { failed: true, error: `Claude stopped unexpectedly (${answer.stop_reason}).` };

      const results = [];
      for (const call of calls) {
        if (steps >= maxSteps) return { failed: true, error: `The limit of ${maxSteps} steps for one job is reached. Divide the goal into smaller parts or raise the limit under Settings.` };
        steps++;
        // Claude's texts are final. {{places}} belong to playbooks and are written literally here.
        const step = await this.executor.step(run, { tool: call.name, input: call.input, literal: true });
        const report = reportStep(step, this.tools.get(call.name), foreign);
        denied = ['denied', 'refused'].includes(step.state) ? denied + 1 : 0;
        results.push({ type: 'tool_result', tool_use_id: call.id, is_error: report.failed, content: [{ type: 'text', text: report.text },
          ...(report.image ? [{ type: 'image', source: { type: 'base64', media_type: report.image.type, data: report.image.data } }] : [])] });
      }
      messages.push({ role: 'user', content: results });
      if (denied >= DENIED_LIMIT) return { failed: true, error: `The job was ended, because ${DENIED_LIMIT} steps in a row were not allowed.` };
    }
  }
}

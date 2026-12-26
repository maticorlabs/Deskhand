# Solution architecture: Deskhand

## Overview

```
 Browser page (public/)          Claude desktop app
      | HTTP + token                 | stdio (MCP)
      v                              v
 web/server + web/routes  <---- mcp/server (bridge, own process, HTTP + token)
      |
 core/engine -- jobs, queue, stop        core/scheduler
      |                                        |
 core/executor  <-- the only way to run a step -+
   1 check input  2 fill in values  3 assess risk  4 rule or approval
   5 run          6 remove secrets  7 store and announce
      |
 tools/*  ->  browser (playwright-core) | mail (IMAP, SMTP) | platform/helper (PowerShell 5.1)
      |
 store/db (node:sqlite)   security/vault (DPAPI)
```

One Node.js process owns database, browser and desktop. The MCP server is a thin bridge to that process, so both ways of working share queue, approvals and log.

## Components and layout under `source/`

| Path | Responsibility |
|---|---|
| `src/main.js` | Commands `start`, `open`, `stop`, `mcp`; single instance |
| `src/config.js` | Environment, data folder, defaults |
| `src/app.js` | Creates and connects all parts, orderly shutdown |
| `src/store/db.js` | Schema, migrations, all SQL |
| `src/core/` | `engine`, `executor`, `approvals`, `scheduler`, `playbooks`, `templates`, `schema` (input checks), `events` |
| `src/policy/` | Pure risk decisions: `commands`, `actions` (words on buttons), `sites` (LinkedIn, own address) |
| `src/security/` | `vault`, `redactor`, `paths`, `foreign` (marking of outside text) |
| `src/platform/` | `helper.js` and `helper.ps1` (windows, DPAPI, Recycle Bin, command parsing), `process.js` (child processes with limits) |
| `src/tools/` | One file per group; a registry with description, input schema, `assess`, `run` |
| `src/browser/` | Browser session, reading of forms, matching of fields |
| `src/ai/` | Planner loop and instructions for Claude |
| `src/mcp/` | JSON-RPC over stdio and the bridge |
| `src/web/`, `public/` | HTTP server, routes, interface |
| `test/` | `unit`, `integration`, `e2e`, `support` (stand-ins) |

Dependencies point downwards only: tools know nothing of the engine, policy is free of input and output.

## Tool contract

```js
{ name, title, description, schema,          // JSON Schema subset, no extra fields allowed
  assess(input, ctx) => { level: 'allow'|'ask'|'refuse', category, title, details[], reason, ruleKey?, fingerprint? },
  run(input, ctx)    => { text, data?, image?, foreign? } }
```

`ctx` holds the job, an abort signal, and services. `category` is one of read, change, command, start, signin, submit, send, publish, delete, install, pay, system, linkedin. `ruleKey` is missing when no permanent permission is possible. A tool can throw `NeedsApproval` while running (a click turns out to send a form) or `NeedsPerson` (CAPTCHA); the executor then asks and tries again.

## HTTP interface

JSON under `/api`, `Authorization: Bearer <token>`; errors are `{ "error": { "code", "message", "field?" } }`. `GET /api/health` is open and reveals only the product name and version. `POST /api/session` exchanges a one-time code for the page's token. `GET /api/events` is an event stream. Resources: `jobs`, `approvals`, `rules`, `playbooks`, `schedules`, `profiles`, `credentials`, `mail-accounts`, `settings`, `log`, `tools`, `stop`, `resume`. The full contract is in the API document.

## Main flows

- **Playbook:** route validates parameters, engine queues a job, runner takes its turn, each step goes through the executor, result values are kept for `{{steps.name}}`.
- **Goal:** the planner sends the conversation to Claude, receives one tool call, runs it through the executor, returns the result marked as foreign content, until the final answer or a limit.
- **Claude desktop:** the first tool call opens a session job. A waiting approval answers after 25 seconds with "waiting" and the step number; `deskhand_continue` fetches the result.
- **Approval:** stored in the database, announced by an event, decided by the page, expiring after 30 minutes by default. The fingerprint is compared again at execution.
- **Stop:** sets a stop flag, triggers all abort signals, ends child process trees, cancels approvals.

## Error handling

Expected failures are `StepError` with a sentence for the person and optionally a hint; they fail the step. Unknown errors are logged with an identifier and shown as "unexpected error". A failed step ends a playbook unless the step says "continue"; Claude receives the error and may choose another way. Process-level handlers log and keep the service alive for errors in one job.

## Configuration

| Variable | Meaning | Default |
|---|---|---|
| `PORT` | Port on 127.0.0.1 | 4870 |
| `DESKHAND_DATA` | Data folder, created at first start | `%LOCALAPPDATA%\Deskhand` |
| `DESKHAND_AI_URL` | Other address of the Claude service, for tests | official address |
| `DESKHAND_BROWSER`, `DESKHAND_HEADLESS` | Browser channel, invisible browser for tests | Edge, visible |

Everything else is a setting in the interface.

## Observability

Table `log` for jobs, decisions, sign-ins of pages, settings changes; `deskhand.log` in the data folder for technical errors, limited in size. Both pass the redactor.

## Trade-offs

| Decision | Gain | Price |
|---|---|---|
| One job at a time | No fights over focus and keyboard | Longer waiting |
| Service in the user's session, not a Windows service | Desktop reachable | Runs only while signed in |
| PowerShell helper instead of a native module | Nothing to compile or sign | About two seconds for the first window step |
| Token in page storage instead of a cookie | Other local servers never receive it, no cross-site requests | Strict content security policy needed |
| Asking for unknown buttons and commands | Safe default | More questions until rules exist |

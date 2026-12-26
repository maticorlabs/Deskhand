# Product requirements document: Deskhand

## Goals

1. Carry out everyday PC work from a plain-word goal or a saved playbook: sites, forms, sign-ins, mail, commands, desktop programs, notes and files.
2. Keep the person in control: nothing with an outside effect happens without approval or a narrow rule the person made.
3. Work without an AI for repeated work, and with either an Anthropic API key or the Claude desktop app for new work.
4. Be usable by a non-technical owner within five minutes.

Not goals: replacing the person on LinkedIn, passing bot checks, managing other computers.

## Features and priority

| ID | Feature | Priority |
|---|---|---|
| F1 | Job engine: one job at a time, queue, steps, results, history | Must |
| F2 | Approvals with exact content, permission rules, payments always asked | Must |
| F3 | Emergency stop and resume | Must |
| F4 | Commands and command line programs with classification | Must |
| F5 | Start programs; list, read, click and type in windows; keys; Notepad | Must |
| F6 | Files in allowed folders | Must |
| F7 | Browser: open, read, fill, select, tick, click, submit, screenshot | Must |
| F8 | Form profiles matched by label | Must |
| F9 | Credential vault, sign-in bound to the origin, generated passwords for registration | Must |
| F10 | Mail: list, search, read, draft, send, reply | Must |
| F11 | Playbooks with parameters, result passing, examples, import and export | Must |
| F12 | AI planner with an API key, limits on steps and tokens | Must |
| F13 | MCP server for the Claude desktop app | Must |
| F14 | Schedules: once, daily, weekdays, interval | Must |
| F15 | Activity log with search and screenshots | Must |
| F16 | Person steps: question, one-time code, CAPTCHA, LinkedIn final button | Must |
| F17 | Local web interface, first-start guide, light and dark, narrow windows | Must |
| F18 | Save a finished job as a playbook | Should |
| F19 | LinkedIn assistance with a daily limit on opened pages | Should |
| F20 | Clean-up of old screenshots and jobs after a chosen number of days | Should |
| F21 | Attachments in mails, uploads in forms | Could, not in version 1 |
| F22 | Notification outside the browser when an approval waits | Could, not in version 1 |

## MVP

F1 to F20. Version 1 covers the complete range of an operator's work, so no Must feature may be shipped as a placeholder.

## Roadmap

| Version | Content |
|---|---|
| 1.0 | MVP |
| 1.1 | Mail attachments, form uploads, Windows notification for waiting approvals |
| 1.2 | OAuth sign-in for mail providers, sign-in to desktop programs with stored credentials |
| 2.0 | Picture-based control for programs without accessibility information, several PCs |

## Dependencies

| Dependency | Used for | If missing |
|---|---|---|
| Windows 10/11 with Windows PowerShell 5.1 | Commands, UI Automation, DPAPI | Product does not run |
| Node.js 24 | Runtime, SQLite | `start.cmd` explains how to get it |
| Edge or Chrome | Browser steps | Browser steps fail with an explanation, the rest works |
| Anthropic API key or Claude desktop app | Goals in plain words | Playbooks still work |
| Mail server with IMAP and SMTP password | Mail | Mail steps ask to add an account |

## Risks

| Risk | Effect | Answer |
|---|---|---|
| Injected instructions in pages or mails | AI is steered to a harmful step | Program-side approvals; foreign text marked; own interface, terminals and browsers cannot be operated through window steps |
| Approval fatigue | Person clicks approve without reading | Few, readable questions; narrow rules; risk shown in words |
| Approved content changes before execution | Something else is sent | Content fingerprint checked again immediately before the action |
| Credential theft by a look-alike site | Password lost | Exact origin check, https only except on this PC |
| LinkedIn restricts the account | Owner loses reach | Person signs in and publishes; no schedules; limit; risk shown |
| Another program on the PC calls the local server | Takes control | Token, Host and Origin checks |
| Program updates change labels | Playbook breaks | Label-based matching, clear error, edit step |
| AI cost | Unexpected bill | Limits per job, tokens shown |

## Release criteria

1. All Must requirements have passing automated tests, or are listed as not verifiable here with the reason.
2. No open defect of severity critical or high.
3. Dependency audit without high or critical findings.
4. First start on an empty data folder works and shows guidance.
5. Tests confirm: no action with outside effect without approval, no secret in log, API answers or AI messages.
6. README explains start, connection to the Claude desktop app, safety model and limits, and states that live services were not tested.

# Product definition: Deskhand

## Vision

A dependable pair of hands at the PC. You say what has to be done, Deskhand does it on your own computer, asks before anything that has consequences, and keeps a record you can read.

## Personas

| Persona | Situation | Needs from Deskhand |
|---|---|---|
| **Office owner** | Runs a small company, registers on portals, answers mail, keeps notes. Not technical. Often connected by Remote Desktop with a narrow window | Plain words, one clear next step, trust that nothing is sent unseen |
| **PC administrator** | Repeats the same commands and clicks on the PC every week | Playbooks with parameters, schedules, readable output, a log as evidence |
| **Claude desktop user** | Has a Claude subscription but no API key | Claude operates the PC through Deskhand with the same approvals and log |

## Value proposition

- **Two speeds:** a goal in plain words for new work, a playbook for repeated work. A finished job can be saved as a playbook that runs without AI.
- **You approve the effect, not the program:** the exact mail, form or command is shown, and only that is carried out.
- **Passwords stay with Windows:** the AI only knows the name of a credential.
- **Everything on this PC:** no account, no telemetry, no cloud apart from the AI you choose.

## Success measures

| Measure | Target for version 1 |
|---|---|
| Time from first start to the first finished playbook | under 5 minutes, without a manual |
| Actions with outside effect executed without an approval or a matching rule | 0, proven by automated tests |
| Stored credential values found in log, screenshots data, AI messages or API answers | 0, proven by automated tests |
| Emergency stop until no further step starts | under 2 seconds |
| Failed steps with an explanation and, in the browser, a screenshot | all |

## MVP scope

1. Jobs from a goal (API key) and from the Claude desktop app (MCP).
2. Playbooks: create, edit, parameters, run, schedule, import, export, save from a job, and ready-made examples.
3. Tools for commands, programs and windows, Notepad and text files, browser, mail, and asking the person.
4. Form profiles, credential vault, mail accounts.
5. Approvals, permission rules, emergency stop, activity log with screenshots.
6. LinkedIn assistance within the limits below.
7. Local web interface with first-start guidance; `start.cmd` for people who do not use a terminal.

## Deliberately excluded

- Any switch that turns off all approvals.
- Solving CAPTCHAs or one-time codes, payments without the person.
- LinkedIn: unattended runs, bulk actions, pressing the final button. LinkedIn restricts accounts for automation, so the interface also states the remaining risk.
- Remote control from other devices, several users, macOS and Linux, OAuth mail sign-in, control by picture recognition.

## Decisions

- Priority order when goals conflict: safety, then honesty about what happened, then convenience.
- Version 1 is free software for one PC. Pricing is an open business decision for the owner and does not affect the build.

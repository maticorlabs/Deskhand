# Security: threat model and coding standards

## What is worth protecting

Stored passwords and the API key; the person's accounts and mail; files and settings of the PC; the authority to approve.

## Who could attack

| Attacker | Way | Defence |
|---|---|---|
| Website, mail sender or file author | Text that gives the AI instructions | Text is marked as foreign with a random boundary; effects need approval by the program, whatever the AI says |
| Same | Look-alike sign-in page | Credential only on the exact origin; https except on this PC; checked on the very document that is filled |
| Same | Button that says "Next" but sends a form | Submit buttons are recognised by structure; form transmissions of the main page are blocked at network level unless approved |
| Website in another tab | Requests to 127.0.0.1, DNS rebinding | Host and Origin checks, bearer token that no other site has |
| The AI itself, mistaken or steered | Approving its own step | Own address refused in the browser; window steps refuse browsers, terminals, the Run dialog, security prompts and the Claude app; the MCP bridge has no approve function |
| Another Windows user | Reading data folder or calling the port | Folder rights, DPAPI, token |
| Author of an imported playbook | Harmful steps, for example reading mail and opening an address that contains it | Import checks the format. The playbook and every copy of it are marked `unchecked`, like a playbook made from a job of Claude, until the person has saved them in the editor. Until then the executor is as strict as for steps of Claude in the desktop app: every address and every text for a site is asked for, permanent permissions neither count nor can be given, and every question says that the step was not checked. The mark is copied into the job, also for schedules |
| Parameter or page value | Becoming part of a command | Values are passed to PowerShell as variables, to programs as separate arguments without a shell |

Accepted remaining risk: links that stand on a page which the person has approved are free. A hostile approved site that also gets Claude to follow its instructions could learn a few bits from the choice between its links. No text leaves this way, and every press is in the activity.

Not covered: malware already running as the same user, a person who approves something harmful, faults in Windows, the browser or the AI provider.

In own playbooks the person is the author: reading, opening addresses and pressing controls without words of consequence run without a question. In steps of Claude and of unchecked playbooks a control of a program is free only if it is known as harmless or if pressing it only shows or selects something; Windows itself says so (UI Automation patterns). The last entry of a menu can do anything and is therefore asked for.

## Rules for the code

1. A step runs only through `core/executor`. No route, planner or schedule calls a tool directly.
2. `assess` decides on what will really happen, not on descriptions from the AI. When unsure: ask. When the check itself fails: ask or refuse, never allow.
3. The approved fingerprint is compared again directly before the effect. An approval is used once.
4. Payments, disguised commands and LinkedIn steps have no rule key.
5. Child processes: `shell: false`, absolute program path from the search path without the current folder, time limit, ended with all their children.
6. PowerShell commands are judged by the syntax tree, not by text search; only listed commands with constant or variable arguments are free.
7. File paths: absolute, real path of the nearest existing parent inside an allowed folder; no device names, streams or network paths.
8. Secrets exist in clear text only in memory at the moment of use, are registered with the redactor first, and are never part of an exception, result, log entry or address.
9. Every request body is checked against a schema with no unknown fields; at most 1 MB.
10. The interface inserts text only with `textContent`; content security policy `default-src 'none'` with own sources only; no inline script.
11. SQL only with bound parameters, only in `store/db.js`.
12. Errors for the person contain no stack traces and no file paths of the program.
13. Tests use generated test secrets and local addresses.

## Checks before release

Tests for each row of the table above that Deskhand can influence, `npm audit`, a search for secrets in outputs, and a separate security review.

# Technology evaluation: Deskhand

Boundary conditions: Windows only, one user, no paid service needed to build or run, slow PCs, tools on this machine are Node.js 24, npm, Git and Microsoft Edge. Versions and licences were read from the npm registry on 26 December 2026.

## Frontend

| Option | For | Against |
|---|---|---|
| **Plain HTML, CSS and JavaScript modules** | No build step, nothing to audit, strict content security policy is easy, starts fast | More own code for lists and forms |
| React with Vite | Large ecosystem | Build chain and hundreds of packages for nine pages |
| Electron window | Own window and tray | Over 100 MB, own browser to keep updated |

**Chosen: plain modules** served by the local server. Text is always inserted as text, never as HTML.

## Backend

| Option | For | Against |
|---|---|---|
| **Node.js 24, ES modules, `node:http`** | On the machine, good process control, official Claude and Playwright packages | Windows UI Automation needs a helper |
| .NET | Direct access to UI Automation and DPAPI | No SDK on the machine, larger download |
| Python | Many automation packages | Not on the machine |

**Chosen: Node.js.** Windows functions run in one long-lived Windows PowerShell 5.1 helper, which is part of Windows and reaches UI Automation, DPAPI, the Recycle Bin and the PowerShell parser through .NET. Express was rejected: about 40 routes need only a small router.

## Database

| Option | For | Against |
|---|---|---|
| **`node:sqlite`** | Built in, one file, transactions, no native package | Marked as still developing in some Node versions |
| better-sqlite3 | Mature | Native binary must fit the Node version |
| JSON files | Simple | Damage on interrupted writing, slow search |

**Chosen: `node:sqlite`**, all access in one module so that it can be exchanged.

## Libraries

| Task | Chosen | Licence | Rejected |
|---|---|---|---|
| Claude | `@anthropic-ai/sdk` 1.x | Apache-2.0 | Own HTTP calls: retries and error types would be rebuilt |
| Browser | `playwright-core` 1.x with installed Edge or Chrome | Apache-2.0 | Selenium: separate driver; Puppeteer: weaker label search |
| Send mail | `nodemailer` | MIT-0 | Own SMTP: encoding and header safety are error-prone |
| Read mail | `imapflow` and `mailparser` | MIT | `node-imap`: old |
| MCP server | Own small stdio server | own | Official SDK brings an HTTP framework and schema library that a bridge with one transport does not use |

Six direct runtime packages are the upper limit (NFR-10); this selection has five.

## Testing

`node --test` with `playwright-core` for the interface. Jest and Vitest add packages without a benefit here. Stand-ins for SMTP, IMAP, Claude and the test website are small servers in the test folder.

## Packaging

| Option | For | Against |
|---|---|---|
| **Folder with `start.cmd`** | Transparent, no installer rights, easy to update | Node.js must be present |
| Single executable | No Node.js needed | Playwright and helper script are hard to embed; unsigned files trigger warnings |
| Windows service | Runs without sign-in | Has no access to the desktop, so window steps cannot work |

**Chosen: folder with `start.cmd`.**

## Maintainability, security, scale

- One language, no build, about 15 modules with narrow interfaces.
- Few packages keep the audit small. The lock file is part of the project.
- Scale is one person and thousands of jobs; SQLite with indexes is far from its limits.
- Cost: no fees. Only goals with an API key create costs at Anthropic.

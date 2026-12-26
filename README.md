# Deskhand

A PC operator for Windows that works on your own computer. Tell it what to do, or run saved steps, and it opens web pages, fills in registration forms, signs in with stored credentials, reads and writes mail, runs commands, starts programs, works in their windows and writes in Notepad. It asks you before every step that sends, buys, deletes, installs, publishes, signs in or changes something.

There are three ways to use it:

1. **Playbooks**: saved steps with values and schedules. No AI, no costs.
2. **Claude desktop app**: Claude uses Deskhand as a set of tools (MCP). No API key needed.
3. **Goals in your own words** on the page of Deskhand. Needs an [Anthropic API key](https://platform.claude.com), which is billed by use.

## Start

You need Windows 10 or 11, [Node.js 24](https://nodejs.org) or newer, and Microsoft Edge or Google Chrome.

1. Put the folder where it can stay, for example into your user folder.
2. Double-click `start.cmd`. The first start loads the needed packages from the internet and takes a minute.
3. The page opens in your browser. Follow "First steps"; the example "Check this PC" needs no account.

`start.cmd` also opens the page again when Deskhand is already running. `stop.cmd` or Settings, "End Deskhand", ends it. Schedules run only while Deskhand is running. To start it with Windows, put a shortcut to `start.cmd` into the folder that `shell:startup` opens.

## Connect the Claude desktop app

Settings, "Claude desktop app" shows the entry for your PC. In the Claude app, open Settings, Developer, Edit Config, add it and restart the app:

```json
{
  "mcpServers": {
    "deskhand": { "command": "C:\\Program Files\\nodejs\\node.exe", "args": ["C:\\path\\to\\deskhand\\src\\main.js", "mcp"] }
  }
}
```

Then ask Claude, for example: "Use Deskhand to list my unread mail and write a summary into Notepad." Deskhand starts by itself if necessary. Approvals are given on the page of Deskhand, never in the Claude app; Claude waits and fetches the result afterwards.

## What it can do

| Area | Steps |
|---|---|
| Browser | Open and read pages, fill fields by label, fill a whole form from form data, press buttons, send forms, sign in, create an account with a generated password, picture of the page |
| Mail | List and search, read, draft, send, reply, with attachments (IMAP and SMTP with password or app password) |
| Files | List, read, write, inside allowed folders |
| Commands | PowerShell and programs, with a time limit |
| Windows | List windows, read controls, press, enter text, choose, keys, picture, close, start programs |
| Notepad | Write a text, optionally save it |
| Person | Ask a question, hand over a task and wait |

## Safety

- **You decide.** A step with an effect waits for you and shows exactly what will happen: every form value, the whole mail, the whole command. If anything changes before it runs, you are asked again. "Always" allows exactly this command, button, file, recipient or sign-in and nothing else. It is not offered for paying, for LinkedIn and for commands that hide what they do.
- **Some things it never does itself**, whoever asks: fill in card numbers, solve CAPTCHAs, enter one-time codes, answer the administrator question of Windows, use its own page or data folder, or touch files outside the allowed folders with its file steps. It hands these over to you or refuses.
- **Commands are powerful.** An approved command can do everything your Windows user can do. Read it before you approve it; warnings on the slip point out disguised parts.
- **Passwords** are encrypted by Windows for your user (DPAPI). They are entered only at the exact address they were stored for, never given to Claude and removed from results and logs. Programs that run under your Windows user could decrypt them; this protects against copies of the disk and other users, not against malware in your account.
- **Text from outside is data.** Pages, mails and files are marked for Claude as foreign text. If a page still talked Claude into something, the step would stop at your approval or at a refusal. Before Claude follows a link to a new site or types anything into a site that you have not named or approved in this job, you are asked. The same holds for the dialogs of programs, because they can open and save files anywhere. As soon as Claude has seen a mail, a file, a window or another site, it is also asked for every text it enters on a site and for every address it has put together itself, so that private contents cannot leave unseen. In the Claude desktop app this is always so, because Deskhand does not know what else stands in the conversation. Your stored form data is entered for Claude only after a question, unless your goal names it.
- **Playbooks from a file or from a job of Claude** were not written by you. Until you have opened and saved one in the editor, Deskhand asks as often as for steps of Claude, and permanent permissions do not count. The same holds for copies of it. In your own playbooks reading, opening addresses and harmless buttons need no question, so read the steps before you save.
- **Only this PC.** The page listens on 127.0.0.1 and works only when Deskhand itself opened it. "Stop everything" stops the job and all schedules at once. A program that already runs under your Windows user could unlock a page for itself, just as start.cmd does. Deskhand cannot prevent that, but every unlocked page is written to the log.
- Reading a page or a file, writing a new file inside the allowed folders and commands that only read run without a question.

What leaves the PC: with goals or the Claude app, the goal and the results of the steps (page texts, mail texts, pictures) go to Anthropic. Playbooks send nothing to Anthropic. The recommended model Claude Opus 5.6 needs an Anthropic account that allows 30 days of data retention.

## Limits

- LinkedIn and similar networks do not allow software to act for members. Deskhand opens such pages and prepares texts; you press the last button.
- Mail accounts that require a sign-in in the browser (outlook.com, many Microsoft 365 accounts) do not work.
- Windows of programs that run as administrator cannot be operated. Programs that draw their own controls (games, some remote programs) are only visible as a picture.
- Keys can be sent only while the screen is connected and unlocked. Everything else also works while a Remote Desktop session is disconnected.
- One job runs at a time.

**What was tested:** all steps against local stand-ins: a test site, IMAP and SMTP servers on this PC, own test windows, a simulated Claude API and an MCP test client. The live Claude API, real mail providers, LinkedIn and the real Claude desktop app were not part of the tests.

## Settings through the environment

| Variable | Meaning | Default |
|---|---|---|
| `PORT` | Port on 127.0.0.1 | 4870 |
| `DESKHAND_DATA` | Data folder, created at the first start and then readable only for you. The rights of a folder that already exists are not changed | `%LOCALAPPDATA%\Deskhand` |
| `DESKHAND_BROWSER` | `msedge` or `chrome`; otherwise the choice under Settings | |
| `DESKHAND_HEADLESS` | `1`: browser without a window | |
| `DESKHAND_STEP_WAIT` | Seconds the Claude app waits before a step counts as waiting | 25 |
| `DESKHAND_AI_URL` | Another address for the Claude API, for tests | |

To update, end Deskhand, replace the whole program folder with the new version and start it again. Do not copy the new files over the old ones, or old packages may remain. Your data is in the data folder and stays; the database is copied before a new version changes it.

To back up, end Deskhand and copy the data folder. Passwords can be read again only by the same Windows user on the same PC. To remove Deskhand, end it and delete its folder and the data folder.

## Development

```
npm ci
npm start            start without opening a page
npm run demo         invented data in a temporary folder, to look at the interface
npm run build        checks syntax and imports; there is no compile step
npm test             unit, integration, API and end-to-end tests, about two minutes on an idle PC, longer on a busy one
npm run test:unit    one group alone; also test:integration, test:api and test:e2e
npm audit            known weaknesses of the packages
```

`.github/workflows/ci.yml` runs the same checks on a Windows machine of GitHub.

The tests use temporary folders, open only their own windows and contact no outside address. `src/core` holds jobs, approvals and schedules, `src/policy` the decisions allow, ask or refuse, `src/tools` the steps, `src/browser`, `src/mail` and `src/platform` the outside world, `src/ai` and `src/mcp` the two ways for Claude, `src/web` and `public` the interface. Every step, whoever plans it, goes through `src/core/executor.js`.

## Licence

No licence has been chosen yet, so all rights are reserved.

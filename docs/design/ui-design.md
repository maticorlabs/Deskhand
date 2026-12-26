# Interface design: Deskhand

## Idea

Deskhand is a colleague at the next desk. The interface is its worksheet: numbered steps in the order they happened, and a tear-off slip when it needs a signature. No chat bubbles, no robot pictures, no emoji. Sentences are short and name the thing: "Send this mail?", not "Action required".

## Journeys

1. **First start:** `start.cmd` -> page "Work" with the guide -> "Try the example" -> steps appear -> result. Then: allowed folder, form data, sign-ins, Claude, each with a link.
2. **New work:** type goal -> watch steps -> sign slips -> read summary -> "Save as playbook".
3. **Repeated work:** Playbooks -> Run -> enter values -> watch. Or Schedules -> New.
4. **Doubt:** "Stop everything" from any page -> banner "Stopped. Nothing runs until you resume." -> Resume.
5. **Looking back:** Activity -> search -> job -> step with input, result, decision, picture.

## Screens

```
Wide (from 900 px)
+----------------+-----------------------------------------------------------+
| DESKHAND       | Work                                   [ Stop everything ]|
|                | +-------------------------------------------------------+ |
| Work        1  | | What should be done?                                  | |
| Playbooks      | | [ text area                                         ] | |
| Schedules      | | with Claude, asks before anything is sent     [Start] | |
| Activity       | +-------------------------------------------------------+ |
| Form data      | Now: Register at the supplier portal         2 min  [Stop]|
| Sign-ins, mail |  1  Opened supplier.example/register            done      |
| Settings       |  2  Filled 8 of 9 fields                        done      |
|                |  3  Send the form                               waits     |
|                | - - - - - - - - - - - - - - - - - - - - - - - - - - - - - |
|                | | Send this form?            supplier.example            | |
|                | | Button: Create account                                 | |
|                | | Company   Example Ltd                                  | |
|                | | Password  from credential "Supplier portal"            | |
|                | | Not filled: VAT number                                 | |
|                | | [Approve and send] [Do not send]  [ ] always allow     | |
+----------------+-----------------------------------------------------------+

Narrow (below 900 px): top bar with name, page menu and Stop; one column.
```

| Screen | Content | Empty state |
|---|---|---|
| Work | Goal, running job, slips, last jobs, guide until its points are done | "Nothing is running." with example playbook |
| Playbooks | List with Run, Edit, more; editor: name, parameters, steps with a form for each tool, checks while saving | "Save a finished job as a playbook or create one." |
| Schedules | Sentence per schedule: "Every weekday at 08:30: Morning routine. Next: Mon 28 Dec" | "Nothing planned." |
| Activity | Search, state filter, jobs; details as worksheet | "Finished work appears here." |
| Form data | Profiles with fields, own fields | Says why it helps, "Add my company" |
| Sign-ins, mail | Credentials (never shown), mail accounts with "Test connection" | Explains Windows encryption |
| Settings | Claude, Claude desktop app, folders, browser, questions and rules, clean-up | - |
| Locked | "This page is not unlocked." and how to use `start.cmd` | - |

## Design system

**Colour** (light / dark). Text contrast at least 4.5:1.

| Role | Light | Dark |
|---|---|---|
| Ground | `#e9eeea` | `#0f1512` |
| Sheet | `#fbfdfb` | `#18211c` |
| Ink | `#15201b` | `#e6eee9` |
| Quiet ink | `#4c5b53` | `#a3b3aa` |
| Line | `#c5d0c9` | `#33423a` |
| Accent, bench green | `#0a6450` | `#63d2b4` |
| Slip, waiting | `#fff1cf` with `#6f4600` | `#3a2d10` with `#ffd58a` |
| Stop, failure | `#a8231b` | `#ff9d92` |

Green is only for things that can be pressed and for "done"; yellow only for "waits for you"; red only for stop and failure.

**Type:** headings and step numbers in Bahnschrift (part of Windows), text in Segoe UI, commands in Cascadia Mono or Consolas. Sizes 14, 16, 20, 28 px; line length up to 72 characters.

**Space:** steps of 4 px; sheets have 20 px padding (14 narrow), 6 px corner radius, one line border, no shadow except dialogs.

**Components:** button (main, plain, danger, quiet), field with label above and help below, worksheet step (number, sentence, state word, details on opening), slip with dashed tear line, state word with sign, notice, dialog, table that becomes cards when narrow.

## States

- Loading: the area keeps its height and says "Loading"; after 10 seconds an explanation with "Try again".
- Error: sentence, what to do, "Try again"; entered text is never lost.
- Connection lost: banner "Deskhand is not running or not reachable", reconnects by itself.
- Stopped: red line across the top with Resume.
- Waiting: number beside "Work" and in the page title, for example "(1) Deskhand".
- Danger: deleting asks in a dialog that names the object.

## Approval slips

The question names the effect. Below are the exact contents; long text scrolls inside the slip and shows its length. Warnings stand above the buttons. The approve button repeats the verb ("Send mail", "Run command"). It is not focused automatically, and it accepts no press during the first half second, so that a key pressed for something else does not approve. "Always allow" is present only when a rule is possible and says exactly what will be allowed.

## Responsive and accessible

- Works from 360 px to wide screens; no sideways scrolling except inside command output.
- Landmarks, one `h1` per page, labels on all fields, errors linked with `aria-describedby`, state never by colour alone.
- New slips and finished jobs are announced through a live region. Focus goes into dialogs and back.
- Follows the system's light or dark setting, with a manual choice; respects reduced motion.

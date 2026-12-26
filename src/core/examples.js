const param = (name, label, more = {}) => ({ name, label, ...more });

/** Playbooks of the first start. The first one needs no account and no answer. */
export const EXAMPLES = [
  {
    name: 'Check this PC', description: 'Notes free disk space, memory and the programs that use the most of it in a text file. Works without any account.',
    steps: [
      { tool: 'run_powershell', title: 'Read disks', save_as: 'disks', input: { script: 'Get-PSDrive -PSProvider FileSystem | Where-Object Used | Format-Table Name, @{n="Free GB";e={$_.Free/1GB};f="N1"}, @{n="Used GB";e={$_.Used/1GB};f="N1"} -AutoSize | Out-String' } },
      { tool: 'run_powershell', title: 'Read programs', save_as: 'programs', input: { script: 'Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 | Format-Table ProcessName, @{n="Memory MB";e={$_.WorkingSet64/1MB};f="N0"} -AutoSize | Out-String' } },
      { tool: 'write_file', title: 'Write the report', input: { path: 'pc-check-{{today}}.txt', mode: 'replace', text: 'PC check of {{now}}\n\nDisks\n{{steps.disks}}\n\nPrograms with the most memory\n{{steps.programs}}\n' } },
    ],
  },
  {
    name: 'Write a note in Notepad', description: 'Opens Notepad with your text and saves it as a file.',
    params: [param('text', 'Text of the note', { type: 'long' })],
    steps: [{ tool: 'write_notepad', title: 'Write the note', input: { text: '{{text}}', path: 'note-{{today}}.txt' } }],
  },
  {
    name: 'Fill in a registration form', description: 'Opens a form, fills it with stored form data and sends it after you have checked every value. Add your company under Form data first.',
    params: [param('address', 'Web address of the form'), param('profile', 'Name of the form data')],
    steps: [
      { tool: 'browser_open', title: 'Open the form', input: { address: '{{address}}' } },
      { tool: 'browser_fill_profile', title: 'Fill in the data', input: { profile: '{{profile}}' } },
      { tool: 'wait_for_person', title: 'You check the form', input: { task: 'Please check the form in the browser window of Deskhand, fill in what is missing and accept the terms if you agree. Do not send it yet.' } },
      { tool: 'browser_submit', title: 'Send the form', input: {} },
    ],
  },
  {
    name: 'Sign in to a site', description: 'Opens the sign-in page of a site and signs in with a stored credential.',
    params: [param('address', 'Web address of the sign-in page'), param('credential', 'Name of the credential')],
    steps: [
      { tool: 'browser_open', title: 'Open the sign-in page', input: { address: '{{address}}' } },
      { tool: 'browser_sign_in', title: 'Sign in', input: { credential: '{{credential}}' } },
    ],
  },
  {
    name: 'List unread mail', description: 'Writes sender and subject of the newest unread mails into a text file. Needs a mail account.',
    steps: [
      { tool: 'mail_list', title: 'Look for unread mail', save_as: 'mails', input: { unread: true, limit: 30 } },
      { tool: 'write_file', title: 'Write the list', input: { path: 'unread-{{today}}.txt', mode: 'replace', text: 'Unread mail, {{now}}\n\n{{steps.mails}}\n' } },
    ],
  },
  {
    name: 'Send a mail', description: 'Sends a mail after you have approved it. Needs a mail account.',
    params: [param('to', 'Recipient'), param('subject', 'Subject'), param('text', 'Text', { type: 'long' })],
    steps: [{ tool: 'mail_send', title: 'Send the mail', input: { to: ['{{to}}'], subject: '{{subject}}', text: '{{text}}' } }],
  },
  {
    name: 'Prepare a LinkedIn post', description: 'Puts your text into Notepad and opens LinkedIn. You paste and publish the post yourself, because LinkedIn does not allow software to act for members.',
    params: [param('text', 'Text of the post', { type: 'long' })],
    steps: [
      { tool: 'write_notepad', title: 'Put the text into Notepad', input: { text: '{{text}}' } },
      { tool: 'browser_open', title: 'Open LinkedIn', input: { address: 'https://www.linkedin.com/feed/' } },
      { tool: 'wait_for_person', title: 'You publish the post', input: { task: 'Please copy the text from Notepad into a new post in the browser window of Deskhand, check it and publish it.' } },
    ],
  },
];

/** Creates the examples once. Deleted examples do not come back. */
export function addExamples({ store, playbooks }) {
  if (store.settings.get('examplesAdded')) return;
  store.transaction(() => {
    for (const example of EXAMPLES) if (!store.playbooks.byName(example.name)) playbooks.save(example);
    store.settings.set('examplesAdded', true);
  });
}

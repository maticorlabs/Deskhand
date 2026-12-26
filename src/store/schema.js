/** Ordered migrations. Never change an entry that was released; add a new one. */
export const MIGRATIONS = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

  CREATE TABLE playbooks (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    params TEXT NOT NULL,
    steps TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE schedules (
    id INTEGER PRIMARY KEY,
    playbook_id INTEGER NOT NULL REFERENCES playbooks(id) ON DELETE CASCADE,
    params TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('once','daily','weekdays','interval')),
    at TEXT,
    time TEXT,
    minutes INTEGER CHECK (minutes IS NULL OR minutes >= 5),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
    next_run_at TEXT,
    last_run_at TEXT,
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX schedules_due ON schedules(active, next_run_at);

  CREATE TABLE jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('goal','playbook','claude')),
    title TEXT NOT NULL,
    goal TEXT,
    playbook_id INTEGER REFERENCES playbooks(id) ON DELETE SET NULL,
    schedule_id INTEGER REFERENCES schedules(id) ON DELETE SET NULL,
    params TEXT NOT NULL DEFAULT '{}',
    state TEXT NOT NULL CHECK (state IN ('queued','running','waiting','done','failed','stopped','interrupted')),
    source TEXT NOT NULL CHECK (source IN ('person','schedule','claude')),
    summary TEXT,
    error TEXT,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    started_at TEXT,
    ended_at TEXT
  ) STRICT;
  CREATE INDEX jobs_state ON jobs(state);
  CREATE INDEX jobs_created ON jobs(created_at);

  CREATE TABLE steps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    title TEXT NOT NULL,
    tool TEXT NOT NULL,
    input TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('running','waiting','done','failed','refused','denied','stopped')),
    output TEXT,
    error TEXT,
    hint TEXT,
    picture TEXT,
    decision TEXT CHECK (decision IS NULL OR decision IN ('allowed','rule','approved','denied','expired','refused')),
    started_at TEXT NOT NULL,
    ended_at TEXT,
    UNIQUE (job_id, seq)
  ) STRICT;

  CREATE TABLE approvals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    step_id INTEGER NOT NULL REFERENCES steps(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('approval','person')),
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    details TEXT NOT NULL,
    reason TEXT NOT NULL,
    warnings TEXT NOT NULL,
    rule_key TEXT,
    fingerprint TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending','approved','denied','expired','cancelled')),
    answer TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    decided_at TEXT
  ) STRICT;
  CREATE INDEX approvals_state ON approvals(state);

  CREATE TABLE rules (
    id INTEGER PRIMARY KEY,
    rule_key TEXT NOT NULL UNIQUE,
    scope TEXT NOT NULL CHECK (scope IN ('playbooks','all')),
    label TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    uses INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE TABLE profiles (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    fields TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE credentials (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    kind TEXT NOT NULL CHECK (kind IN ('site','mail')),
    target TEXT NOT NULL,
    username_enc TEXT NOT NULL,
    secret_enc TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_used_at TEXT
  ) STRICT;

  CREATE TABLE mail_accounts (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    from_name TEXT NOT NULL,
    from_address TEXT NOT NULL,
    imap_host TEXT NOT NULL,
    imap_port INTEGER NOT NULL,
    imap_secure INTEGER NOT NULL,
    smtp_host TEXT NOT NULL,
    smtp_port INTEGER NOT NULL,
    smtp_secure INTEGER NOT NULL,
    credential_id INTEGER NOT NULL REFERENCES credentials(id) ON DELETE RESTRICT,
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    type TEXT NOT NULL,
    job_id INTEGER,
    text TEXT NOT NULL,
    data TEXT NOT NULL DEFAULT '{}'
  ) STRICT;
  CREATE INDEX log_at ON log(at);
  CREATE INDEX log_job ON log(job_id);

  CREATE TABLE counters (
    name TEXT NOT NULL,
    day TEXT NOT NULL,
    value INTEGER NOT NULL,
    PRIMARY KEY (name, day)
  ) STRICT;
  `,
  // 1: came from a file or from a job of Claude and was not yet opened and saved in the editor.
  'ALTER TABLE playbooks ADD COLUMN unchecked INTEGER NOT NULL DEFAULT 0 CHECK (unchecked IN (0,1));',
];

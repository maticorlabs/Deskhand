# Database design: Deskhand

One SQLite file `deskhand.db` in the data folder, opened by one process. `journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000`. Times are ISO 8601 text in UTC. JSON columns are written and read only by `src/store/db.js`.

## Tables

| Table | Columns (all `NOT NULL` unless marked ?) |
|---|---|
| `settings` | `key` TEXT PK, `value` TEXT (JSON) |
| `jobs` | `id` INTEGER PK, `kind` TEXT CHECK (goal, playbook, claude), `title` TEXT, `goal` TEXT?, `playbook_id` INTEGER? -> playbooks ON DELETE SET NULL, `schedule_id` INTEGER? -> schedules ON DELETE SET NULL, `params` TEXT JSON, `state` TEXT CHECK (queued, running, waiting, done, failed, stopped, interrupted), `source` TEXT CHECK (person, schedule, claude), `summary` TEXT?, `error` TEXT?, `tokens_in` INTEGER, `tokens_out` INTEGER, `created_at` TEXT, `started_at` TEXT?, `ended_at` TEXT? |
| `steps` | `id` INTEGER PK, `job_id` -> jobs ON DELETE CASCADE, `seq` INTEGER, `title` TEXT, `tool` TEXT, `input` TEXT JSON, `state` TEXT CHECK (running, waiting, done, failed, refused, denied, stopped), `output` TEXT?, `error` TEXT?, `hint` TEXT?, `picture` TEXT? (file name), `decision` TEXT? (allowed, rule, approved, denied, expired, refused), `started_at` TEXT, `ended_at` TEXT?, UNIQUE (`job_id`, `seq`) |
| `approvals` | `id` INTEGER PK, `job_id` and `step_id` ON DELETE CASCADE, `kind` TEXT CHECK (approval, person), `category` TEXT, `title` TEXT, `details` TEXT JSON, `reason` TEXT, `warnings` TEXT JSON, `rule_key` TEXT?, `fingerprint` TEXT, `state` TEXT CHECK (pending, approved, denied, expired, cancelled), `answer` TEXT?, `created_at` TEXT, `expires_at` TEXT, `decided_at` TEXT? |
| `rules` | `id` INTEGER PK, `rule_key` TEXT, `scope` TEXT CHECK (playbooks, all), `label` TEXT, `created_at` TEXT, `last_used_at` TEXT?, `uses` INTEGER, UNIQUE (`rule_key`) |
| `playbooks` | `id` INTEGER PK, `name` TEXT UNIQUE COLLATE NOCASE, `description` TEXT, `params` TEXT JSON, `steps` TEXT JSON, `unchecked` INTEGER 0/1 (came from a file or a job of Claude and was not yet saved in the editor), `created_at`, `updated_at` TEXT |
| `schedules` | `id` INTEGER PK, `playbook_id` -> playbooks ON DELETE CASCADE, `params` TEXT JSON, `kind` TEXT CHECK (once, daily, weekdays, interval), `at` TEXT? (local date and time), `time` TEXT? (HH:MM), `minutes` INTEGER? CHECK (>= 5), `active` INTEGER, `next_run_at` TEXT?, `last_run_at` TEXT?, `created_at` TEXT |
| `profiles` | `id` INTEGER PK, `name` TEXT UNIQUE COLLATE NOCASE, `fields` TEXT JSON, `created_at`, `updated_at` TEXT |
| `credentials` | `id` INTEGER PK, `name` TEXT UNIQUE COLLATE NOCASE, `kind` TEXT CHECK (site, mail), `target` TEXT (origin or host names), `username_enc` TEXT, `secret_enc` TEXT, `created_at`, `updated_at` TEXT, `last_used_at` TEXT? |
| `mail_accounts` | `id` INTEGER PK, `name` TEXT UNIQUE COLLATE NOCASE, `from_name`, `from_address` TEXT, `imap_host` TEXT, `imap_port` INTEGER, `imap_secure` INTEGER, `smtp_host` TEXT, `smtp_port` INTEGER, `smtp_secure` INTEGER, `credential_id` -> credentials ON DELETE RESTRICT, `created_at` TEXT |
| `log` | `id` INTEGER PK, `at` TEXT, `type` TEXT, `job_id` INTEGER? (no foreign key, the entry survives the job), `text` TEXT, `data` TEXT JSON |
| `counters` | `name` TEXT, `day` TEXT, `value` INTEGER, PK (`name`, `day`) - LinkedIn pages per day |

## Indexes

`jobs(state)`, `jobs(created_at)`, `steps(job_id, seq)` through the unique constraint, `approvals(state)`, `schedules(active, next_run_at)`, `log(at)`, `log(job_id)`.

## What is protected and how

- `username_enc`, `secret_enc` and the API key in `settings` are DPAPI blobs of the current Windows user in Base64. A copied database cannot be decrypted by another user or on another PC.
- `input`, `output`, `details`, `log.text` pass the redactor before storage.
- Form profiles contain personal data but no secrets; they are plain text. The data folder is limited to the current user, SYSTEM and administrators.

## Other files in the data folder

`runtime.json` (process id, port, access token, new at every start), `pictures\<job>-<step>.png`, `browser\` (profile of the controlled browser), `files\` (first allowed folder), `deskhand.log`.

## Rules for writing

- State changes of a job, its step and its approval happen in one transaction.
- A due schedule is claimed by `UPDATE ... WHERE id = ? AND next_run_at = ?`; only one changed row starts a job.
- At start, jobs in `running` or `waiting` become `interrupted`, their approvals `cancelled`. `queued` jobs also become `interrupted`, because the person does not expect old work to start by itself.

## Migration

`PRAGMA user_version` holds the schema version. `db.js` has an ordered list of migrations; missing ones run in one transaction each at start. Before the first missing migration of an existing file, a copy `deskhand.db.v<old>` is made with `VACUUM INTO`. A database with a newer version than the program is refused with an explanation, never changed.

## Clean-up

Once a day and at start: jobs older than the limit (default 90 days) are deleted with steps and approvals through the foreign keys, then their picture files, then log entries of the same age.

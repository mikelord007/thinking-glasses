// Ordered, append-only schema migrations. Never edit a shipped migration; add a new one.
export const MIGRATIONS: { id: number; name: string; sql: string }[] = [
  {
    id: 1,
    name: 'initial',
    sql: `
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('real','demo')),
  display_name TEXT,
  time_zone TEXT NOT NULL DEFAULT 'UTC',
  simulated_now TEXT,
  input_source_pref TEXT NOT NULL DEFAULT 'glasses',
  retain_audio INTEGER NOT NULL DEFAULT 0,
  onboarding_done INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE auth_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('device','browser')),
  label TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE TABLE pairing_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  is_inbox INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  summary_version INTEGER NOT NULL DEFAULT 0,
  summary_status TEXT NOT NULL DEFAULT 'idle',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX threads_user ON threads(user_id, status, updated_at);
CREATE UNIQUE INDEX threads_one_inbox ON threads(user_id) WHERE is_inbox = 1;

CREATE TABLE thread_summary_versions (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  summary TEXT NOT NULL,
  source_capture_ids TEXT NOT NULL DEFAULT '[]',
  provider TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (thread_id, version)
);

CREATE TABLE recordings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_recording_id TEXT NOT NULL,
  destination_kind TEXT NOT NULL,
  thread_id TEXT,
  journal_mode TEXT,
  status TEXT NOT NULL CHECK (status IN ('recording','finished','cancelled')),
  input_source TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  bytes INTEGER NOT NULL DEFAULT 0,
  scripted_transcript TEXT,
  responds_to_suggestion_id TEXT,
  capture_id TEXT,
  last_chunk_at TEXT,
  recovered INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, client_recording_id)
);

CREATE TABLE recording_chunks (
  recording_id TEXT NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (recording_id, seq)
);

CREATE TABLE journal_days (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  title TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, local_date)
);

CREATE TABLE captures (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recording_id TEXT UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('journal','idea')),
  thread_id TEXT REFERENCES threads(id),
  journal_day_id TEXT REFERENCES journal_days(id),
  journal_mode TEXT,
  recorded_at TEXT NOT NULL,
  local_date TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  input_source TEXT NOT NULL,
  transcript TEXT,
  transcript_status TEXT NOT NULL DEFAULT 'pending',
  transcript_error TEXT,
  transcript_provider TEXT,
  cleaned_text TEXT,
  cleaned_status TEXT NOT NULL DEFAULT 'pending',
  gist TEXT,
  title TEXT,
  reflection_question TEXT,
  audio_path TEXT,
  audio_deleted_at TEXT,
  incorporated_version INTEGER,
  moved_from_thread_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX captures_user_time ON captures(user_id, recorded_at);
CREATE INDEX captures_thread ON captures(thread_id, recorded_at);
CREATE INDEX captures_day ON captures(journal_day_id, recorded_at);

CREATE TABLE decisions (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  origin TEXT NOT NULL,
  source_capture_ids TEXT NOT NULL DEFAULT '[]',
  evidence_quote TEXT,
  created_at TEXT NOT NULL,
  superseded_by_id TEXT,
  superseded_at TEXT
);

CREATE TABLE open_questions (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  source_capture_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE suggestions (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  text TEXT NOT NULL,
  detail TEXT,
  status TEXT NOT NULL DEFAULT 'proposed',
  grounded_in_capture_ids TEXT NOT NULL DEFAULT '[]',
  provider TEXT NOT NULL,
  response_capture_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE research (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  status TEXT NOT NULL,
  takeaway TEXT,
  findings TEXT NOT NULL DEFAULT '[]',
  sources TEXT NOT NULL DEFAULT '[]',
  provider TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  serial_key TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued','running','done','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 8,
  run_after TEXT NOT NULL,
  locked_until TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX jobs_ready ON jobs(status, run_after);

CREATE TABLE sync_state (
  user_id TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  state TEXT NOT NULL,
  target TEXT NOT NULL,
  last_error TEXT,
  synced_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (entity_kind, entity_id)
);

CREATE TABLE notion_connections (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('oauth','internal-token','simulated')),
  access_token_enc TEXT,
  refresh_token_enc TEXT,
  workspace_id TEXT,
  workspace_name TEXT,
  bot_id TEXT,
  parent_page_id TEXT,
  journal_database_id TEXT,
  journal_data_source_id TEXT,
  ideas_database_id TEXT,
  ideas_data_source_id TEXT,
  status TEXT NOT NULL DEFAULT 'connected',
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Stable mapping between app entities and the Notion objects the app created ("owned").
-- Anything on a Notion page whose id is not in this table belongs to the user and is never modified.
CREATE TABLE notion_mappings (
  user_id TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  slot TEXT NOT NULL,
  notion_id TEXT NOT NULL,
  content_hash TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (entity_kind, entity_id, slot)
);
CREATE INDEX notion_mappings_notion ON notion_mappings(notion_id);

CREATE TABLE google_connections (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  access_token_enc TEXT NOT NULL,
  refresh_token_enc TEXT,
  expires_at TEXT,
  scopes TEXT NOT NULL,
  calendar_ids TEXT NOT NULL DEFAULT '["primary"]',
  status TEXT NOT NULL DEFAULT 'connected',
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE oauth_states (
  state_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  return_to TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

-- Demo-only: in-database stand-in for Notion so the demo can show what would be written.
CREATE TABLE sim_notion_objects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  object TEXT NOT NULL,
  parent_id TEXT,
  position INTEGER NOT NULL,
  data TEXT NOT NULL,
  in_trash INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX sim_notion_parent ON sim_notion_objects(parent_id, position);
`,
  },
  {
    id: 2,
    name: 'remove quick-capture inbox',
    // Quick capture was removed. Existing inbox threads become ordinary ideas; the is_inbox column is no longer read.
    sql: `
DROP INDEX IF EXISTS threads_one_inbox;
UPDATE threads SET is_inbox = 0 WHERE is_inbox = 1;
`,
  },
  {
    id: 3,
    name: 'auto-named ideas',
    // New ideas started on the glasses are named from what was said. The leftover inbox thread is archived (not deleted).
    sql: `
ALTER TABLE threads ADD COLUMN title_auto INTEGER NOT NULL DEFAULT 0;
UPDATE threads SET status = 'archived' WHERE title = 'Inbox (unsorted)' AND status = 'active';
`,
  },
]

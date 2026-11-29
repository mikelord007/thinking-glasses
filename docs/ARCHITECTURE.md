# Architecture and decisions

## Shape
```
 G2 glasses  <-BLE->  Even Realities phone app (WebView)  --HTTPS-->  Thinking Glasses server  --> Claude, STT, Notion, Google Calendar
                      └ same web app = glasses controller             (Node 22, Hono, SQLite,      (server-side keys only)
                        (via SDK bridge) + phone companion UI          durable job queue)
 Desktop browser  ─────────────────────── companion UI (paired by one-time code) ───┘
```
One TypeScript codebase:

| Path | Responsibility |
|---|---|
| `src/shared/` | Domain types, time-zone/local-date logic, calendar prompt rules, resume card, glasses text limits, sync wording |
| `src/web/glasses/platform.ts` | Narrow glasses boundary (`show`, `updateBody`, `startMic`, input/audio/lifecycle events, `exit`) |
| `src/web/glasses/evenhub.ts` | Even Hub SDK adapter (the only file importing the SDK) |
| `src/web/glasses/preview.ts` | In-browser emulation for desktop and tests (labelled "Glasses preview", not the simulator) |
| `src/web/glasses/controller.ts` | Glasses UX state machine and gesture mapping |
| `src/web/glasses/recorder.ts` | Streams PCM to the server ~1 s at a time with retry |
| `src/web/companion/` | Preact companion (notebook design) |
| `src/server/services.ts` | Recordings → captures, threads, journal, partner actions, research, job handlers |
| `src/server/jobs/queue.ts` | Durable, idempotent SQLite job queue with serial keys, backoff, lease recovery |
| `src/server/ai/` | Provider interface, Claude adapter (structured outputs), rule-based demo/CI fixture, prompts, **guards** |
| `src/server/stt/` | Transcriber interface, OpenAI-compatible adapter, scripted demo transcriber, WAV wrapping |
| `src/server/notion/` | HTTP client (2026-03-11 API), block builders, idempotent one-way sync, simulated Notion |
| `src/server/calendar/` | Google Calendar (read-only) and fictional demo calendar |
| `src/server/research/` | Claude web-search research adapter, unavailable fallback, citation guard |
| `src/server/demo.ts` | Demo user, simulated clock, scripted story |

## Data model (SQLite, `src/server/db/migrations.ts`)
`users`, `auth_tokens` (hashed bearer tokens), `pairing_codes`, `recordings` + `recording_chunks` (streamed audio),
`captures` (one row per spoken thought: timestamps, local date, time zone, transcript, cleaned text, gist, provenance),
`journal_days`, `threads` (+ `summary`, `summary_version`), `thread_summary_versions` (append-only history),
`decisions` (with `evidence_quote`, `origin`, `superseded_by_id`), `open_questions`, `suggestions`
(`proposed` → `candidate`/`rejected`/`dismissed`; `adopted` only via an explicit, separate action), `research`
(findings + sources), `jobs`, `sync_state`, `notion_connections`, `notion_mappings` (ownership map),
`google_connections`, `oauth_states`, `sim_notion_objects` (demo only).

## Capture pipeline (persist first)
1. `POST /api/recordings` (idempotent by client id) → recording screen is shown → mic opens.
2. PCM chunks `PUT /api/recordings/:id/chunks/:seq` (~1 s each; re-sending a seq is a no-op).
3. `POST /finish` concatenates chunks into one audio file and creates the capture row in one transaction, then enqueues `capture.transcribe`. The glasses show "Saved – transcribing…".
4. Transcription → (journal) `journal.process` (clean + optional reflection) → `notion.capture`; (idea) `thread.update` → `notion.capture` + `notion.thread`.
5. If the phone app dies mid-recording, the server already has the streamed chunks; a sweep finalizes recordings idle for 5 minutes and marks them recovered.
AI or Notion failures never remove or block the transcript. If thread analysis fails, the capture's words are still written to Notion.

## Continuity design
- Each thread keeps an evolving `summary` with **versioned history** (`thread_summary_versions`); older versions are never overwritten.
- Updates use bounded context: current summary + open items + up to 10 new captures + the 6 most recent incorporated captures. Raw history stays in the database and Notion.
- Concurrency: `thread.update` jobs are serialized per thread (`serial_key`) **and** use optimistic versioning (`UPDATE … WHERE summary_version = N`); a losing writer recomputes.
- The resume card is composed deterministically from stored records: latest non-superseded decision, newest open question, newest capture gist.
- Decisions require a verbatim, first-person commitment quote from a new capture; hedged ("maybe", "what if") or instruction-like quotes are discarded. AI suggestions live in their own table and become decisions only through "Make it a decision → Yes, it's my decision".

## Notion ownership boundaries
- The app creates two databases (Journal: one page per local day; Ideas: one page per thread) and a stable `Thinking Glasses ID` property used to find pages again after a lost response.
- App-owned blocks are recorded in `notion_mappings`. The app updates/deletes only those blocks. Each capture group has a gray `ref cap_…` marker so a write whose response was lost is recognized instead of duplicated; each managed section's content sits under one container paragraph with a `ref s-…` marker.
- Managed sections (summary, decisions, questions, suggestions, research) are re-rendered only when their content hash changes; user blocks added inside or outside them are untouched (tested).
- Sync is one-way. Edits in Notion are not read back; the page says so.
- Rate limiting: client-side pacing (~3 req/s), 429 retry with `Retry-After`; 5xx writes are not repeated blindly; 401 marks the connection "Reconnect needed".
- Large transcripts: split into ≤ 1900-char paragraphs, long ones go in a toggle; ≤ 100 children per request.

## Security & privacy
- Bearer tokens (hashed with SHA-256 at rest); no cookies, so permissive CORS is safe for the WebView.
- Every query is scoped by `user_id`; cross-user access returns 404 (tested).
- Notion/Google tokens encrypted with AES-256-GCM (`APP_ENCRYPTION_KEY`); OAuth `state` is random, hashed, single-use, 10-minute expiry, bound to the user.
- Logs are structured, redacted (tokens, codes) and never include transcripts.
- Transcripts, calendar titles, Notion text and fetched pages are wrapped as data in prompts; outputs are schema-validated (structured outputs) and post-validated by deterministic guards.
- AI suggestions are text only; nothing the model returns can trigger integration writes beyond the user's own records.
- Journal content is never sent to research/search: research takes only the question and idea title.
- **Audio retention:** audio is deleted right after a successful transcription unless "Keep audio" is on; it is kept when transcription fails so the user can retry. Audio is not stored on the phone; chunks not yet uploaded live only in WebView memory.

## Deployment constraints
Single Node process with SQLite (WAL) on a persistent volume. Do not run more than one instance against the same database file. Suitable hosts: Fly.io machine + volume (`fly.toml.example`), Railway/Render with a disk, or any VM. HTTPS is required for the Even Hub whitelist and OAuth callbacks.

## Decision log
| # | Decision | Why |
|---|---|---|
| 1 | One web app is both glasses controller and phone companion | Even Hub plugins are WebViews in the Even app; no separate native app needed |
| 2 | Glasses UI = header text + body text + native list | Native list gives swipe/tap selection on temples and ring; few containers, few redraws |
| 3 | Tap = choose/stop, double-tap = back/cancel (with confirmation), no long-press dependency | Verified event set; OS may claim long press |
| 4 | Stream audio to the server every ~1 s | Survives app kills better than one upload at the end; no unverified on-phone persistence |
| 5 | Node built-in `node:sqlite` | Durable, zero native build; single-process is enough |
| 6 | Own durable job queue in SQLite | No Redis needed; idempotency keys and serial keys cover the sync semantics |
| 7 | Claude (`claude-opus-5-5`) with structured outputs + server-side fallback; rule-based fixture for CI/demo | One working provider, deterministic tests |
| 8 | OpenAI-compatible STT adapter | Works with OpenAI or Groq; Anthropic has no STT |
| 9 | Research via Claude's web search tool | Real URLs come from tool results; guard drops any URL not returned by search |
| 10 | Notion 2026-03-11 API, one-way sync, ownership map + ref markers | Retries without duplicates; never touch user blocks |
| 11 | Deterministic resume card | Recap must come from stored material and separate decisions from proposals |
| 12 | Demo mode = separate demo user with simulated clock/Notion/calendar/STT/AI | Fully labelled; never mixed with real data |
| 13 | Bearer tokens + one-time pairing codes for desktop | Simple, no third-party identity provider needed for the hackathon scope |
| 14 | Notion refresh-token flow deferred | On 401 the user reconnects; queued work catches up. Documented limitation |

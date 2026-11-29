# Thinking Glasses

**Capture a thought now. Keep thinking later.** An Even Realities G2 app with a phone/desktop companion, backend, Claude-powered thinking partner, Notion sync and optional Google Calendar prompts.

- **Journal** — speak about your day; it's saved faithfully (lightly tidied, original transcript kept) to a Notion page for that day.
- **Ideas** — threads you add to across days, with a "Where did I leave off?" card (To do / Open / Latest), a versioned summary, actionable items taken from your own words (tentative ones included), open questions, AI suggestions (Build on / Challenge) and sourced research.

Docs: [Platform verification](docs/PLATFORM.md) · [Architecture & decisions](docs/ARCHITECTURE.md) · [Demo script](docs/DEMO_SCRIPT.md) · [Hardware checklist](docs/HARDWARE_TEST_CHECKLIST.md) · [Verification report](docs/VERIFICATION_REPORT.md) · [Submission draft](docs/SUBMISSION_DRAFT.md)

## Quick start (demo, no credentials)
Requires Node ≥ 22.13 (uses the built-in `node:sqlite`).
```bash
npm install
npm run dev            # server on :8787 + Vite on :5173 (proxying /api)
npm run simulate       # official Even Hub simulator pointed at :5173 (in another terminal)
```
Open http://localhost:5173 → **Try the demo**, or choose *Try the demo* on the simulated glasses.
The desktop **Glasses preview** (`#/glasses`) is an in-browser emulation of the same controller — not the official simulator.

## Real mode
```bash
cp .env.example .env    # fill in what you have; every integration is optional except APP_ENCRYPTION_KEY for OAuth tokens
npm run dev
```
| Capability | Needs | Without it |
|---|---|---|
| Transcription | `STT_API_KEY` (+ `STT_BASE_URL`, `STT_MODEL`), any OpenAI-compatible `/audio/transcriptions` | Audio is saved; capture shows "transcription failed – retry"; you can type the text |
| Summaries, actionable items, Build on/Challenge, reflection | `ANTHROPIC_API_KEY` | Rule-based demo AI, labelled as such |
| Research | `ANTHROPIC_API_KEY` (Claude web search; enable web search for your org in the Claude Console if required) | Honest "Research unavailable" — no sources shown |
| Notion | `APP_ENCRYPTION_KEY` + OAuth (`NOTION_CLIENT_ID/SECRET`) or developer token (`NOTION_INTERNAL_TOKEN`, `NOTION_PARENT_PAGE_ID`) | Captures stay "Saved (Notion not connected)"; connect later and everything back-fills |
| Calendar recap when journaling | `APP_ENCRYPTION_KEY` + `GOOGLE_CLIENT_ID/SECRET` (users are offered the connection on first run) | Generic prompts |

### Where credentials come from
- **Claude:** https://platform.claude.com → API keys. Model default `claude-opus-5-5`.
- **Speech-to-text:** OpenAI (https://platform.openai.com/api-keys, model `gpt-4o-transcribe`) or Groq (https://console.groq.com/keys, base `https://api.groq.com/openai/v1`, model `whisper-large-v3-turbo`).
- **Notion OAuth (recommended):** https://www.notion.so/profile/integrations → *New integration* → **Public**. Redirect URI: `{PUBLIC_BASE_URL}/oauth/notion/callback`. Capabilities: read content, update content, insert content. Copy the OAuth client id/secret. In the app: Settings → Connect Notion → choose pages to share → pick the parent page. The app creates *Thinking Glasses - Journal* and *Thinking Glasses - Ideas* databases there.
- **Notion developer token (local testing only):** *New integration* → **Internal**; copy the secret into `NOTION_INTERNAL_TOKEN`; in Notion open a page → ••• → Connections → add the integration; put that page's id in `NOTION_PARENT_PAGE_ID`; in the app: Settings → *Use developer integration token*. The token never leaves the server.
- **Google Calendar:** https://console.cloud.google.com → enable *Google Calendar API* → OAuth consent screen (add scopes `calendar.events.readonly`, `calendar.calendarlist.readonly`; add yourself as a test user) → Credentials → OAuth client (Web). Authorized redirect URI: `{PUBLIC_BASE_URL}/oauth/google/callback`.
- **Encryption key:** `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.

OAuth callback URLs must exactly match `PUBLIC_BASE_URL` (use HTTPS in production).

## Glasses package (Even Hub)
```bash
PUBLIC_BASE_URL=https://your-server.example npm run pack:glasses   # → build/thinking-glasses-0.1.0.ehpk
```
The script bakes the backend origin into the build and into the `network` whitelist of the packed manifest (Even Hub blocks other origins). Then:
- Dev sideload: `npx evenhub qr --url http://<LAN-IP>:5173` and scan from the Even app's Even Hub tab (developer section; sign in at hub.evenrealities.com first).
- Private build: `npx evenhub login`, `npx evenhub create build/…ehpk --name "Thinking Glasses" --tagline "Capture a thought now. Keep thinking later." --icon assets/icon.png`, later `npx evenhub upload build/…ehpk -m "changelog"`.
Change `package_id` in `app.json` to a reverse-domain id you own before uploading (it is permanent once published). Nothing has been uploaded or published.

## Gestures on the glasses
| Gesture (temples or R1 ring) | Effect |
|---|---|
| Swipe up / down | Move through a list |
| Tap | Choose; on the recording screen: **stop & save** |
| Double-tap | Back; while recording: ask to discard (double-tap again discards, tap keeps recording); on Home: system exit dialog |
| Menu (OS contextual menu) | Home, Where did I leave off? |

## Tests and checks
```bash
npm run check          # typecheck + lint + tests + build
npm test               # 74 deterministic tests (AI fixtures, simulated Notion, in-process server)
npm run test:live      # opt-in live smoke tests/evals; set ANTHROPIC_API_KEY, STT_API_KEY+STT_SMOKE_PCM, NOTION_INTERNAL_TOKEN, RESEARCH_SMOKE=1
node scripts/screenshots.mjs http://localhost:8787   # companion screenshots (desktop/phone/dark) via Playwright
node scripts/sim.mjs down click shot:name console    # drive the official simulator (start it with --automation-port 9898)
```

## Deployment
Single process + SQLite on persistent storage (one instance per database).
```bash
docker build -t thinking-glasses .
docker run -p 8787:8787 -v tg-data:/data --env-file .env thinking-glasses
```
Fly.io: see `fly.toml.example` (one machine, one volume, HTTPS). Set `PUBLIC_BASE_URL` to the public HTTPS origin, then rebuild the glasses package for that origin.

## Privacy
Audio is deleted from the server right after successful transcription (unless *Keep audio* is enabled) and kept only when transcription fails. Journal entries are never sent to research or web search. Sync to Notion is one-way; edits made in Notion are not copied back.

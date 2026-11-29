# Hackathon submission draft — Thinking Glasses

> Draft only. Not submitted. Verify the official track, requirements and deadline on DoraHacks before submitting
> (the official page could not be read automatically; secondary sources say 29 Nov 2026, 23:59 GMT+4).
> Edit the "Tested" lines to match what you have actually verified with credentials and hardware.

**Track:** AI Assistants & Work (Notion integration)

**Tagline:** Capture a thought now. Keep thinking later.

## What it is
Thinking Glasses is an Even Realities G2 app for people who think out loud across the day — a thought while making coffee, another on a walk, another in the evening. It has two modes:

- **Journal** – speak about your day with one tap ("Just listen" or "Help me reflect"). The entry is saved as you said it, lightly tidied without adding feelings or lessons, and written to a Notion journal page for that day. Optional Google Calendar prompts ("Workshop was scheduled at 11.") treat calendar entries as scheduled, not as proof of what happened.
- **Ideas** – each idea is a thread. New thoughts join the same thread across sessions and days instead of becoming separate notes. "Where did I leave off?" shows a glanceable card: what you **decided**, what's still **open**, and your **latest** thought.

## What's different
Voice-to-Notion and confirmation flows already exist (e.g. Sensemaker, Aside, Kept). Thinking Glasses focuses on **continuity**: an evolving idea record that keeps
- your captures (timestamped transcripts),
- a versioned current understanding (earlier versions preserved),
- explicit decisions (only when you commit; "maybe" stays a maybe — every decision carries your own quoted words),
- open questions,
- AI suggestions (Build on this / Challenge this) with proposed / candidate / rejected status — a suggestion never becomes a decision unless you explicitly say so,
- research findings with real source links (Claude web search; any URL not returned by the search is dropped).

## How it works
- G2 app built on the Even Hub SDK: native list menus, tap/double-tap/swipe (temples or R1 ring), glasses microphone (phone mic as a labelled fallback), contextual menu.
- Audio streams to the Thinking Glasses server every second; the capture is saved before any AI or Notion work. Transcription → Claude structured outputs with deterministic guards → idempotent Notion sync.
- Notion: one Journal database (page per day) and one Ideas database (page per idea) with app-managed sections; the app never edits blocks you write; retries never duplicate entries; status on the glasses says "Saved to Notion" only after Notion confirms.
- Companion: the same app's phone view (and a desktop view via pairing code), designed like a notebook.

## Built with
TypeScript, Even Hub SDK 0.0.16, Even Hub CLI/simulator, Preact, Hono, Node 22 SQLite, Claude (`claude-opus-5-5`) via the Anthropic SDK, OpenAI-compatible speech-to-text, Notion API 2026-03-11, Google Calendar API (read-only).

## Tested
- 52 automated tests (journal faithfulness, calendar wording, time zones/DST, routing, suggestions ≠ decisions, versioned summaries, concurrency, failed transcription recovery, Notion outage/lost-response/no-duplicates, user blocks untouched, authorization, recording start/stop/cancel/reconnect).
- Exercised in the **official Even Hub simulator** (glasses mic audio from the simulator reached the server; menus, cancel confirmation, contextual menu, demo story).
- Not yet tested on physical G2 glasses. Live Claude / STT / Notion / Google runs: _fill in after running `npm run test:live` and a real capture._

## Demo
Demo mode uses fictional data with simulated time, simulated Notion and calendar, scripted transcripts and a rule-based demo AI, all labelled in the UI. See `docs/DEMO_SCRIPT.md`.

## Links
- Repo: _add_
- Video: _add_
- Even Hub package: `build/thinking-glasses-0.1.0.ehpk` (rebuild with your server URL)

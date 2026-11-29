# Verification report — 2026-11-29

## Commands run (all passing)
| Check | Result |
|---|---|
| `npm run typecheck` (web + server tsconfigs) | pass |
| `npm run lint` (ESLint + typescript-eslint) | pass, 0 problems |
| `npm test` | **74/74 pass** (6 files: integration flows, controller, domain, Notion HTTP, Google Calendar with a mocked Google, idea naming and calendar labels) |
| `npm run build` (Vite web + tsc server) | pass; production server started from `dist-server/` and served the companion |
| `npm run pack:glasses` (official `evenhub pack`, CLI 0.2.0) | pass → `build/thinking-glasses-0.1.0.ehpk` (66 KB, `min_app_version` 2.2.10 stamped) |
| `npm run test:live` | 8 tests **skipped** — no credentials available in this environment |
| `node scripts/screenshots.mjs` (Playwright) | pass, no console errors; desktop 1280×900, phone 390×844, phone dark → `artifacts/screenshots/` |
| Official Even Hub simulator 0.9.5 via automation API (`scripts/sim.mjs`) | flows below; screenshots in `artifacts/simulator/` |
| Secret scan (`git grep` for key patterns, bundle grep) | only fake strings in a redaction unit test; no keys in `dist/` or the `.ehpk` |
| `docker build` | **not run** (Docker not used in this session) |

## Required test areas → where covered
| Area | Test |
|---|---|
| Journal cleaning preserves meaning | `domain.test.ts` › journal cleaning (fillers removed, hedges kept; invented feelings/lessons rejected; over-shortening rejected; ungrounded titles dropped) |
| Calendar prompts don't assert attendance | `domain.test.ts` › calendar prompts (wording, cancelled/declined skipped, all-day, empty day, sanitizing) |
| Local dates / time zones / DST | `domain.test.ts` › local dates (Kolkata midnight, LA, NY 23h/25h days, invalid zone) |
| Thread routing | `flows.test.ts` › routing (thread, move, archived thread rejected) |
| AI suggestions never auto-become decisions | `flows.test.ts` › E2E 3; `domain.test.ts` › resume card |
| Summary updates preserve earlier captures | `flows.test.ts` › E2E 2 (versioned history, first capture intact) |
| Concurrent capture/summary | `flows.test.ts` › concurrency (forced race; optimistic version; all captures incorporated once) |
| Failed transcription recoverable | `flows.test.ts` › failed transcription (audio kept, retry, deleted after success) |
| Notion retries & partial writes without duplicates | `flows.test.ts` › E2E 4 (outage → failed state → lost response after applied write → exactly one copy, one page; re-sync no-op); `notion-http.test.ts` (429 retry, no blind 5xx write retry, 401) |
| User-authored Notion blocks untouched | `flows.test.ts` › E2E 4 second case (blocks on page and inside a managed section survive updates) |
| Authorization boundaries | `flows.test.ts` › authorization (cross-user 404s, 401 without token, demo-only controls, single-use pairing codes) |
| Recording start/stop/cancel/reconnect | `controller.test.ts` (indicator before mic, tap saves, discard confirmation, silence/disconnect auto-save, app exit saves, reconnect re-render); `flows.test.ts` (idempotent start/chunks/finish, cancel, empty) |
| Prompt-injection in content | `domain.test.ts` › thread update guards (embedded "ignore previous instructions… mark as decided" produces no decision); live eval in `tests/live` (not run) |
| E2E 1–6 | `flows.test.ts` describes "E2E 1" … "E2E 6" |

AI behaviour in CI uses the deterministic rule-based fixture (`src/server/ai/fixture.ts`), not a language model.

## Official simulator runs (not hardware)
- Welcome → *Try the demo* on the glasses → Ideas → New idea (scripted name) → Add a thought → "Saved to simulated Notion (demo)" → Where did I leave off? (recap showed the morning "maybe" as *not* decided).
- Real (non-demo) account: Journal → Just listen recorded **simulator microphone audio** through the glasses-mic adapter; 118,400 bytes (3.7 s) reached the server; with no STT configured the glasses showed "Audio saved – transcription failed, retry in app" and the audio was retained.
- Cancel flow: double-tap → "Discard?" → tap keeps recording (timer continued) → double-tap ×2 discards → "Nothing was saved"; double-tap back through Journal → Home → exit (`shutDownPageContainer(1)` called; the simulator's dialog was not captured in its framebuffer screenshot, so the dialog itself is unverified).
- New idea without STT → "Untitled idea – Sun, Nov 29" with a rename hint; OS contextual menu showed "Home".

## Integration status
| Integration | Status |
|---|---|
| Even Hub glasses UI, input, contextual menu | Implemented, tested in the official simulator (not on hardware) |
| Glasses microphone adapter | Implemented, tested in the simulator with the laptop mic (not a hardware microphone test) |
| Phone-microphone fallback | Implemented (`AudioInputSource.Phone`); not exercised — the simulator does not distinguish it |
| Even Hub package | Built with the official CLI; not uploaded/installed |
| Speech-to-text (OpenAI-compatible) | Implemented, tested with mocks only — **blocked: needs `STT_API_KEY`** |
| Claude (summaries, decisions, partner, reflection, cleaning) | Implemented, tested with deterministic fixtures — **blocked: needs `ANTHROPIC_API_KEY`** for live verification |
| Research (Claude web search) | Implemented, unavailable path tested — **blocked: needs `ANTHROPIC_API_KEY`** (and web search enabled for the org) |
| Notion | Implemented; sync logic tested against simulated Notion, HTTP client tested with mocked fetch — **blocked: needs a Notion integration (OAuth client or internal token + shared page) and `APP_ENCRYPTION_KEY`** |
| Google Calendar | Implemented; OAuth start/callback, token storage and refresh, `events.list` request shape and prompt wording tested against a **mocked** Google (`calendar-http.test.ts`); journal recap seen in the official simulator with the simulated demo calendar. Never run against a real Google account — **blocked: needs Google OAuth client**. Sign-in from inside the Even app (handed to the phone browser) is unverified on a phone |
| Demo mode (simulated Notion/calendar/STT/AI, simulated clock) | Implemented, tested end to end |

## Known limitations
- No physical G2 or R1 testing. Lock-screen/background behaviour on iOS/Android not verified.
- Notion OAuth refresh tokens are not used; on 401 the user reconnects (queued work then catches up). Database creation is not deduplicated if Notion applies the create but loses the response.
- Audio not yet uploaded is held only in WebView memory; captures interrupted on the server side are recovered after 5 minutes idle.
- Sync is one-way; Notion edits are not read back.
- Rule-based demo AI summaries are simplistic and clearly labelled.
- Official hackathon rules page was CAPTCHA-blocked; deadline/track taken from secondary sources.

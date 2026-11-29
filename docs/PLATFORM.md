# Platform verification notes

Verified on 2026-11-29 against primary sources: the Even Hub developer docs, the published npm packages
(`@evenrealities/even_hub_sdk@0.0.16` type definitions, `@evenrealities/evenhub-cli@0.2.0`,
`@evenrealities/evenhub-simulator@0.9.5`), the official templates repo, and Notion/Google API references.
Where sources disagree, the stricter value is used.

## Even Realities G2 / Even Hub

| Topic | Verified fact | Source | How the app uses it |
|---|---|---|---|
| App model | Plugins are web apps hosted in the Even Realities phone app's WebView (WKWebView on iOS, Chromium WebView on Android). The SDK injects a bridge; ordinary HTML is **not** rendered on the glasses. | [overview](https://hub.evenrealities.com/docs/get-started/overview), [architecture](https://hub.evenrealities.com/docs/get-started/architecture) | One web app: its DOM is the phone companion; the glasses UI is drawn only via SDK containers. |
| Display | 576×288 per eye, monochrome green, 4-bit greyscale. Containers are absolutely positioned; ≤ 4 image + ≤ 8 other containers per page; exactly one container has `isEventCapture: 1`. No background fill, fonts, sizes, alignment or emoji. | [display](https://hub.evenrealities.com/docs/build/display), SDK `.d.ts` | Header text container + body text container + native list container; ASCII-only text (`glassesSafe`). |
| Text limits | Text content ~1000 chars (docs) vs 999 bytes (simulator changelog). List: ≤ 20 items, ≤ 63/64 bytes each. Menu names ≤ 31/32 bytes, ≤ 10 items. | display, [contextual-menu](https://hub.evenrealities.com/docs/build/contextual-menu) | 990-byte, 63-byte and 31-byte budgets (`src/shared/glassesText.ts`). |
| Updates | `createStartUpPageContainer` once, then `rebuildPageContainer` (full redraw, can flicker) and `textContainerUpgrade` (flicker-free text update). | display, SDK | Screen changes rebuild; recording timer and save status use `textContainerUpgrade` only. |
| Input | `OsEventTypeList`: CLICK 0, SCROLL_TOP 1, SCROLL_BOTTOM 2, DOUBLE_CLICK 3, FOREGROUND_ENTER 4, FOREGROUND_EXIT 5, ABNORMAL_EXIT 6, SYSTEM_EXIT 7, IMU 8, LONG_PRESS 9, LONG_PRESS_RELEASE 10. CLICK (0) arrives with `eventType` undefined. Temples and R1 ring produce the same gestures (`eventSource` distinguishes them). Long press may be claimed by the OS menu. | SDK `.d.ts`, [device-apis](https://hub.evenrealities.com/docs/build/device-apis) | Tap / double-tap / swipe only; long press not required; ring optional. |
| Contextual menu | `menuObject` on create/rebuild, up to 10 items, click arrives as `menuItemClickEvent.itemID`. Requires SDK ≥ 0.0.14 / Even app ≥ 2.2.9. | contextual-menu, SDK | Optional "Home" and "Where did I leave off?" items. Verified in the simulator. |
| Microphone | `audioControl(true, AudioInputSource.Glasses \| Phone)`, stop with `audioControl(false)`. PCM s16le, 16 kHz, mono, ~100 ms (3200 B) per `audioEvent`. Glasses source requires the startup page to exist. Permissions `g2-microphone` / `phone-microphone`. Not always-on; capture stops if the WebView is suspended. | device-apis, [simulator](https://hub.evenrealities.com/docs/test/simulator), [background-lifecycle](https://hub.evenrealities.com/docs/build/background-lifecycle) | Mic opens only after the recording screen is shown; streamed to the server ~1 s at a time. |
| Lifecycle | Foreground-only plugins; no background network; Android may kill the WebView (cold start); `localStorage` persists. Root page double-tap must call `shutDownPageContainer(1)` (system exit dialog). | background-lifecycle, [app-submission](https://hub.evenrealities.com/docs/ship/app-submission), FAQ | Double-tap on Home calls `shutDownPageContainer(1)`. Server-side recovery of interrupted recordings. |
| Network | Destination origin must be in the `network` permission whitelist (full origin, no wildcards) **and** the server must send CORS headers. HTTPS except LAN dev. | [networking](https://hub.evenrealities.com/docs/build/networking) | `scripts/pack-glasses.mjs` writes the backend origin into the packed manifest; server sends `Access-Control-Allow-Origin: *` (bearer tokens, no cookies). |
| Secrets | Anyone can unpack an `.ehpk`; never bundle API keys. | [packaging](https://hub.evenrealities.com/docs/ship/packaging) | All keys stay on the server. |
| Manifest | `app.json`: `package_id` (reverse-domain, lowercase, no hyphens), `edition` "202601", `name` ≤ 20 chars without "Even", `version` x.y.z, `min_sdk_version`, `entrypoint`, `permissions[]` (`name`, `desc` 1–300, `whitelist`), `supported_languages`. CLI stamps `min_app_version` from the SDK (2.2.10 for SDK 0.0.16). | packaging, CLI output | `app.json` in repo root. |
| Packaging | `evenhub pack app.json dist -o out.ehpk`; install via `evenhub qr` (dev), `evenhub upload` (private build), beta, public review. | [cli/builds](https://hub.evenrealities.com/docs/cli/builds), [local-testing](https://hub.evenrealities.com/docs/test/local-testing) | `npm run pack:glasses` builds `build/thinking-glasses-0.1.0.ehpk` (66 KB). |
| Simulator | `evenhub-simulator <url> --automation-port 9898` with `/api/input` (`up`, `down`, `click`, `double_click`, `long_press`, `long_press_release`, `context_menu`), `/api/screenshot/glasses`, `/api/console`. Not pixel-accurate, no status events, no LZ4 path, not a hardware substitute. | simulator docs + package README | `scripts/sim.mjs` drives it; screenshots in `artifacts/simulator/`. |
| Companion | No separate companion/settings surface is documented; the plugin's phone WebView is the companion. | (absence in docs read) | The same page renders the companion UI on the phone; the backend also serves it to desktop browsers (paired with a one-time code). |

### Observed in the official simulator (0.9.5), not on hardware
- The page, list selection, double-tap back, cancel confirmation, contextual menu and `textContainerUpgrade` timer all behaved as expected.
- `audioEvent` frames (3200-byte PCM) arrived from the laptop microphone with `source` glasses; 3.7 s of audio reached the server as 118,400 bytes.
- A tap during recording arrived as `sysEvent` with `eventSource: 1` and no `eventType` (i.e. CLICK).
- A list tap on item 0 arrived with `currentSelectItemIndex` omitted (protobuf zero), handled as index 0.
- After a WebView reload, `createStartUpPageContainer` can fail because a page exists; the adapter falls back to `rebuildPageContainer`.
- After `shutDownPageContainer(1)` the glasses framebuffer screenshot was blank; the simulator's exit dialog itself was not captured, so the dialog was **not** visually verified.

## Notion API (version `2026-03-11`)
Sources: [versioning](https://developers.notion.com/reference/versioning), upgrade guides [2025-09-03](https://developers.notion.com/guides/get-started/upgrade-guide-2025-09-03) and [2026-03-11](https://developers.notion.com/guides/get-started/upgrade-guide-2026-03-11), [create database](https://developers.notion.com/reference/create-database), [append children](https://developers.notion.com/reference/patch-block-children), [limits](https://developers.notion.com/reference/request-limits), [errors](https://developers.notion.com/reference/errors), [authorization](https://developers.notion.com/guides/get-started/authorization).
- Databases contain data sources: create with `initial_data_source.properties`; pages are created under `{type:"data_source_id"}`; query via `/v1/data_sources/{id}/query`.
- Appending uses `position` (`start` / `end` / `after_block`); the old `after` field is not sent.
- ≤ 100 children and two nesting levels per append; 2000 characters per rich-text item; ~3 requests/second; 429 carries `Retry-After`.
- A 5xx on a write may still have been applied: the client never blindly retries writes; the sync layer re-reads and reconciles (ref markers).
- OAuth: `https://api.notion.com/v1/oauth/authorize?owner=user…`, token exchange at `/v1/oauth/token` with HTTP Basic auth. Refresh tokens exist; this app does **not** implement refresh yet — on 401 the connection is marked "Reconnect needed" and queued captures wait.

## Google Calendar
Sources: [events.list](https://developers.google.com/calendar/api/v3/reference/events/list), [events resource](https://developers.google.com/workspace/calendar/api/v3/reference/events), [scopes](https://developers.google.com/identity/protocols/oauth2/scopes), [web-server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server).
- Scopes requested: `calendar.events.readonly` and `calendar.calendarlist.readonly` (narrowest that support choosing calendars).
- `singleEvents=true&orderBy=startTime`, day bounds computed in the user's time zone; only `id,status,summary,start,end,attendees(self,responseStatus)` are requested.
- `status: cancelled` and events the user declined are skipped; all-day events use `start.date`.

## Hackathon
The DoraHacks pages (https://dorahacks.io/hackathon/even-realities and /build) returned an AWS WAF CAPTCHA to automated fetches, so the official rules could **not** be read directly. Secondary sources (participant repos, news listing) indicate: track 04 "AI Assistants & Work" lists Claude, ChatGPT, OpenRouter, Notion and Google Workspace; submission deadline **29 Nov 2026, 23:59 GST (GMT+4)** = 19:59 UTC = 01:29 IST on 30 Nov. **Confirm on the official page before submitting.**

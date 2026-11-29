# Manual hardware test checklist (G2 glasses, optional R1 ring)

None of these have been run on physical glasses yet. Record date, Even app version, glasses firmware, phone OS for each run.

## Setup
- [ ] Server reachable over HTTPS from the phone (open `PUBLIC_BASE_URL/api/health` in the phone browser).
- [ ] `npm run pack:glasses -- https://your-server` (or `PUBLIC_BASE_URL=… npm run pack:glasses`) and install as a private build (`evenhub upload`), or dev-sideload with `evenhub qr --url http://<LAN-IP>:5173`.
- [ ] First launch shows the welcome page on the glasses within 2 s (no black screen).

## Gestures (temples, then repeat with R1 ring)
- [ ] Swipe up/down moves the list highlight; tap opens the item.
- [ ] Double-tap goes back from every screen; on Home it shows the **system exit dialog**.
- [ ] Contextual menu shows "Home" (and "Where did I leave off?" on a thread); choosing them works.
- [ ] Long press does nothing harmful.

## Recording
- [ ] Journal → Just listen: recording screen (REC + destination) is visible **before** speaking; timer advances once per second without full-screen flicker.
- [ ] Tap stops and shows "Saved – transcribing…", then "Saved locally – syncing to Notion", then "Saved to Notion" only after Notion shows the entry.
- [ ] Double-tap during recording asks "Discard?"; tap resumes; second double-tap discards (nothing in app or Notion).
- [ ] Take the glasses off / disconnect Bluetooth mid-recording: within ~6 s the recording stops and is saved; mic indicator off.
- [ ] Lock the phone for 5 minutes during a recording: note behaviour (iOS vs Android). Captured audio up to the suspension is saved (server recovery within ~6 min if the app was killed).
- [ ] Close the app from the system menu while recording: capture saved, microphone off.
- [ ] Phone-mic fallback (Settings → Phone microphone): recording works and is labelled "Phone mic (fallback)".
- [ ] Transcription quality acceptable outdoors / walking.

## Ideas & continuity
- [ ] Ideas → New idea → say a name → thread created with that name.
- [ ] Add thoughts across two sessions; "Where did I leave off?" shows Decided / Open / Latest correctly and readably.
- [ ] Challenge this / Build on this return within a few seconds; Save as candidate / Dismiss / Respond work.
- [ ] Research a question (with `ANTHROPIC_API_KEY`): short takeaway on glasses, sources in the companion.

## Journal & calendar
- [ ] Today's prompts with Google Calendar connected: prompts say "scheduled"/"on your calendar", skip cancelled/declined events.
- [ ] Help me reflect: at most one follow-up question appears after saving.
- [ ] Capture just before and after local midnight lands on the correct days.

## Sync resilience
- [ ] Revoke the Notion integration: captures show "sync failed, retry available"; Settings shows "Reconnect needed"; after reconnecting, everything syncs once.
- [ ] Airplane mode on phone mid-upload: error screen offers Retry; after reconnecting, the capture saves once.
- [ ] Display text never truncates mid-word in a misleading way; no unsupported glyphs dropped.

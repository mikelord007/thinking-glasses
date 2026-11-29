import { useState } from 'preact/hooks'
import type { IntegrationStatus, MeDTO } from '../../../shared/types'
import { api, Button, ErrorNote, queryParam, Section, useData } from '../ui'

function Status({ s }: { s: IntegrationStatus }) {
  const tone = s.connected ? (s.mode === 'simulated' ? 'pending' : 'ok') : 'muted'
  return <span class={`badge badge-${tone}`}><span class="dot" aria-hidden="true" />{s.label}</span>
}

export function SettingsPage({ me, onChange }: { me: MeDTO; onChange: () => void }) {
  const [err, setErr] = useState<string | null>(queryParam('error'))
  const demo = me.mode === 'demo'
  const inEven = !!(window as unknown as { __tgGlassesActive?: boolean }).__tgGlassesActive
  const n = me.integrations.notion
  const wrap = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn(); onChange() } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } }
  return (
    <div class="settings">
      <h1 class="page-title">Settings</h1>
      {err && <ErrorNote error={`Something didn't work: ${err}`} />}

      <Section title="Notion" id="notion" aside={<Status s={n} />}>
        {demo ? <p>Demo mode writes to a simulated Notion workspace (see “Simulated Notion page” on any idea or journal day).</p> : (
          <NotionSetup me={me} wrap={wrap} />
        )}
        <p class="muted small">Captures are saved on the server first, then written to Notion automatically. The glasses only say “Saved to Notion” once Notion confirms. Sync is one-way, and the app never edits blocks you wrote. <a href="#/sync">Sync activity</a></p>
      </Section>

      <Section title="Calendar (optional)" id="calendar" aside={<Status s={me.integrations.calendar} />}>
        <p>When you journal, the glasses show today’s events in a few words. Calendar entries are treated as plans, not proof that something happened. Titles, times and descriptions are read, never saved, and sent to the AI service to shorten the titles and to write one question for “Help me reflect”.</p>
        {demo ? <p class="muted">Demo uses fictional events.</p> : <CalendarSetup me={me} wrap={wrap} />}
      </Section>

      <Section title="Capture" id="capture">
        <fieldset class="radio">
          <legend>Microphone</legend>
          <label><input type="radio" name="mic" checked={me.inputSourcePreference === 'glasses'} onChange={wrap(() => api().updateMe({ inputSourcePreference: 'glasses' }))} /> Glasses microphone (recommended)</label>
          <label><input type="radio" name="mic" checked={me.inputSourcePreference === 'phone'} onChange={wrap(() => api().updateMe({ inputSourcePreference: 'phone' }))} /> Phone microphone (fallback)</label>
        </fieldset>
        <label class="check"><input type="checkbox" checked={me.retainAudio} onChange={wrap(() => api().updateMe({ retainAudio: !me.retainAudio }))} /> Keep audio after transcription</label>
        <p class="muted small">By default audio is deleted from the server as soon as it has been transcribed. It is kept if transcription fails so you can retry.</p>
        <TimeZonePicker me={me} wrap={wrap} />
      </Section>

      <Section title="Services" id="services">
        <dl class="services">
          <div><dt>Transcription</dt><dd><Status s={me.integrations.transcription} /></dd></div>
          <div><dt>Thinking partner &amp; summaries</dt><dd><Status s={me.integrations.ai} /></dd></div>
          <div><dt>Research</dt><dd><Status s={me.integrations.research} />{me.integrations.research.detail && <p class="muted small">{me.integrations.research.detail}</p>}</dd></div>
        </dl>
        <p class="muted small">Journal entries are never sent to research or web search.</p>
      </Section>

      <PairBrowser />

      <Section title="This device" id="session">
        <div class="row">
          <Button onClick={() => api().logout()}>Sign out on this device</Button>
          {!inEven && <a class="small" href="#/glasses">Glasses preview</a>}
        </div>
      </Section>
    </div>
  )
}

export function NotionSetup({ me, wrap }: { me: MeDTO; wrap: (fn: () => Promise<unknown>) => () => Promise<void> }) {
  const n = me.integrations.notion
  const [q, setQ] = useState('')
  const needsPage = n.mode === 'live' && !n.connected && n.label === 'Choose a page'
  const pages = useData(() => needsPage ? api().notionPages(q) : Promise.resolve([]), [needsPage, q])
  if (n.connected) {
    return (
      <div>
        <p>Captures are saved to two databases in {n.workspaceName ?? 'your workspace'}:</p>
        <ul>
          <li>{n.journalDatabaseUrl ? <a href={n.journalDatabaseUrl} target="_blank" rel="noopener noreferrer">Thinking Glasses - Journal</a> : 'Thinking Glasses - Journal'} — one page per day</li>
          <li>{n.ideasDatabaseUrl ? <a href={n.ideasDatabaseUrl} target="_blank" rel="noopener noreferrer">Thinking Glasses - Ideas</a> : 'Thinking Glasses - Ideas'} — one page per idea thread</li>
        </ul>
        <Button kind="quiet" onClick={wrap(() => api().notionDisconnect())}>Disconnect Notion</Button>
      </div>
    )
  }
  if (needsPage) {
    return (
      <div>
        <p>Choose the Notion page where Thinking Glasses should create its Journal and Ideas databases. Only pages you shared with the integration are listed.</p>
        <label for="np-q" class="sr-only">Search pages</label>
        <input id="np-q" class="input" placeholder="Search pages" value={q} onInput={e => setQ((e.target as HTMLInputElement).value)} />
        {pages.error && <ErrorNote error={pages.error} />}
        <ul class="pick">{(pages.data ?? []).map(p => <li key={p.id}><Button onClick={wrap(() => api().notionParent(p.id))}>{p.title}</Button></li>)}</ul>
        {pages.data && pages.data.length === 0 && <p class="muted">No pages visible. In Notion, share a page with the integration, then search again.</p>}
      </div>
    )
  }
  return (
    <div>
      <p>Connect Notion so each journal day and each idea gets its own page, updated automatically.</p>
      {n.label === 'Reconnect needed' && <p class="warn">Notion access expired or was revoked. Reconnect to resume syncing; queued captures will catch up.</p>}
      <OAuthConnect label="Connect Notion" disabled={!n.configured} start={() => api().notionOauthStart()} wrap={wrap}
        help="Notion sign-in happens in your phone's browser. Open the link there, choose the pages to share, then come back here to pick where your notes go." />
      {!n.configured && <p style="margin-top:.5rem"><button class="link" onClick={wrap(() => api().notionDevToken())}>Use a developer token instead</button></p>}
      {!n.configured && <p class="muted small">This server has no Notion OAuth client configured. See README → Notion setup.</p>}
    </div>
  )
}

/**
 * Starts a provider sign-in. In a normal browser it navigates there and back. Inside the Even app the page is
 * an installed package, so the provider cannot return to it (and Google refuses in-app browsers): the sign-in
 * link is handed to the phone's browser instead and this screen picks up the result when the user returns.
 */
function OAuthConnect({ label, help, disabled, start, wrap }: {
  label: string; help: string; disabled: boolean; start: () => Promise<{ url: string }>; wrap: (fn: () => Promise<unknown>) => () => Promise<void>
}) {
  const [link, setLink] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const inEven = !!(window as unknown as { __tgGlassesActive?: boolean }).__tgGlassesActive
  if (!link) {
    return <Button kind="primary" disabled={disabled} onClick={wrap(async () => { const r = await start(); if (inEven) setLink(r.url); else location.href = r.url })}>{label}</Button>
  }
  return (
    <div>
      <p>{help}</p>
      <div class="row">
        <a class="btn btn-primary" style="display:inline-flex;align-items:center" href={link} target="_blank" rel="noopener noreferrer">Open in browser</a>
        <Button onClick={async () => { await navigator.clipboard.writeText(link); setCopied(true) }}>{copied ? 'Link copied' : 'Copy link'}</Button>
        <button class="link" onClick={wrap(async () => undefined)}>I've done it</button>
      </div>
      <p class="muted small">The link works once, for 10 minutes.</p>
    </div>
  )
}

export function CalendarSetup({ me, wrap }: { me: MeDTO; wrap: (fn: () => Promise<unknown>) => () => Promise<void> }) {
  const c = me.integrations.calendar
  const cals = useData(() => c.connected ? api().googleCalendars() : Promise.resolve(null), [c.connected])
  if (!c.connected) {
    return (
      <div>
        {c.label === 'Reconnect needed' && <p class="warn">Calendar access expired or was revoked. Connect again to bring prompts back.</p>}
        <OAuthConnect label="Connect Google Calendar" disabled={!c.configured} start={() => api().googleOauthStart()} wrap={wrap}
          help="Google sign-in has to happen in your phone's browser, not inside the Even app. Open the link there, approve read-only access, then come back." />
        {!c.configured && <p class="muted small">Google Calendar isn't set up on this server yet (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET). Journaling works without it.</p>}
      </div>
    )
  }
  return (
    <div>
      {cals.data && (
        <fieldset class="radio">
          <legend>Calendars used for prompts</legend>
          {cals.data.calendars.map(cal => (
            <label key={cal.id}><input type="checkbox" checked={cals.data!.selected.includes(cal.id) || (cal.primary && cals.data!.selected.includes('primary'))}
              onChange={wrap(async () => {
                const sel = new Set(cals.data!.selected)
                const key = cal.primary && sel.has('primary') ? 'primary' : cal.id
                if (sel.has(key)) sel.delete(key); else sel.add(cal.id)
                await api().setGoogleCalendars([...sel]); await cals.reload()
              })} /> {cal.summary}</label>
          ))}
        </fieldset>
      )}
      {cals.error && <ErrorNote error={cals.error} />}
      <Button kind="quiet" onClick={wrap(() => api().googleDisconnect())}>Disconnect calendar</Button>
    </div>
  )
}

function TimeZonePicker({ me, wrap }: { me: MeDTO; wrap: (fn: () => Promise<unknown>) => () => Promise<void> }) {
  const zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [me.timeZone]
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone
  return (
    <div class="row">
      <label for="tz">Home time zone</label>
      <select id="tz" class="input" value={me.timeZone} onChange={e => { const v = (e.target as HTMLSelectElement).value; void wrap(() => api().updateMe({ timeZone: v }))() }}>
        {zones.map(z => <option key={z} value={z}>{z}</option>)}
      </select>
      {device !== me.timeZone && <Button kind="quiet" onClick={wrap(() => api().updateMe({ timeZone: device }))}>Use {device}</Button>}
      <span class="muted small">Each capture stores the time zone it was recorded in; this sets the default.</span>
    </div>
  )
}

function PairBrowser() {
  const [code, setCode] = useState<string | null>(null)
  return (
    <Section title="Open on another device" id="pair">
      <p>To read your thoughts on a computer, open this server's address there and enter a one-time code.</p>
      {code ? <p class="pair-code" aria-live="polite">{code.slice(0, 3)} {code.slice(3)}</p> : <Button onClick={async () => setCode((await api().pairCode()).code)}>Show a pairing code</Button>}
      {code && <p class="muted small">Valid for 10 minutes, once.</p>}
    </Section>
  )
}

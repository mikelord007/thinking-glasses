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
  const n = me.integrations.notion
  const wrap = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn(); onChange() } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } }
  return (
    <div class="settings">
      <h1 class="page-title">Setup &amp; settings</h1>
      {err && <ErrorNote error={`Something didn't work: ${err}`} />}

      <Section title="How saving works" id="saving">
        <ol class="steps">
          <li>When you stop a recording, the audio is saved on the Thinking Glasses server first.</li>
          <li>It is transcribed, then (for ideas) the idea's summary, decisions and open questions are updated.</li>
          <li>It is written to Notion <strong>automatically</strong> — no confirmation for each entry. The glasses show <em>Saved locally</em>, <em>syncing</em>, and only say <em>Saved to Notion</em> after Notion confirms the write.</li>
          <li>If Notion is down, the capture waits and retries without creating duplicates. Nothing is lost.</li>
        </ol>
        <p class="muted small">Sync is one-way: edits you make in Notion are not copied back into the app, and the app never edits blocks you wrote in Notion.</p>
      </Section>

      <Section title="Notion" id="notion" aside={<Status s={n} />}>
        {demo ? <p>Demo mode writes to a simulated Notion workspace (see “Simulated Notion page” on any idea or journal day).</p> : (
          <NotionSetup me={me} wrap={wrap} />
        )}
      </Section>

      <Section title="Calendar (optional)" id="calendar" aside={<Status s={me.integrations.calendar} />}>
        <p>Used only for short journal memory prompts like “Workshop was scheduled at 11.” Calendar entries are treated as scheduled events, not proof that something happened. Only event titles and times are read; descriptions are never requested.</p>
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

      {!demo && <PairBrowser />}

      <Section title="Session" id="session">
        <div class="row">
          {!me.onboardingDone && <Button kind="primary" onClick={wrap(() => api().updateMe({ onboardingDone: true }))}>Finish setup</Button>}
          <Button kind="quiet" onClick={() => api().logout()}>Sign out on this device</Button>
        </div>
      </Section>
    </div>
  )
}

function NotionSetup({ me, wrap }: { me: MeDTO; wrap: (fn: () => Promise<unknown>) => () => Promise<void> }) {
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
      <div class="row">
        <Button kind="primary" disabled={!n.configured} onClick={wrap(async () => { const r = await api().notionOauthStart(); location.href = r.url })}>Connect Notion</Button>
        <Button kind="quiet" onClick={wrap(() => api().notionDevToken())}>Use developer integration token</Button>
      </div>
      {!n.configured && <p class="muted small">This server has no Notion OAuth client configured. See README → Notion setup.</p>}
    </div>
  )
}

function CalendarSetup({ me, wrap }: { me: MeDTO; wrap: (fn: () => Promise<unknown>) => () => Promise<void> }) {
  const c = me.integrations.calendar
  const cals = useData(() => c.connected ? api().googleCalendars() : Promise.resolve(null), [c.connected])
  if (!c.connected) {
    return (
      <div>
        <Button disabled={!c.configured} onClick={wrap(async () => { const r = await api().googleOauthStart(); location.href = r.url })}>Connect Google Calendar (read-only)</Button>
        {!c.configured && <p class="muted small">Google OAuth is not configured on this server. Journaling works without it.</p>}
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

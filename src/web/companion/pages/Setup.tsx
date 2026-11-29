import { useState } from 'preact/hooks'
import type { IntegrationStatus, MeDTO } from '../../../shared/types'
import { api, Button, ErrorNote, queryParam, Section } from '../ui'
import { CalendarSetup, NotionSetup } from './Settings'

function Status({ s }: { s: IntegrationStatus }) {
  return <span class={`badge badge-${s.connected ? 'ok' : 'muted'}`}><span class="dot" aria-hidden="true" />{s.connected ? 'Connected' : 'Not connected'}</span>
}

/** First run: offer Notion and Google Calendar once. Both are optional and live in Settings afterwards. */
export function SetupPage({ me, onChange }: { me: MeDTO; onChange: () => void }) {
  const [err, setErr] = useState<string | null>(null)
  const wrap = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn(); onChange() } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } }
  const { notion, calendar } = me.integrations
  const any = notion.connected || calendar.connected
  return (
    <div class="settings">
      <h1 class="page-title">Set up Thinking Glasses</h1>
      <p class="lede">Two optional connections. You can change either one later in Settings.</p>
      {err && <ErrorNote error={err} />}
      <Section title="Google Calendar" id="setup-calendar" aside={<Status s={calendar} />}>
        <p>When you journal, the glasses show what was on your calendar today, so you have something to start from. Access is read-only. Event titles, times and descriptions are read, never saved, and sent to the AI service to shorten the titles and to write one question for “Help me reflect”.</p>
        <CalendarSetup me={me} wrap={wrap} />
      </Section>
      <Section title="Notion" id="setup-notion" aside={<Status s={notion} />}>
        <NotionSetup me={me} wrap={wrap} />
      </Section>
      <div class="row" style="margin-top:2.5rem">
        <Button kind={any ? 'primary' : 'default'} onClick={wrap(() => api().updateMe({ onboardingDone: true }))}>{any ? 'Continue' : 'Skip for now'}</Button>
      </div>
    </div>
  )
}

const ERRORS: Record<string, string> = {
  state: 'That link has expired or was already used. Start again from Thinking Glasses.',
  denied: 'Access was not granted, so nothing was connected.',
  exchange: 'The sign-in did not complete. Try again from Thinking Glasses.',
  scope: 'Calendar access was not ticked on the Google screen, so nothing was connected. Try again and allow it.',
}

/** Where the provider sends the browser back. It may be a different browser from the one running the app. */
export function ConnectedPage({ service, signedIn }: { service: string; signedIn: boolean }) {
  const error = queryParam('error')
  const name = service === 'calendar' ? 'Google Calendar' : service === 'notion' ? 'Notion' : service
  const next = service === 'notion' ? 'settings' : 'today'
  return (
    <main class="welcome" id="main">
      <p class="brand big"><span class="brand-mark" aria-hidden="true" /> Thinking Glasses</p>
      {error ? (
        <>
          <h1 class="hero">{name} was not connected</h1>
          <p class="lede">{ERRORS[error] ?? 'Something went wrong. Try again from Thinking Glasses.'}</p>
        </>
      ) : (
        <>
          <h1 class="hero">{name} is connected</h1>
          <p class="lede">{service === 'notion'
            ? 'One step left: in Thinking Glasses, choose the Notion page where your journal and ideas should live.'
            : 'Your journal on the glasses will now start from what was on your calendar that day.'}</p>
        </>
      )}
      {signedIn
        ? <p><a class="btn btn-primary" style="display:inline-flex;align-items:center" href={`#/${next}`}>Continue</a></p>
        : <p class="muted">You can close this tab and go back to the Even app.</p>}
    </main>
  )
}

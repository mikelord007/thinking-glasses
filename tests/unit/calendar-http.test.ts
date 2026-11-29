import { describe, expect, it } from 'vitest'
import { GOOGLE_SCOPES } from '../../src/server/calendar/calendar'
import type { CalendarPromptsDTO } from '../../src/shared/types'
import { makeEnv } from '../helpers'

// Google Calendar end to end against a mocked Google (no network, no real account):
// OAuth start -> callback -> token storage -> refresh -> events.list -> journal prompts.

interface Call { url: string; init?: RequestInit }
function google(handler: (url: string, init?: RequestInit) => { status: number; body?: unknown }) {
  const calls: Call[] = []
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    const r = handler(String(url), init)
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status })
  }) as unknown as typeof fetch
  return { f, calls }
}

async function connected(handler: Parameters<typeof google>[0]) {
  const env = makeEnv()
  Object.assign(env.cfg, { googleClientId: 'client-id', googleClientSecret: 'client-secret', publicBaseUrl: 'https://tg.example' })
  const g = google(handler)
  env.ctx.fetchImpl = g.f
  const { token, userId } = await env.register('Asia/Kolkata')
  const start = await env.call<{ url: string }>('GET', '/api/integrations/google/oauth/start', token)
  const auth = new URL(start.json.url)
  const cb = await env.app.request(`/oauth/google/callback?code=abc&state=${auth.searchParams.get('state')}`)
  return { env, g, token, userId, auth, cb }
}

const tokenOk = { status: 200, body: { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600, scope: GOOGLE_SCOPES.join(' ') } }

describe('Google Calendar', () => {
  it('asks only for read-only scopes and offline access, bound to the user by state', async () => {
    const { auth } = await connected(() => tokenOk)
    expect(auth.origin + auth.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(auth.searchParams.get('scope')).toBe(GOOGLE_SCOPES.join(' '))
    expect(auth.searchParams.get('scope')).not.toMatch(/calendar(\s|$)|events(\s|$)/) // no write scopes
    expect(auth.searchParams.get('access_type')).toBe('offline')
    expect(auth.searchParams.get('redirect_uri')).toBe('https://tg.example/oauth/google/callback')
  })

  it('stores encrypted tokens on callback and lands on a page that needs no session', async () => {
    const { env, g, cb, userId, token } = await connected(() => tokenOk)
    expect(cb.status).toBe(302)
    expect(cb.headers.get('location')).toBe('https://tg.example/#/connected/calendar')
    const body = new URLSearchParams(String(g.calls[0].init?.body))
    expect(g.calls[0].url).toBe('https://oauth2.googleapis.com/token')
    expect(body.get('grant_type')).toBe('authorization_code')
    expect(body.get('code')).toBe('abc')
    const row = env.db.get<{ access_token_enc: string; refresh_token_enc: string; status: string }>('SELECT * FROM google_connections WHERE user_id = ?', [userId])!
    expect(row.status).toBe('connected')
    expect(row.access_token_enc).not.toContain('at-1')
    expect(row.refresh_token_enc).not.toContain('rt-1')
    const me = await env.call<{ integrations: { calendar: { connected: boolean } } }>('GET', '/api/me', token)
    expect(me.json.integrations.calendar.connected).toBe(true)
  })

  it('rejects a replayed or unknown state and a grant without the calendar scope', async () => {
    const { env, auth } = await connected(() => tokenOk)
    const replay = await env.app.request(`/oauth/google/callback?code=abc&state=${auth.searchParams.get('state')}`)
    expect(replay.headers.get('location')).toBe('https://tg.example/#/connected/calendar?error=state')

    const noScope = await connected(() => ({ status: 200, body: { access_token: 'x', expires_in: 3600, scope: 'openid' } }))
    expect(noScope.cb.headers.get('location')).toBe('https://tg.example/#/connected/calendar?error=scope')
    expect(noScope.env.db.get('SELECT 1 FROM google_connections WHERE user_id = ?', [noScope.userId])).toBeUndefined()
  })

  it('fetches the local day from Google and turns it into non-asserting journal prompts', async () => {
    const { env, g, token } = await connected(url => {
      if (url.startsWith('https://oauth2.googleapis.com/token')) return tokenOk
      if (url.includes('/calendars/primary/events')) {
        return { status: 200, body: { items: [
          { id: 'e1', status: 'confirmed', summary: 'Design review', start: { dateTime: '2026-11-29T11:00:00+05:30' }, end: { dateTime: '2026-11-29T12:00:00+05:30' } },
          { id: 'e2', status: 'confirmed', summary: 'Lunch with Anu', start: { dateTime: '2026-11-29T13:00:00+05:30' }, end: { dateTime: '2026-11-29T14:00:00+05:30' }, attendees: [{ self: true, responseStatus: 'declined' }] },
          { id: 'e3', status: 'cancelled', summary: 'Team sync', start: { dateTime: '2026-11-29T16:00:00+05:30' }, end: { dateTime: '2026-11-29T16:30:00+05:30' } },
        ] } }
      }
      return { status: 404 }
    })
    const r = await env.call<CalendarPromptsDTO>('GET', '/api/journal/prompts?tz=Asia%2FKolkata&date=2026-11-29', token)
    expect(r.json.status).toBe('ok')
    const cal = r.json.prompts.filter(p => p.source === 'calendar').map(p => p.text)
    expect(cal).toEqual(['"Design review" was scheduled at 11.']) // declined and cancelled events are skipped
    expect(r.json.prompts.at(-1)?.source).toBe('generic')

    const ev = g.calls.find(c => c.url.includes('/events'))!
    const q = new URL(ev.url).searchParams
    expect((ev.init?.headers as Record<string, string>).Authorization).toBe('Bearer at-1')
    expect(q.get('singleEvents')).toBe('true')
    expect(q.get('timeMin')).toBe('2026-11-28T18:30:00.000Z') // local midnight in Asia/Kolkata
    expect(q.get('timeMax')).toBe('2026-11-29T18:30:00.000Z')
    expect(q.get('fields')).toMatch(/description/) // used only to write the reflection question, never stored
    expect(q.get('fields')).not.toMatch(/location|attendees\(email|displayName/)
  })

  it('refreshes an expired access token, and asks to reconnect when the refresh is refused', async () => {
    let refuse = false
    const { env, g, token, userId } = await connected((url, init) => {
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        const grant = new URLSearchParams(String(init?.body)).get('grant_type')
        if (grant === 'refresh_token') return refuse ? { status: 400, body: { error: 'invalid_grant' } } : { status: 200, body: { access_token: 'at-2', expires_in: 3600 } }
        return tokenOk
      }
      return { status: 200, body: { items: [] } }
    })
    const expire = () => env.db.run('UPDATE google_connections SET expires_at = ? WHERE user_id = ?', [new Date(Date.now() - 1000).toISOString(), userId])
    expire()
    const ok = await env.call<CalendarPromptsDTO>('GET', '/api/journal/prompts?tz=UTC&date=2026-11-29', token)
    expect(ok.json.status).toBe('ok')
    expect((g.calls.at(-1)!.init?.headers as Record<string, string>).Authorization).toBe('Bearer at-2')

    refuse = true
    expire()
    const bad = await env.call<CalendarPromptsDTO>('GET', '/api/journal/prompts?tz=UTC&date=2026-11-29', token)
    expect(bad.json.status).toBe('unavailable') // journaling still works, with generic prompts
    expect(bad.json.prompts.length).toBeGreaterThan(0)
    const me = await env.call<{ integrations: { calendar: { connected: boolean; label: string } } }>('GET', '/api/me', token)
    expect(me.json.integrations.calendar).toMatchObject({ connected: false, label: 'Reconnect needed' })
  })
})

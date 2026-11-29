import type { CalendarEventLite } from '../../shared/calendarPrompts.js'
import { zonedDayBounds, zonedMidnight } from '../../shared/time.js'
import type { Db } from '../db/db.js'
import { nowIso, parseJsonArray } from '../db/db.js'
import type { TokenCipher } from '../security/crypto.js'

export interface CalendarProvider {
  readonly simulated: boolean
  listEvents(localDate: string, tz: string): Promise<CalendarEventLite[]>
}

export class CalendarAuthError extends Error {}

// Read-only scopes (verified: developers.google.com/identity/protocols/oauth2/scopes).
export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events.readonly',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
]

interface GoogleEvent {
  id: string; status?: string; summary?: string; description?: string
  start?: { date?: string; dateTime?: string }; end?: { date?: string; dateTime?: string }
  attendees?: { self?: boolean; responseStatus?: string }[]
}

/** Map a Google event to the minimal shape we use. Locations and attendees' names are discarded; the description is reduced to short plain text. */
export function mapGoogleEvent(e: GoogleEvent): CalendarEventLite | null {
  const allDay = !!e.start?.date && !e.start?.dateTime
  const start = e.start?.dateTime ?? e.start?.date
  const end = e.end?.dateTime ?? e.end?.date ?? start
  if (!start || !end) return null
  const status = e.status === 'cancelled' ? 'cancelled' : e.status === 'tentative' ? 'tentative' : 'confirmed'
  const selfDeclined = !!e.attendees?.some(a => a.self && a.responseStatus === 'declined')
  // Descriptions are often HTML with links and dial-in details: keep readable words only.
  const description = (e.description ?? '').replace(/<[^>]*>/g, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 600)
  return { id: e.id, title: e.summary ?? '', start, end, allDay, status, selfDeclined, ...(description ? { description } : {}) }
}

/** Keep events that overlap the local day; all-day events use their date range [start, end). */
export function eventsOnDay(events: CalendarEventLite[], localDate: string, tz: string): CalendarEventLite[] {
  const { start, end } = zonedDayBounds(localDate, tz)
  return events.filter(e => {
    if (e.allDay) return e.start <= localDate && localDate < e.end
    const s = new Date(e.start), en = new Date(e.end)
    return s < end && en > start
  })
}

export class GoogleCalendar implements CalendarProvider {
  readonly simulated = false
  constructor(private db: Db, private cipher: TokenCipher, private userId: string, private clientId: string, private clientSecret: string, private fetchImpl: typeof fetch = fetch) {}

  private async accessToken(): Promise<string> {
    const row = this.db.get<{ access_token_enc: string; refresh_token_enc: string | null; expires_at: string | null }>(
      'SELECT access_token_enc, refresh_token_enc, expires_at FROM google_connections WHERE user_id = ?', [this.userId])
    if (!row) throw new CalendarAuthError('Google Calendar is not connected')
    if (row.expires_at && new Date(row.expires_at).getTime() > Date.now() + 60_000) return this.cipher.decrypt(row.access_token_enc)
    if (!row.refresh_token_enc) throw new CalendarAuthError('Google Calendar authorization expired; reconnect')
    const res = await this.fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, refresh_token: this.cipher.decrypt(row.refresh_token_enc), grant_type: 'refresh_token' }),
    })
    if (!res.ok) {
      this.db.run(`UPDATE google_connections SET status = 'needs-reauth', last_error = ?, updated_at = ? WHERE user_id = ?`, [`refresh failed ${res.status}`, nowIso(), this.userId])
      throw new CalendarAuthError('Google Calendar authorization expired; reconnect')
    }
    const j = await res.json() as { access_token: string; expires_in: number }
    this.db.run('UPDATE google_connections SET access_token_enc = ?, expires_at = ?, status = ?, last_error = NULL, updated_at = ? WHERE user_id = ?',
      [this.cipher.encrypt(j.access_token), new Date(Date.now() + j.expires_in * 1000).toISOString(), 'connected', nowIso(), this.userId])
    return j.access_token
  }

  async listCalendars(): Promise<{ id: string; summary: string; primary: boolean }[]> {
    const token = await this.accessToken()
    const res = await this.fetchImpl('https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=50&minAccessRole=reader', { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) throw new Error(`calendarList failed: ${res.status}`)
    const j = await res.json() as { items?: { id: string; summary?: string; primary?: boolean }[] }
    return (j.items ?? []).map(c => ({ id: c.id, summary: c.summary ?? c.id, primary: !!c.primary }))
  }

  async listEvents(localDate: string, tz: string): Promise<CalendarEventLite[]> {
    const token = await this.accessToken()
    const row = this.db.get<{ calendar_ids: string }>('SELECT calendar_ids FROM google_connections WHERE user_id = ?', [this.userId])
    const calendars = parseJsonArray(row?.calendar_ids).slice(0, 5)
    const { start, end } = zonedDayBounds(localDate, tz)
    const out: CalendarEventLite[] = []
    for (const cal of calendars.length ? calendars : ['primary']) {
      const q = new URLSearchParams({
        singleEvents: 'true', orderBy: 'startTime', timeMin: start.toISOString(), timeMax: end.toISOString(),
        timeZone: tz, maxResults: '50', fields: 'items(id,status,summary,description,start,end,attendees(self,responseStatus))',
      })
      const res = await this.fetchImpl(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal)}/events?${q}`, { headers: { Authorization: `Bearer ${token}` } })
      if (res.status === 401) throw new CalendarAuthError('Google Calendar authorization expired; reconnect')
      if (!res.ok) throw new Error(`events.list failed: ${res.status}`)
      const j = await res.json() as { items?: GoogleEvent[] }
      for (const e of j.items ?? []) { const m = mapGoogleEvent(e); if (m) out.push(m) }
    }
    return eventsOnDay(out, localDate, tz)
  }
}

/** Fictional calendar for demo mode. Clearly labelled as simulated. */
export class DemoCalendar implements CalendarProvider {
  readonly simulated = true
  async listEvents(localDate: string, tz: string): Promise<CalendarEventLite[]> {
    const at = (h: number, m = 0) => new Date(zonedMidnight(localDate, tz).getTime() + (h * 60 + m) * 60_000).toISOString()
    return [
      { id: 'demo-1', title: 'Workshop: Intro to APIs', start: at(11), end: at(12, 30), allDay: false, status: 'confirmed', selfDeclined: false, description: 'First session for the new cohort. Live coding, 40 students.' },
      { id: 'demo-2', title: 'Lunch with Anu', start: at(13), end: at(14), allDay: false, status: 'confirmed', selfDeclined: false },
      { id: 'demo-3', title: 'Team sync (cancelled)', start: at(16), end: at(16, 30), allDay: false, status: 'cancelled', selfDeclined: false },
    ]
  }
}

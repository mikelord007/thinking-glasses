// Time-zone aware helpers. All persisted timestamps are UTC ISO strings; the user's
// local calendar date is derived from the capture's IANA time zone *at capture time*,
// so a thought recorded at 23:50 in Kolkata belongs to that Kolkata day even if the
// server runs in UTC.

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

export function safeTimeZone(tz: string | null | undefined): string {
  return tz && isValidTimeZone(tz) ? tz : 'UTC'
}

interface Parts { year: number; month: number; day: number; hour: number; minute: number; second: number }

function partsInZone(date: Date, tz: string): Parts {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
  const out: Record<string, number> = {}
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value)
  }
  return { year: out.year, month: out.month, day: out.day, hour: out.hour % 24, minute: out.minute, second: out.second }
}

/** YYYY-MM-DD of `instant` as seen in `tz`. */
export function localDateOf(instant: Date | string, tz: string): string {
  const d = typeof instant === 'string' ? new Date(instant) : instant
  const p = partsInZone(d, safeTimeZone(tz))
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

/** Offset (ms) of tz from UTC at a given instant. */
function offsetMs(instant: Date, tz: string): number {
  const p = partsInZone(instant, tz)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000
}

/** UTC instant for local wall-clock midnight of `localDate` in `tz` (DST-safe). */
export function zonedMidnight(localDate: string, tz: string): Date {
  const [y, m, d] = localDate.split('-').map(Number)
  const zone = safeTimeZone(tz)
  // Two-pass correction handles days where the offset changes.
  let guess = Date.UTC(y, m - 1, d, 0, 0, 0)
  for (let i = 0; i < 3; i++) {
    const off = offsetMs(new Date(guess), zone)
    const next = Date.UTC(y, m - 1, d, 0, 0, 0) - off
    if (next === guess) break
    guess = next
  }
  return new Date(guess)
}

export function addDays(localDate: string, n: number): string {
  const [y, m, d] = localDate.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return t.toISOString().slice(0, 10)
}

/** [start, end) UTC bounds of a local calendar day. 23 or 25 hours long on DST days. */
export function zonedDayBounds(localDate: string, tz: string): { start: Date; end: Date } {
  return { start: zonedMidnight(localDate, tz), end: zonedMidnight(addDays(localDate, 1), tz) }
}

export function formatLocalTime(instant: Date | string, tz: string, opts: { hour12?: boolean } = {}): string {
  const d = typeof instant === 'string' ? new Date(instant) : instant
  return new Intl.DateTimeFormat('en-US', {
    timeZone: safeTimeZone(tz), hour: 'numeric', minute: '2-digit', hour12: opts.hour12 ?? false,
  }).format(d)
}

/** Short spoken-style hour label, e.g. "11", "2:30". Used for calendar memory prompts. */
export function spokenHour(instant: Date | string, tz: string): string {
  const d = typeof instant === 'string' ? new Date(instant) : instant
  const p = partsInZone(d, safeTimeZone(tz))
  const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12
  return p.minute === 0 ? String(h12) : `${h12}:${String(p.minute).padStart(2, '0')}`
}

export function formatLocalDateLong(localDate: string): string {
  const [y, m, d] = localDate.split('-').map(Number)
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
    .format(new Date(Date.UTC(y, m - 1, d)))
}

export function formatLocalDateShort(localDate: string): string {
  const [y, m, d] = localDate.split('-').map(Number)
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
    .format(new Date(Date.UTC(y, m - 1, d)))
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

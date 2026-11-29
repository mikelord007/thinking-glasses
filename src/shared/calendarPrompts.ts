import type { CalendarPrompt } from './types.js'
import { spokenHour } from './time.js'

/** Minimal, read-only view of a calendar event. Nothing here is stored; the description is only used to write a reflection question. */
export interface CalendarEventLite {
  id: string
  title: string
  start: string // ISO instant for timed events, YYYY-MM-DD for all-day events
  end: string
  allDay: boolean
  status: 'confirmed' | 'tentative' | 'cancelled'
  selfDeclined: boolean
  /** Plain-text description, shortened. Absent when the event has none. */
  description?: string
}

export const GENERIC_PROMPTS = [
  'Which part of today is still on your mind?',
  'What took most of your energy today?',
  'Anything you want to remember about today?',
]

/** Calendar titles are untrusted text: strip control chars / markup and keep them short. */
export function sanitizeEventTitle(raw: string): string {
  const cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[<>{}[\]`*_#|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return ''
  return cleaned.length > 40 ? cleaned.slice(0, 39).trimEnd() + '...' : cleaned
}

const MEAL_OR_SOCIAL = /\b(lunch|dinner|breakfast|coffee|drinks|catch[- ]?up|1:1|one[- ]on[- ]one|call with|meet(ing)? with)\b/i

/**
 * Turn the selected day's events into at most `max` short memory prompts.
 * Calendar entries are *scheduled* events, not evidence that anything happened,
 * so prompts say "scheduled"/"on your calendar" and ask rather than assert.
 */
export function buildCalendarPrompts(events: CalendarEventLite[], tz: string, max = 3): CalendarPrompt[] {
  const usable = events
    .filter(e => e.status !== 'cancelled' && !e.selfDeclined)
    .map(e => ({ ...e, title: sanitizeEventTitle(e.title) }))
    .filter(e => e.title.length > 0)

  const timed = usable.filter(e => !e.allDay).sort((a, b) => a.start.localeCompare(b.start))
  const allDay = usable.filter(e => e.allDay)

  const prompts: CalendarPrompt[] = []
  for (const e of timed) {
    if (prompts.length >= max - 1) break
    const at = spokenHour(e.start, tz)
    const text = MEAL_OR_SOCIAL.test(e.title)
      ? `"${e.title}" was on your calendar at ${at}. Did that happen?`
      : `"${e.title}" was scheduled at ${at}.`
    prompts.push({ text, source: 'calendar', eventId: e.id })
  }
  if (prompts.length < max - 1 && allDay[0]) {
    prompts.push({ text: `On your calendar all day: "${allDay[0].title}".`, source: 'calendar', eventId: allDay[0].id })
  }
  // Always end with an open, non-calendar prompt so the user is never boxed in by the schedule.
  prompts.push({ text: GENERIC_PROMPTS[0], source: 'generic' })
  if (prompts.length < Math.min(max, 2)) prompts.push({ text: GENERIC_PROMPTS[1], source: 'generic' })
  return prompts.slice(0, max)
}

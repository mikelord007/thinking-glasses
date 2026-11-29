import { describe, expect, it } from 'vitest'
import { listItemWidth } from '../../src/web/glasses/evenhub'
import { ruleShortLabel } from '../../src/server/ai/fixture'
import { guardIdeaTitle, guardOpener, guardShortLabels } from '../../src/server/ai/guards'
import type { ThreadDTO } from '../../src/shared/types'
import { makeEnv } from '../helpers'

describe('idea names proposed by the model', () => {
  it('tidies a usable name and rejects unusable ones', () => {
    expect(guardIdeaTitle('  "workshop chat alerts."  ')).toBe('Workshop chat alerts')
    expect(guardIdeaTitle('')).toBeNull()
    expect(guardIdeaTitle('a very long name that goes on and on and on past any reasonable list width')).toBeNull()
  })

  it('a new idea is named after transcription, and the fallback is used when naming fails', async () => {
    const env = makeEnv({ notion: 'sim' })
    const { token } = await env.register()
    env.transcriber.queue.push('Group repeated chat questions before alerting the teacher.')
    const r = await env.record(token, { kind: 'new-thread' })
    const before = (await env.call<ThreadDTO[]>('GET', '/api/threads', token)).json
    expect(before.map(t => t.title)).toEqual(['New idea'])
    await env.worker.drain()
    const after = (await env.call<ThreadDTO[]>('GET', '/api/threads', token)).json
    expect(after).toHaveLength(1)
    expect(after[0].id).toBe(r.threadId)
    expect(after[0].title).not.toBe('New idea')
    expect(after[0].title.length).toBeGreaterThan(0)
  })

  it('renaming an idea by hand before it is named keeps the hand-typed name', async () => {
    const env = makeEnv({ notion: 'sim' })
    const { token } = await env.register()
    env.transcriber.queue.push('Something about onboarding emails.')
    const r = await env.record(token, { kind: 'new-thread' })
    await env.call('PATCH', `/api/threads/${r.threadId}`, token, { title: 'My own name' })
    await env.worker.drain()
    expect((await env.call<ThreadDTO[]>('GET', '/api/threads', token)).json[0].title).toBe('My own name')
  })
})

describe('calendar labels for the glasses', () => {
  it('rule-based labels are a few words without brackets or times', () => {
    expect(ruleShortLabel('Workshop: Deploy your first API (Node.js + Express)')).toBe('Workshop')
    expect(ruleShortLabel('GrowthX Marketing Webinar')).toBe('GrowthX Marketing Webinar')
    expect(ruleShortLabel('Lunch with Anu')).toBe('Lunch with Anu')
  })

  it('model labels are used only when they match the titles one-to-one and are short', () => {
    const titles = ['GrowthX Marketing Webinar', 'Workshop: Deploy your first API']
    expect(guardShortLabels(['GrowthX Marketing', 'API workshop'], titles, ruleShortLabel)).toEqual(['GrowthX Marketing', 'API workshop'])
    expect(guardShortLabels(['only one'], titles, ruleShortLabel)).toEqual(['GrowthX Marketing Webinar', 'Workshop'])
    expect(guardShortLabels(['ok', 'this label is far too long to fit on the display at all'], titles, ruleShortLabel)).toEqual(['ok', 'Workshop'])
  })

  it('prompts carry a short label for each calendar event', async () => {
    const env = makeEnv({ notion: 'sim' })
    const { token } = (await env.call<{ token: string }>('POST', '/api/demo/start', undefined, { timeZone: 'UTC' })).json
    const p = (await env.call<{ prompts: { source: string; short?: string }[] }>('GET', '/api/journal/prompts', token)).json
    expect(p.prompts.filter(x => x.source === 'calendar').map(x => x.short)).toEqual(['Workshop', 'Lunch with Anu'])
  })
})

describe('the opening question for "Help me reflect"', () => {
  it('accepts one plain question and rejects advice, several questions, or statements', () => {
    expect(guardOpener('What did the API workshop show you about how beginners get stuck?')).toBe('What did the API workshop show you about how beginners get stuck?')
    expect(guardOpener('"GrowthX Webinar" was scheduled at 11.')).toBeNull()
    expect(guardOpener('How did it go? What would you change?')).toBeNull()
    expect(guardOpener('Why not try to rest more after the workshop?')).toBeNull()
    expect(guardOpener(null)).toBeNull()
  })

  it('is about a calendar event when a calendar is connected, and general otherwise', async () => {
    const env = makeEnv({ notion: 'sim' })
    const demo = (await env.call<{ token: string }>('POST', '/api/demo/start', undefined, { timeZone: 'UTC' })).json
    const withCal = (await env.call<{ question: string; source: string }>('GET', '/api/journal/reflect-prompt?tz=UTC', demo.token)).json
    expect(withCal.source).toBe('calendar')
    expect(withCal.question).toMatch(/workshop.*\?$/i)
    const { token } = await env.register()
    const without = (await env.call<{ question: string; source: string }>('GET', '/api/journal/reflect-prompt?tz=UTC', token)).json
    expect(without).toEqual({ question: 'Which part of today is still on your mind?', source: 'generic' })
  })

  it('event descriptions are reduced to short plain text and never include links', async () => {
    const { mapGoogleEvent } = await import('../../src/server/calendar/calendar')
    const e = mapGoogleEvent({ id: '1', summary: 'Review', start: { dateTime: '2026-11-29T10:00:00Z' }, end: { dateTime: '2026-11-29T11:00:00Z' }, description: '<p>Go over <b>Q4 numbers</b></p> https://meet.example.com/abc&nbsp;' })
    expect(e?.description).toBe('Go over Q4 numbers')
  })
})

describe('journal streak', () => {
  it('counts consecutive days ending today, keeps the streak from yesterday alive, and resets after a missed day', async () => {
    const env = makeEnv({ notion: 'sim' })
    const { token, userId } = await env.register('UTC')
    const streak = async () => (await env.call<{ days: number }>('GET', '/api/journal/streak?tz=UTC', token)).json.days
    const day = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10)
    const entry = (n: number) => env.db.run(
      `INSERT INTO captures (id, user_id, kind, recorded_at, local_date, time_zone, duration_ms, input_source, created_at, updated_at)
       VALUES (?, ?, 'journal', ?, ?, 'UTC', 1000, 'glasses', ?, ?)`, [`cap_${n}_${Math.random()}`, userId, `${day(n)}T10:00:00Z`, day(n), day(n), day(n)])
    expect(await streak()).toBe(0)
    entry(1); entry(2); entry(2) // yesterday and the day before (two entries on one day count once)
    expect(await streak()).toBe(2)
    entry(0)
    expect(await streak()).toBe(3)
    entry(5) // an older, unconnected day does not extend it
    expect(await streak()).toBe(3)
    env.db.run("DELETE FROM captures WHERE local_date IN (?, ?)", [day(0), day(1)])
    expect(await streak()).toBe(0) // last entry was two days ago: the streak is over
  })
})

describe('selection outline width', () => {
  it('wraps the longest option instead of spanning the display', () => {
    expect(listItemWidth(['Journal', 'Ideas'])).toBeLessThan(140)
    expect(listItemWidth(['Just listen', 'Help me reflect'])).toBeLessThan(220)
    expect(listItemWidth(['x'.repeat(200)])).toBe(560)
  })
})

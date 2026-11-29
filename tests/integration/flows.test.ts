import { describe, expect, it } from 'vitest'
import { makeEnv } from '../helpers.js'
import type { CaptureDTO, GlanceStatus, JournalDayDTO, ThreadDetailDTO } from '../../src/shared/types.js'
import { markerFor } from '../../src/server/notion/blocks.js'

const T1 = "Problem: during workshops I can't watch the chat and teach at the same time. Maybe alert the teacher every time someone says they are stuck."
const T2 = "A lot of chat messages are the same question. I've decided to group repeated chat issues before showing anything. When should an alert actually interrupt me?"

async function idea(env: ReturnType<typeof makeEnv>, token: string, title = 'Workshop assistant') {
  const t = await env.call<{ id: string }>('POST', '/api/threads', token, { title })
  return t.json.id
}

describe('E2E 1: journal capture -> transcript -> cleaned entry -> saved Notion status', () => {
  it('only reports "synced" after the (simulated) Notion write is acknowledged', async () => {
    const env = makeEnv({ notion: 'sim' })
    const { token } = await env.register()
    env.transcriber.queue.push('Um, today was, you know, a hard day. I think the workshop went okay but I ran over time.')
    const rec = await env.record(token, { kind: 'journal', mode: 'listen' })
    expect(rec.status).toBe('saved')
    let g = (await env.call<GlanceStatus>('GET', `/api/captures/${rec.captureId}/glance`, token)).json
    expect(g.transcriptStatus).toBe('pending')
    expect(g.glanceLine).not.toMatch(/Saved to/)

    await env.worker.drain()
    const cap = (await env.call<CaptureDTO>('GET', `/api/captures/${rec.captureId}`, token)).json
    expect(cap.transcript).toContain('hard day')
    expect(cap.cleanedText).toBe('Today was a hard day. I think the workshop went okay but I ran over time.')
    expect(cap.sync.state).toBe('synced')
    g = (await env.call<GlanceStatus>('GET', `/api/captures/${rec.captureId}/glance`, token)).json
    expect(g.glanceLine).toBe('Saved to simulated Notion (demo)')

    const day = (await env.call<JournalDayDTO>('GET', `/api/journal/${cap.localDate}`, token)).json
    expect(day.captures).toHaveLength(1)
  })

  it('multiple captures on one day share a journal page, keep timestamps, and are in chronological order', async () => {
    const env = makeEnv({ notion: 'sim' })
    const { token, userId } = await env.register()
    env.transcriber.queue.push('First thought of the day about coffee.', 'Second thought later on about the walk.')
    const a = await env.record(token, { kind: 'journal', mode: 'listen' })
    await new Promise(r => setTimeout(r, 5))
    const b = await env.record(token, { kind: 'journal', mode: 'listen' })
    await env.worker.drain()
    const days = env.db.all<{ id: string }>('SELECT id FROM journal_days WHERE user_id = ?', [userId])
    expect(days).toHaveLength(1)
    const sim = env.sims.get(userId)!
    const pageId = env.svc.notion.pageId('journal_day', days[0].id)!
    const texts = sim.tree(pageId).map(b => b.text)
    const ia = texts.findIndex(t => t.includes(markerFor(a.captureId!)))
    const ib = texts.findIndex(t => t.includes(markerFor(b.captureId!)))
    expect(ia).toBeGreaterThan(-1)
    expect(ib).toBeGreaterThan(ia)
  })
})

describe('E2E 2: new idea -> first capture -> later capture -> resume recap', () => {
  it('accumulates in one thread and builds a recap from their own actionable items, tentative ones included', async () => {
    const env = makeEnv({ notion: 'sim' })
    const { token } = await env.register()
    const threadId = await idea(env, token)
    env.transcriber.queue.push(T1)
    await env.record(token, { kind: 'thread', threadId })
    await env.worker.drain()
    let d = (await env.call<ThreadDetailDTO>('GET', `/api/threads/${threadId}`, token)).json
    // "Maybe alert the teacher..." is something they could do, so it is an actionable item, quoted from their words.
    expect(d.decisions.map(x => x.text)).toEqual(['Alert the teacher every time someone says they are stuck'])
    expect(d.decisions[0].evidenceQuote).toContain('Maybe alert the teacher')

    env.transcriber.queue.push(T2)
    await env.record(token, { kind: 'thread', threadId })
    await env.worker.drain()
    d = (await env.call<ThreadDetailDTO>('GET', `/api/threads/${threadId}`, token)).json
    expect(d.captures).toHaveLength(2)
    expect(d.summaryVersion).toBe(2)
    expect(d.summaryHistory).toHaveLength(2)
    expect(d.decisions.map(x => x.text)).toContain('Group repeated chat issues before showing anything')
    expect(d.decisions).toHaveLength(2)
    expect(d.decisions.find(x => x.text.startsWith('Group'))?.evidenceQuote).toContain('decided to group')
    expect(d.resume.decided).toBe('Group repeated chat issues before showing anything')
    expect(d.resume.open).toBe('When should an alert actually interrupt me?')
    expect(d.resume.latest).toBeTruthy()
    // Earlier thinking preserved: first capture and first summary version still exist.
    expect(d.captures[0].transcript).toBe(T1)
    expect(d.summaryHistory.find(v => v.version === 1)?.summary).toContain('Problem')
  })
})

describe('E2E 3: challenge -> suggestion -> accept/reject -> persisted status', () => {
  it('keeps accepted suggestions as candidates, never as their own items, until explicitly adopted', async () => {
    const env = makeEnv({ notion: 'sim' })
    const { token } = await env.register()
    const threadId = await idea(env, token)
    env.transcriber.queue.push(T1)
    await env.record(token, { kind: 'thread', threadId })
    await env.worker.drain()
    const s = (await env.call<{ id: string; text: string; status: string }>('POST', `/api/threads/${threadId}/partner`, token, { action: 'challenge' })).json
    expect(s.status).toBe('proposed')
    expect(s.text).toMatch(/overload/)
    await env.call('PATCH', `/api/suggestions/${s.id}`, token, { status: 'candidate' })
    await env.worker.drain()
    let d = (await env.call<ThreadDetailDTO>('GET', `/api/threads/${threadId}`, token)).json
    expect(d.suggestions[0].status).toBe('candidate')
    const own = d.decisions.length // items from the user's own words
    expect(d.decisions.every(x => x.origin === 'user-capture' && !/overload/i.test(x.text))).toBe(true)

    // A later capture does not turn a candidate suggestion into a decision either.
    env.transcriber.queue.push('I like the idea of not overloading myself. Need to think about it.')
    await env.record(token, { kind: 'thread', threadId })
    await env.worker.drain()
    d = (await env.call<ThreadDetailDTO>('GET', `/api/threads/${threadId}`, token)).json
    expect(d.decisions).toHaveLength(own)
    expect(d.decisions.every(x => x.origin === 'user-capture' && !/overload/i.test(x.text))).toBe(true)

    const s2 = (await env.call<{ id: string }>('POST', `/api/threads/${threadId}/partner`, token, { action: 'build' })).json
    await env.call('PATCH', `/api/suggestions/${s2.id}`, token, { status: 'rejected' })
    await env.call('POST', `/api/suggestions/${s.id}/adopt`, token)
    d = (await env.call<ThreadDetailDTO>('GET', `/api/threads/${threadId}`, token)).json
    expect(d.suggestions.find(x => x.id === s2.id)?.status).toBe('rejected')
    expect(d.decisions).toHaveLength(own + 1)
    expect(d.decisions.filter(x => x.origin === 'promoted-suggestion')).toHaveLength(1)
  })
})

describe('E2E 4: Notion outage -> queued capture -> retry -> one final copy', () => {
  it('survives an outage and a lost write response without duplicating content', async () => {
    const env = makeEnv({ notion: 'sim' })
    const { token, userId } = await env.register()
    const threadId = await idea(env, token)
    await env.worker.drain()
    const sim = env.sims.get(userId) ?? env.ctx.simulatedNotion(userId)
    sim.faults.outage = true
    env.transcriber.queue.push(T1)
    const rec = await env.record(token, { kind: 'thread', threadId })
    await env.worker.drain()
    let cap = (await env.call<CaptureDTO>('GET', `/api/captures/${rec.captureId}`, token)).json
    expect(cap.transcript).toBe(T1) // the thought is safe
    expect(cap.sync.state).toBe('failed')
    expect(cap.sync.lastError).toMatch(/outage/)

    // Notion comes back, but the first write's response is lost after being applied.
    sim.faults = { lostResponses: 1 }
    for (const j of env.ctx.queue.pendingFor(userId)) env.ctx.queue.retryNow(userId, j.id)
    await env.worker.drain()
    for (const j of env.ctx.queue.pendingFor(userId)) env.ctx.queue.retryNow(userId, j.id)
    await env.worker.drain()
    cap = (await env.call<CaptureDTO>('GET', `/api/captures/${rec.captureId}`, token)).json
    expect(cap.sync.state).toBe('synced')

    const pageId = env.svc.notion.pageId('thread', threadId)!
    const all = JSON.stringify(sim.tree(pageId))
    expect(all.split(markerFor(rec.captureId!)).length - 1).toBe(1) // exactly one copy
    const pages = sim.pagesOf(env.ctx.notionConn(userId)!.ideas_data_source_id!)
    expect(pages).toHaveLength(1) // no duplicate idea page

    // Re-running the sync job again is a no-op.
    env.svc.enqueueNotionCapture(userId, rec.captureId!)
    await env.worker.drain()
    expect(JSON.stringify(sim.tree(pageId)).split(markerFor(rec.captureId!)).length - 1).toBe(1)
  })

  it('never touches blocks the user wrote in Notion', async () => {
    const env = makeEnv({ notion: 'sim' })
    const { token, userId } = await env.register()
    const threadId = await idea(env, token)
    env.transcriber.queue.push(T1)
    await env.record(token, { kind: 'thread', threadId })
    await env.worker.drain()
    const sim = env.sims.get(userId)!
    const pageId = env.svc.notion.pageId('thread', threadId)!
    const top = sim.tree(pageId)
    const summarySection = top.find(b => b.text === 'Current understanding')!
    const userPara = await sim.userWrites(pageId, 'MY OWN NOTE at the end of the page')
    const userInSection = await sim.userWrites(summarySection.id, 'MY NOTE inside the summary section')

    env.transcriber.queue.push(T2)
    await env.record(token, { kind: 'thread', threadId })
    await env.worker.drain()
    const after = sim.tree(pageId)
    expect(after.find(b => b.id === userPara)?.text).toBe('MY OWN NOTE at the end of the page')
    const sec = after.find(b => b.text === 'Current understanding')!
    expect((sec.children as { id: string; text: string }[]).find(b => b.id === userInSection)?.text).toBe('MY NOTE inside the summary section')
    // The summary section was updated (new content replaced the old app-owned container).
    expect(JSON.stringify(sec.children)).toMatch(/group repeated/i)
  })
})

describe('E2E 5: calendar unavailable -> journaling still works', () => {
  it('returns generic prompts with an honest message and still saves', async () => {
    const env = makeEnv()
    const { token } = await env.register()
    env.ctx.calendarOverride = () => ({ simulated: false, listEvents: async () => { throw new Error('403 from Google') } })
    const p = (await env.call<{ status: string; message: string; prompts: { source: string }[] }>('GET', '/api/journal/prompts', token)).json
    expect(p.status).toBe('unavailable')
    expect(p.prompts.every(x => x.source === 'generic')).toBe(true)
    env.transcriber.queue.push('Quiet day. Nothing much.')
    const rec = await env.record(token, { kind: 'journal', mode: 'listen' })
    await env.worker.drain()
    const cap = (await env.call<CaptureDTO>('GET', `/api/captures/${rec.captureId}`, token)).json
    expect(cap.transcriptStatus).toBe('done')
    expect(cap.sync.state).toBe('local') // Notion not connected: honest "saved locally"
  })
})

describe('E2E 6: research unavailable -> honest fallback', () => {
  it('records an unavailable result without inventing sources, and capture keeps working', async () => {
    const env = makeEnv()
    const { token } = await env.register()
    const threadId = await idea(env, token)
    const r = (await env.call<{ status: string; sources: unknown[]; error: string }>('POST', `/api/threads/${threadId}/research`, token, { question: 'How do other tools rate-limit alerts?' })).json
    expect(r.status).toBe('unavailable')
    expect(r.sources).toEqual([])
    expect(r.error).toMatch(/ANTHROPIC_API_KEY/)
    env.transcriber.queue.push(T1)
    const rec = await env.record(token, { kind: 'thread', threadId })
    expect(rec.status).toBe('saved')
  })
})

describe('Failed transcription preserves recoverable input', () => {
  it('keeps the audio and allows retry', async () => {
    const env = makeEnv()
    const { token } = await env.register()
    env.transcriber.queue.push(new Error('provider 500'))
    const rec = await env.record(token, { kind: 'journal', mode: 'listen' })
    await env.worker.drain()
    let cap = (await env.call<CaptureDTO>('GET', `/api/captures/${rec.captureId}`, token)).json
    expect(cap.transcriptStatus).toBe('failed')
    expect(cap.audioRetained).toBe(true)
    env.transcriber.queue.push('Recovered words.')
    await env.call('POST', `/api/captures/${rec.captureId}/retry-transcription`, token)
    await env.worker.drain()
    cap = (await env.call<CaptureDTO>('GET', `/api/captures/${rec.captureId}`, token)).json
    expect(cap.transcript).toBe('Recovered words.')
    expect(cap.audioRetained).toBe(false) // deleted after successful transcription by default
  })
})

describe('Routing and moving captures', () => {
  it('files to the chosen thread, rejects the removed inbox destination, and moves mistaken captures', async () => {
    const env = makeEnv({ notion: 'sim' })
    const { token } = await env.register()
    const a = await idea(env, token, 'Idea A')
    const b = await idea(env, token, 'Idea B')
    env.transcriber.queue.push('Thought for A.', 'Meant for B actually.')
    const r1 = await env.record(token, { kind: 'thread', threadId: a })
    const r3 = await env.record(token, { kind: 'thread', threadId: a })
    await env.worker.drain()
    expect((await env.call('POST', '/api/recordings', token, { destination: { kind: 'inbox' }, timeZone: 'Asia/Kolkata', inputSource: 'glasses', clientRecordingId: 'c-inbox' })).status).toBe(400)
    expect((await env.call<CaptureDTO>('GET', `/api/captures/${r1.captureId}`, token)).json.threadId).toBe(a)
    const moved = (await env.call<CaptureDTO>('POST', `/api/captures/${r3.captureId}/move`, token, { threadId: b })).json
    expect(moved.threadId).toBe(b)
    expect(moved.movedFromThreadId).toBe(a)
    await env.worker.drain()
    const db = (await env.call<ThreadDetailDTO>('GET', `/api/threads/${b}`, token)).json
    expect(db.captures.map(c => c.id)).toEqual([r3.captureId])
    const da = (await env.call<ThreadDetailDTO>('GET', `/api/threads/${a}`, token)).json
    expect(da.captures.map(c => c.id)).toEqual([r1.captureId])
  })

  it('rejects recording into an archived thread rather than guessing', async () => {
    const env = makeEnv()
    const { token } = await env.register()
    const a = await idea(env, token)
    await env.call('PATCH', `/api/threads/${a}`, token, { status: 'archived' })
    const r = await env.call('POST', '/api/recordings', token, { destination: { kind: 'thread', threadId: a }, timeZone: 'UTC', inputSource: 'glasses', clientRecordingId: 'x1' })
    expect(r.status).toBe(400)
  })
})

describe('Authorization boundaries', () => {
  it('never exposes another user\'s resources', async () => {
    const env = makeEnv()
    const alice = await env.register()
    const bob = await env.register()
    const threadId = await idea(env, alice.token)
    env.transcriber.queue.push('Alice private thought.')
    const rec = await env.record(alice.token, { kind: 'thread', threadId })
    await env.worker.drain()
    expect((await env.call('GET', `/api/threads/${threadId}`, bob.token)).status).toBe(404)
    expect((await env.call('GET', `/api/captures/${rec.captureId}`, bob.token)).status).toBe(404)
    expect((await env.call('POST', `/api/captures/${rec.captureId}/move`, bob.token, { threadId })).status).toBe(404)
    expect((await env.call('POST', '/api/recordings', bob.token, { destination: { kind: 'thread', threadId }, timeZone: 'UTC', inputSource: 'glasses', clientRecordingId: 'b1' })).status).toBe(404)
    expect((await env.call('PUT', `/api/recordings/${rec.recordingId}/chunks/9`, bob.token, new Uint8Array(4))).status).toBe(404)
    const bobThreads = (await env.call<unknown[]>('GET', '/api/threads', bob.token)).json
    expect(bobThreads).toHaveLength(0)
    expect((await env.call('GET', '/api/threads')).status).toBe(401)
    expect((await env.call('GET', '/api/threads', undefined, undefined)).status).toBe(401)
  })

  it('rejects scripted transcripts and demo controls for real users', async () => {
    const env = makeEnv()
    const { token } = await env.register()
    const r = await env.call('POST', '/api/recordings', token, { destination: { kind: 'journal', mode: 'listen' }, timeZone: 'UTC', inputSource: 'glasses', clientRecordingId: 's1', scriptedTranscript: 'fake' })
    expect(r.status).toBe(400)
    expect((await env.call('POST', '/api/demo/step', token, { step: 'morning' })).status).toBe(403)
  })

  it('pairing codes are single use', async () => {
    const env = makeEnv()
    const { token } = await env.register()
    const { code } = (await env.call<{ code: string }>('POST', '/api/auth/pair-code', token)).json
    const p1 = await env.call<{ token: string }>('POST', '/api/auth/pair', undefined, { code })
    expect(p1.status).toBe(200)
    expect((await env.call('GET', '/api/me', p1.json.token)).status).toBe(200)
    expect((await env.call('POST', '/api/auth/pair', undefined, { code })).status).toBe(400)
  })
})

describe('Recording start/stop/cancel', () => {
  it('cancel discards audio and creates no capture; empty recordings are not saved', async () => {
    const env = makeEnv()
    const { token, userId } = await env.register()
    const s = (await env.call<{ recordingId: string }>('POST', '/api/recordings', token, { destination: { kind: 'journal', mode: 'listen' }, timeZone: 'UTC', inputSource: 'glasses', clientRecordingId: 'k1' })).json
    await env.call('PUT', `/api/recordings/${s.recordingId}/chunks/0`, token, new Uint8Array(3200))
    await env.call('POST', `/api/recordings/${s.recordingId}/cancel`, token)
    const fin = (await env.call<{ status: string }>('POST', `/api/recordings/${s.recordingId}/finish`, token)).json
    expect(fin.status).toBe('cancelled')
    const e = (await env.call<{ recordingId: string }>('POST', '/api/recordings', token, { destination: { kind: 'journal', mode: 'listen' }, timeZone: 'UTC', inputSource: 'glasses', clientRecordingId: 'k2' })).json
    expect((await env.call<{ status: string }>('POST', `/api/recordings/${e.recordingId}/finish`, token)).json.status).toBe('empty')
    expect(env.db.get<{ n: number }>('SELECT COUNT(*) n FROM captures WHERE user_id = ?', [userId])!.n).toBe(0)
  })

  it('start and finish are idempotent (safe to retry after reconnect)', async () => {
    const env = makeEnv()
    const { token, userId } = await env.register()
    const body = { destination: { kind: 'journal', mode: 'listen' }, timeZone: 'UTC', inputSource: 'glasses', clientRecordingId: 'same' }
    const a = (await env.call<{ recordingId: string }>('POST', '/api/recordings', token, body)).json
    const b = (await env.call<{ recordingId: string }>('POST', '/api/recordings', token, body)).json
    expect(a.recordingId).toBe(b.recordingId)
    await env.call('PUT', `/api/recordings/${a.recordingId}/chunks/0`, token, new Uint8Array(3200))
    await env.call('PUT', `/api/recordings/${a.recordingId}/chunks/0`, token, new Uint8Array(3200)) // resent chunk
    const f1 = (await env.call<{ captureId: string }>('POST', `/api/recordings/${a.recordingId}/finish`, token)).json
    const f2 = (await env.call<{ captureId: string }>('POST', `/api/recordings/${a.recordingId}/finish`, token)).json
    expect(f1.captureId).toBe(f2.captureId)
    expect(env.db.get<{ n: number }>('SELECT COUNT(*) n FROM captures WHERE user_id = ?', [userId])!.n).toBe(1)
    expect(env.db.get<{ duration_ms: number }>('SELECT duration_ms FROM captures WHERE id = ?', [f1.captureId])!.duration_ms).toBe(100)
  })
})

describe('Concurrent captures and summary updates', () => {
  it('serializes/versions summary updates so no capture is lost', async () => {
    const env = makeEnv()
    const { token } = await env.register()
    const threadId = await idea(env, token)
    env.transcriber.queue.push(T1, T2, 'Third thought: keep a log of alerts.')
    await Promise.all([1, 2, 3].map(() => env.record(token, { kind: 'thread', threadId })))
    // Run transcriptions, then force two thread updates to race (bypassing the serial key).
    for (let i = 0; i < 3; i++) { const j = env.ctx.queue.claim()!; await env.worker.runJob(j) }
    const p = { threadId }
    const fake = (id: string) => ({ id, user_id: '', kind: 'thread.update', payload: '', idempotency_key: '', serial_key: null, status: 'running', attempts: 1, max_attempts: 8, run_after: '', locked_until: null, last_error: null, created_at: '', updated_at: '' }) as never
    const results = await Promise.allSettled([env.svc.jobThreadUpdate(fake('a'), p), env.svc.jobThreadUpdate(fake('b'), p)])
    expect(results.filter(r => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1)
    await env.worker.drain()
    const d = (await env.call<ThreadDetailDTO>('GET', `/api/threads/${threadId}`, token)).json
    expect(d.captures).toHaveLength(3)
    // Every capture has been incorporated exactly once into some summary version.
    const versions = d.summaryHistory.map(v => v.version)
    expect(new Set(versions).size).toBe(versions.length)
    expect(env.db.get<{ n: number }>('SELECT COUNT(*) n FROM captures WHERE thread_id = ? AND incorporated_version IS NULL', [threadId])!.n).toBe(0)
    expect(d.decisions.filter(x => x.text.startsWith('Group repeated')).length).toBe(1)
  })
})

describe('Demo mode', () => {
  it('runs the scripted story end to end with simulated, labelled integrations', async () => {
    const env = makeEnv()
    const r = await env.call<{ token: string }>('POST', '/api/demo/start', undefined, { timeZone: 'Asia/Kolkata' })
    const token = r.json.token
    const m = (await env.call<{ threadId: string }>('POST', '/api/demo/step', token, { step: 'morning' })).json
    await env.worker.drain()
    await env.call('POST', '/api/demo/step', token, { step: 'afternoon' })
    await env.worker.drain()
    await env.call('POST', '/api/demo/step', token, { step: 'evening' })
    let d = (await env.call<ThreadDetailDTO>('GET', `/api/threads/${m.threadId}`, token)).json
    expect(d.title).toBe('Workshop assistant')
    expect(d.resume.decided).toBe('Group repeated chat issues before showing anything')
    expect(d.resume.open).toBe('When should an alert actually interrupt me?')
    expect(d.captures[0].transcriptProvider).toBe('scripted transcript (demo)')
    const s = (await env.call<{ suggestionId: string }>('POST', '/api/demo/step', token, { step: 'challenge' })).json
    await env.call('PATCH', `/api/suggestions/${s.suggestionId}`, token, { status: 'candidate' })
    const j = (await env.call<{ captureId: string }>('POST', '/api/demo/step', token, { step: 'journal' })).json
    await env.worker.drain()
    d = (await env.call<ThreadDetailDTO>('GET', `/api/threads/${m.threadId}`, token)).json
    expect(d.suggestions[0].status).toBe('candidate')
    expect(d.sync.target).toBe('simulated-notion')
    const cap = (await env.call<CaptureDTO>('GET', `/api/captures/${j.captureId}`, token)).json
    expect(cap.sync.state).toBe('synced')
    expect(cap.sync.target).toBe('simulated-notion')
    const me = (await env.call<{ integrations: { ai: { label: string }; notion: { label: string } } }>('GET', '/api/me', token)).json
    expect(me.integrations.ai.label).toMatch(/not a language model/)
    expect(me.integrations.notion.label).toMatch(/Simulated/)
    const prompts = (await env.call<{ status: string; prompts: { text: string }[] }>('GET', '/api/journal/prompts', token)).json
    expect(prompts.status).toBe('simulated')
    expect(prompts.prompts.map(p => p.text).join(' ')).not.toMatch(/Team sync/) // cancelled event skipped
  })
})

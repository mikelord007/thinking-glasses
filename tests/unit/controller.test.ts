import { describe, expect, it } from 'vitest'
import { Api, type TokenStore } from '../../src/web/api'
import { GlassesController } from '../../src/web/glasses/controller'
import { PreviewPlatform } from '../../src/web/glasses/preview'
import { makeEnv } from '../helpers'

// Recording start/stop/cancel/reconnect behaviour of the glasses controller, against the real
// backend (in-process) and the in-browser preview platform. Audio is injected PCM, not a microphone.

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
async function until(fn: () => boolean, ms = 3000) {
  const t = Date.now()
  while (!fn()) { if (Date.now() - t > ms) throw new Error('timeout'); await wait(20) }
  await wait(60) // let the controller finish handling the previous input (inputs are ignored while busy)
}

async function setup(opts: { demo?: boolean } = {}) {
  const env = makeEnv()
  const mem: { t: string | null } = { t: null }
  const store: TokenStore = { get: async () => mem.t, set: async v => { mem.t = v } }
  const api = new Api(store, '', ((url: string, init?: RequestInit) => env.app.request(url, init)) as typeof fetch)
  if (opts.demo) await api.startDemo('UTC'); else await api.register('UTC')
  const p = new PreviewPlatform(false)
  let exits = 0
  p.exit = async () => { exits++ }
  const ctl = new GlassesController(p, api, { demo: !!opts.demo, inputSource: 'glasses', timeZone: 'UTC', now: () => new Date(), silenceMs: 1500, pollMs: 50 })
  await ctl.start()
  const pcm = () => new Uint8Array(3200).map((_, i) => (i * 7) % 255)
  return { env, api, p, ctl, pcm, exits: () => exits }
}

describe('glasses controller', () => {
  it('starts on Home with a short list and exits via the system dialog on double-tap', async () => {
    const { p, exits } = await setup()
    expect(p.state.screen?.list).toEqual(['Journal', 'Ideas'])
    expect(p.state.screen?.header).toBe('') // no app name on the display
    p.press('double')
    await wait(20)
    expect(exits()).toBe(1)
  })

  it('opens Journal with the calendar recap when a calendar is connected, and keeps it in view while recording', async () => {
    const { p, ctl } = await setup({ demo: true }) // demo mode has a simulated calendar
    p.press('click'); await until(() => ctl.currentView === 'journal')
    // A few words per event, no times, and the simulated calendar is labelled.
    expect(p.state.screen?.body).toBe('Workshop, Lunch with Anu (demo calendar)')
    expect(p.state.screen?.body).not.toContain('Team sync') // cancelled
    expect(p.state.screen?.header).toMatch(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}$/) // e.g. "Sun, Nov 29"
    expect(p.state.screen?.list).toEqual(['Just listen', 'Help me reflect'])
    p.press('click'); await until(() => ctl.currentView === 'recording')
    expect(p.state.screen?.body).toContain('Workshop, Lunch with Anu')
    expect(p.state.screen?.body).toContain('REC')
    expect(p.state.screen?.body).toContain('(demo script)') // a scripted line is never shown as a live microphone
  })

  it('"Help me reflect" opens with a question about a calendar event, not a restatement of the schedule', async () => {
    const { p, ctl } = await setup({ demo: true })
    p.press('click'); await until(() => ctl.currentView === 'journal')
    p.press('down'); p.press('click')
    await until(() => ctl.isRecording)
    expect(p.state.screen?.body).toMatch(/workshop today\?/)
    expect(p.state.screen?.body).not.toMatch(/was scheduled at/)
    expect(p.state.screen?.body).toContain('REC')
  })

  it('shows the journal streak in the corner of the Journal screen only, and only once there is one', async () => {
    const { p, ctl, env, pcm } = await setup()
    p.press('click'); await until(() => ctl.currentView === 'journal')
    expect(p.state.screen?.corner).toBeUndefined() // no streak yet: nothing shown
    env.transcriber.queue.push('First entry.')
    p.press('click'); await until(() => ctl.isRecording)
    expect(p.state.screen?.corner).toBeUndefined() // never on the recording screen
    for (let i = 0; i < 6; i++) p.feedAudio(pcm())
    p.press('click'); await until(() => ctl.currentView === 'saved')
    expect(p.state.screen?.corner).toBeUndefined()
    p.press('click'); await until(() => ctl.currentView === 'journal') // Done: back to Journal, now with a streak
    expect(p.state.screen?.corner).toBe('★ 1')
    p.press('double'); await until(() => ctl.currentView === 'home')
    expect(p.state.screen?.corner).toBeUndefined()
  })

  it('opens Journal without a recap when no calendar is connected', async () => {
    const { p, ctl } = await setup()
    p.press('click'); await until(() => ctl.currentView === 'journal')
    expect(p.state.screen?.body).toBeUndefined()
    expect(p.state.screen?.list).toEqual(['Just listen', 'Help me reflect'])
  })

  it('records a journal entry: visible indicator before the mic opens, tap stops and saves', async () => {
    const { p, ctl, pcm, env } = await setup()
    env.transcriber.queue.push('A quiet evening.')
    p.press('click') // Journal
    await until(() => ctl.currentView === 'journal')
    p.press('click') // Just listen
    await until(() => ctl.isRecording && p.state.micOn)
    expect(p.state.screen?.body).toMatch(/REC/)
    for (let i = 0; i < 12; i++) p.feedAudio(pcm())
    p.press('click')
    await until(() => ctl.currentView === 'saved')
    expect(p.state.micOn).toBe(false)
    const caps = env.db.all<{ duration_ms: number }>('SELECT duration_ms FROM captures')
    expect(caps).toHaveLength(1)
    expect(caps[0].duration_ms).toBe(1200)
  })

  it('double-tap asks before discarding; tap keeps recording; second double-tap discards', async () => {
    const { p, ctl, pcm, env } = await setup()
    p.press('click'); await until(() => ctl.currentView === 'journal')
    p.press('click'); await until(() => ctl.isRecording)
    p.feedAudio(pcm())
    p.press('double'); await wait(30)
    expect(p.state.screen?.body).toMatch(/Discard this recording/)
    expect(ctl.isRecording).toBe(true)
    p.press('click'); await wait(30)
    expect(p.state.screen?.body).toMatch(/REC/)
    p.press('double'); await wait(30)
    p.press('double'); await until(() => !ctl.isRecording)
    await wait(50)
    expect(p.state.micOn).toBe(false)
    expect(p.state.screen?.body).toMatch(/Discarded/)
    expect(env.db.get<{ n: number }>('SELECT COUNT(*) n FROM captures')!.n).toBe(0)
  })

  it('auto-saves when audio stops arriving (e.g. glasses disconnected) and never leaves the mic open', async () => {
    const { p, ctl, pcm, env } = await setup()
    p.press('click'); await until(() => ctl.currentView === 'journal')
    p.press('click'); await until(() => ctl.isRecording)
    for (let i = 0; i < 5; i++) p.feedAudio(pcm())
    p.lifecycle('device-disconnected')
    await until(() => !ctl.isRecording, 4000)
    await until(() => ctl.currentView === 'saved')
    expect(p.state.micOn).toBe(false)
    expect(p.state.screen?.body).toMatch(/Audio stopped/)
    expect(env.db.get<{ n: number }>('SELECT COUNT(*) n FROM captures')!.n).toBe(1)
  })

  it('app exit during recording stops the mic and saves', async () => {
    const { p, ctl, pcm, env } = await setup()
    p.press('click'); await until(() => ctl.currentView === 'journal')
    p.press('click'); await until(() => ctl.isRecording)
    p.feedAudio(pcm())
    p.lifecycle('exit')
    await until(() => !ctl.isRecording)
    await until(() => env.db.get<{ n: number }>('SELECT COUNT(*) n FROM captures')!.n === 1)
    expect(p.state.micOn).toBe(false)
  })

  it('re-renders the current screen after the glasses reconnect', async () => {
    const { p } = await setup()
    const before = p.state.renders
    p.lifecycle('device-connected')
    await wait(20)
    expect(p.state.renders).toBe(before + 1)
    expect(p.state.screen?.list?.[0]).toBe('Journal')
  })

  it('demo: a new idea records straight away, is named from what was said, and offers one relevant extra option', async () => {
    const { p, ctl, env } = await setup({ demo: true })
    expect(p.state.screen?.header).toBe('Demo')
    p.press('down'); p.press('click') // Ideas
    await until(() => ctl.currentView === 'ideas')
    expect(p.state.screen?.header).toBe('')
    expect(p.state.screen?.list).toEqual(['+ New idea'])
    p.press('click') // + New idea: no naming step
    await until(() => ctl.isRecording)
    p.press('click')
    await until(() => ctl.currentView === 'saved')
    expect(p.state.screen?.header).toBe('New idea')
    await env.worker.drain()
    await until(() => p.state.screen?.header === 'Workshop assistant', 4000) // named after transcription
    await until(() => /Saved to simulated Notion/.test(p.state.screen?.body ?? ''), 4000)
    expect(p.state.screen?.list).toEqual(['Done', 'Add more'])
    p.press('click') // Done
    await until(() => ctl.currentView === 'ideas')
    expect(p.state.screen?.list).toEqual(['+ New idea', 'Workshop assistant'])
    p.press('down'); p.press('click')
    await until(() => ctl.currentView === 'thread')
    // Added to today and it has an actionable item ("Maybe alert the teacher..."): challenge it, and the items are listed.
    expect(p.state.screen?.list).toEqual(['Add a thought', 'Challenge this', 'Actionable items'])
    p.press('down'); p.press('down'); p.press('click')
    await until(() => ctl.currentView === 'items')
    expect(p.state.screen?.header).toBe('Actionable items')
    expect(p.state.screen?.body).toMatch(/^- Alert the teacher every time someone says they are\s+stuck$/)
    p.press('double'); await until(() => ctl.currentView === 'thread')
    p.menu(2) // "Where did I leave off?" stays reachable from the system menu
    await until(() => ctl.currentView === 'resume')
    expect(p.state.screen?.body).toMatch(/To do: Alert the teacher/)
    expect(p.state.screen?.body).toMatch(/Latest: Problem/)
    expect(p.state.screen?.list).toEqual(['Add a thought'])
  })

  it('an idea not touched today offers "Where did I leave off?"; one with an item today offers a challenge and its items; one without items has no third option', async () => {
    const { p, ctl, env, api } = await setup()
    const old = await api.createThread('Old idea')
    const fresh = await api.createThread('Fresh idea')
    const now = new Date().toISOString(), before = new Date(Date.now() - 3 * 86400_000).toISOString()
    const cap = (id: string, threadId: string, at: string) => env.db.run(
      `INSERT INTO captures (id, user_id, kind, thread_id, recorded_at, local_date, time_zone, duration_ms, input_source, transcript, transcript_status, created_at, updated_at)
       SELECT ?, user_id, 'idea', id, ?, ?, 'UTC', 1000, 'glasses', 'x', 'done', ?, ? FROM threads WHERE id = ?`, [id, at, at.slice(0, 10), at, at, threadId])
    cap('cap_old', old.id, before); cap('cap_new', fresh.id, now)
    env.db.run("INSERT INTO decisions (id, thread_id, text, origin, source_capture_ids, created_at) VALUES ('dec_1', ?, 'Ship it', 'companion', '[]', ?)", [fresh.id, now])
    p.press('down'); p.press('click')
    await until(() => ctl.currentView === 'ideas')
    const list = p.state.screen?.list ?? []
    for (let i = 0; i < list.indexOf('Old idea'); i++) p.press('down')
    p.press('click'); await until(() => ctl.currentView === 'thread')
    expect(p.state.screen?.list).toEqual(['Add a thought', 'Where did I leave off?'])
    p.press('double'); await until(() => ctl.currentView === 'ideas')
    const list2 = p.state.screen?.list ?? []
    for (let i = 0; i < list2.indexOf('Fresh idea'); i++) p.press('down')
    p.press('click'); await until(() => ctl.currentView === 'thread')
    expect(p.state.screen?.list).toEqual(['Add a thought', 'Challenge this', 'Actionable items'])
  })

  it('discarding the first thought of a new idea leaves no idea behind', async () => {
    const { p, ctl, env, pcm } = await setup()
    p.press('down'); p.press('click'); await until(() => ctl.currentView === 'ideas')
    p.press('click'); await until(() => ctl.isRecording)
    p.feedAudio(pcm())
    p.press('double'); await wait(30)
    p.press('double'); await until(() => !ctl.isRecording)
    await wait(50)
    expect(env.db.get<{ n: number }>('SELECT COUNT(*) n FROM threads')!.n).toBe(0)
  })
})

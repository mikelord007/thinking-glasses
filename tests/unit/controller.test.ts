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
    expect(p.state.screen?.list).toEqual(['Journal', 'Ideas', 'Quick capture (Inbox)'])
    p.press('double')
    await wait(20)
    expect(exits()).toBe(1)
  })

  it('records a journal entry: visible indicator before the mic opens, tap stops and saves', async () => {
    const { p, ctl, pcm, env } = await setup()
    env.transcriber.queue.push('A quiet evening.')
    p.press('click') // Journal
    await until(() => p.state.screen?.header.startsWith('Journal') ?? false)
    p.press('click') // Just listen
    await until(() => ctl.isRecording && p.state.micOn)
    expect(p.state.screen?.body).toMatch(/REC/)
    expect(p.state.screen?.header).toMatch(/^Journal - /)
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

  it('demo: names a new idea by voice, adds a thought, and shows a recap that is not a decision', async () => {
    const { p, ctl, env } = await setup({ demo: true })
    p.press('down'); p.press('click') // Ideas
    await until(() => ctl.currentView === 'ideas')
    p.press('click') // + New idea
    await until(() => ctl.isRecording)
    p.press('click')
    await until(() => ctl.currentView === 'thread')
    expect(p.state.screen?.header).toBe('Workshop assistant')
    p.press('click') // Add a thought
    await until(() => ctl.isRecording)
    p.press('click')
    await until(() => ctl.currentView === 'saved')
    await env.worker.drain()
    await until(() => /Saved to simulated Notion/.test(p.state.screen?.body ?? ''), 4000)
    p.press('click') // Done
    await until(() => ctl.currentView === 'thread')
    p.press('down'); p.press('click') // Where did I leave off?
    await until(() => ctl.currentView === 'resume')
    expect(p.state.screen?.body).toMatch(/Decided: \(nothing decided yet\)/)
    expect(p.state.screen?.body).toMatch(/Latest: Problem/)
  })
})

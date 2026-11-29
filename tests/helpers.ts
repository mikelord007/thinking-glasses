import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig } from '../src/server/config.js'
import { AppContext, type Providers } from '../src/server/context.js'
import { Db } from '../src/server/db/db.js'
import { createApp } from '../src/server/app.js'
import { Services } from '../src/server/services.js'
import { Worker } from '../src/server/jobs/queue.js'
import type { Transcriber } from '../src/server/stt/stt.js'
import type { NotionApi } from '../src/server/notion/api.js'
import { SimulatedNotionApi } from '../src/server/notion/sim.js'

/** Transcriber fixture: returns queued scripted texts in order (deterministic CI input, not a microphone test). */
export class QueueTranscriber implements Transcriber {
  readonly name = 'test fixture transcriber'
  readonly available = true
  queue: (string | Error)[] = []
  calls = 0
  async transcribe() {
    this.calls++
    const next = this.queue.shift()
    if (next === undefined) throw new Error('no fixture transcript queued')
    if (next instanceof Error) throw next
    return { text: next, provider: this.name }
  }
}

export function makeEnv(opts: { providers?: Partial<Providers>; notion?: 'sim' | 'none' } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-'))
  const cfg = loadConfig({ dataDir, encryptionKey: 'test-key-not-secret', anthropicApiKey: null, sttApiKey: null, staticDir: null, workerEnabled: false, notionInternalToken: null, notionClientId: null, googleClientId: null })
  const db = new Db(':memory:')
  const transcriber = new QueueTranscriber()
  const ctx = new AppContext(db, cfg, { transcriber, ...opts.providers })
  const sims = new Map<string, SimulatedNotionApi>()
  if (opts.notion === 'sim') {
    ctx.notionOverride = (userId: string): NotionApi => {
      let s = sims.get(userId)
      if (!s) { s = ctx.simulatedNotion(userId); sims.set(userId, s) }
      return s
    }
  }
  const svc = new Services(ctx)
  const app = createApp(ctx, svc)
  const worker = new Worker(ctx.queue, {
    'capture.transcribe': (j, p) => svc.jobTranscribe(j, p),
    'journal.process': (j, p) => svc.jobJournal(j, p),
    'thread.update': (j, p) => svc.jobThreadUpdate(j, p),
    'notion.capture': (j, p) => svc.jobNotion(j, p),
    'notion.thread': (j, p) => svc.jobNotion(j, p),
    'research.run': (j, p) => svc.jobResearch(j, p),
  })

  async function call<T = unknown>(method: string, url: string, token?: string, body?: unknown): Promise<{ status: number; json: T }> {
    const headers: Record<string, string> = {}
    if (token) headers.Authorization = `Bearer ${token}`
    let payload: BodyInit | undefined
    if (body instanceof Uint8Array) { payload = body as unknown as BodyInit; headers['Content-Type'] = 'application/octet-stream' } else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json' }
    const res = await app.request(url, { method, headers, body: payload })
    return { status: res.status, json: await res.json() as T }
  }

  async function register(tz = 'Asia/Kolkata') {
    const r = await call<{ token: string; userId: string }>('POST', '/api/auth/register', undefined, { timeZone: tz })
    const userId = r.json.userId
    if (opts.notion === 'sim') {
      db.run(`INSERT INTO notion_connections (user_id, mode, status, created_at, updated_at) VALUES (?, 'simulated', 'connected', ?, ?)`, [userId, new Date().toISOString(), new Date().toISOString()])
    }
    return { token: r.json.token, userId }
  }

  /** Simulate a full glasses recording: start, upload PCM chunks, finish. */
  async function record(token: string, destination: unknown, opts2: { tz?: string; chunks?: number } = {}) {
    const start = await call<{ recordingId: string }>('POST', '/api/recordings', token, {
      destination, timeZone: opts2.tz ?? 'Asia/Kolkata', inputSource: 'glasses', clientRecordingId: `c-${Math.random()}`,
    })
    if (start.status !== 200) throw new Error(`start failed ${start.status} ${JSON.stringify(start.json)}`)
    const id = start.json.recordingId
    for (let i = 0; i < (opts2.chunks ?? 3); i++) {
      const pcm = new Uint8Array(3200)
      for (let k = 0; k < pcm.length; k += 2) { const v = Math.round(Math.sin(k / 10) * 4000); pcm[k] = v & 0xff; pcm[k + 1] = (v >> 8) & 0xff }
      const r = await call('PUT', `/api/recordings/${id}/chunks/${i}`, token, pcm)
      if (r.status !== 200) throw new Error(`chunk failed ${r.status}`)
    }
    const fin = await call<{ captureId: string | null; threadId?: string; status: string }>('POST', `/api/recordings/${id}/finish`, token)
    return { recordingId: id, ...fin.json }
  }

  return { ctx, svc, app, worker, db, cfg, transcriber, call, register, record, sims }
}

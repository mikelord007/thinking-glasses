import { localDateOf, safeTimeZone, zonedMidnight } from '../shared/time.js'
import type { AppContext } from './context.js'
import { newId, nowIso } from './db/db.js'
import type { Services } from './services.js'

/**
 * Demo mode: fictional data, simulated clock, simulated Notion, simulated calendar,
 * scripted transcripts and rule-based "Demo AI". Every surface labels these as simulated.
 */
export const DEMO_SCRIPT = {
  title: 'Workshop assistant',
  idea: [
    "Problem: during workshops I can't watch the chat and teach at the same time. Students get stuck and I don't notice for ten minutes. Maybe alert the teacher every time someone says they are stuck.",
    "Thinking more about it, a lot of chat messages are the same question asked by different people. I've decided to group repeated chat issues before showing anything. When should an alert actually interrupt me?",
    "Okay, let's go with grouping similar reports, and add a cooldown after each alert so I'm not interrupted twice in a row.",
  ],
  journal: "Long day. Um, the workshop at eleven went okay I think, but I ran over time and I'm a bit annoyed at myself. Lunch with Anu got moved, so that didn't happen. I'm tired and I don't really want to think about tomorrow yet.",
  generic: 'Another thought for this idea: keep it simple enough to set up in two minutes.',
}

export const DEMO_TIMES = { morning: [9, 5], afternoon: [14, 10], evening: [20, 30], night: [21, 15] } as const
export type DemoTime = keyof typeof DEMO_TIMES

export function createDemoUser(ctx: AppContext, tz: string): string {
  const id = newId('usr')
  const zone = safeTimeZone(tz)
  const today = localDateOf(new Date(), zone)
  const simulated = new Date(zonedMidnight(today, zone).getTime() + (DEMO_TIMES.morning[0] * 60 + DEMO_TIMES.morning[1]) * 60_000).toISOString()
  const now = nowIso()
  ctx.db.tx(() => {
    ctx.db.run(`INSERT INTO users (id, mode, display_name, time_zone, simulated_now, onboarding_done, created_at) VALUES (?, 'demo', 'Demo user', ?, ?, 1, ?)`, [id, zone, simulated, now])
    ctx.db.run(`INSERT INTO notion_connections (user_id, mode, workspace_name, status, created_at, updated_at) VALUES (?, 'simulated', 'Simulated workspace (demo)', 'connected', ?, ?)`, [id, now, now])
  })
  return id
}

export function setDemoTime(ctx: AppContext, userId: string, when: DemoTime) {
  const u = ctx.user(userId)
  if (u.mode !== 'demo') throw new Error('Demo only')
  const day = localDateOf(u.simulated_now ?? new Date(), u.time_zone)
  const [h, m] = DEMO_TIMES[when]
  const t = new Date(zonedMidnight(day, u.time_zone).getTime() + (h * 60 + m) * 60_000).toISOString()
  ctx.db.run('UPDATE users SET simulated_now = ? WHERE id = ?', [t, userId])
}

/** Server-chosen scripted line for a demo recording, based on where it is filed. */
export function demoLineFor(ctx: AppContext, userId: string, dest: { kind: string; threadId?: string }): string {
  if (dest.kind === 'journal') return DEMO_SCRIPT.journal
  if (dest.kind === 'new-thread') return DEMO_SCRIPT.idea[0]
  if (dest.kind === 'thread' && dest.threadId) {
    const t = ctx.db.get<{ title: string }>('SELECT title FROM threads WHERE id = ? AND user_id = ?', [dest.threadId, userId])
    if (t?.title === DEMO_SCRIPT.title) {
      const n = ctx.db.get<{ n: number }>('SELECT COUNT(*) n FROM captures WHERE thread_id = ?', [dest.threadId])!.n
      return DEMO_SCRIPT.idea[Math.min(n, DEMO_SCRIPT.idea.length - 1)]
    }
  }
  return DEMO_SCRIPT.generic
}

/** The scripted story has a fixed name for its idea; anything else said in demo mode is named by the rule-based fallback. */
export function demoIdeaTitle(transcript: string): string | null {
  return transcript.trim() === DEMO_SCRIPT.idea[0] ? DEMO_SCRIPT.title : null
}

/** Runs one step of the scripted story through the same service calls the glasses use. */
export async function runDemoStep(ctx: AppContext, svc: Services, userId: string, step: string): Promise<{ threadId?: string; captureId?: string; suggestionId?: string }> {
  const u = ctx.user(userId)
  if (u.mode !== 'demo') throw new Error('Demo only')
  const thread = ctx.db.get<{ id: string }>('SELECT id FROM threads WHERE user_id = ? AND title = ?', [userId, DEMO_SCRIPT.title])
  const record = async (destination: Parameters<Services['startRecording']>[1]['destination']) => {
    const { recordingId } = svc.startRecording(userId, { destination, timeZone: u.time_zone, inputSource: 'scripted-demo', clientRecordingId: newId('demo') })
    return svc.finishRecording(userId, recordingId)
  }
  switch (step) {
    case 'morning': {
      setDemoTime(ctx, userId, 'morning')
      // The first thought starts the idea; the scripted story then names it (see demoIdeaTitle).
      const r = await record(thread ? { kind: 'thread', threadId: thread.id } : { kind: 'new-thread' })
      return { threadId: thread?.id ?? r.threadId ?? undefined, captureId: r.captureId ?? undefined }
    }
    case 'afternoon': {
      if (!thread) throw new Error('Run the morning step first')
      setDemoTime(ctx, userId, 'afternoon')
      const r = await record({ kind: 'thread', threadId: thread.id })
      return { threadId: thread.id, captureId: r.captureId ?? undefined }
    }
    case 'evening':
      if (!thread) throw new Error('Run the morning step first')
      setDemoTime(ctx, userId, 'evening')
      return { threadId: thread.id }
    case 'challenge': {
      if (!thread) throw new Error('Run the morning step first')
      const s = await svc.partner(userId, thread.id, 'challenge', null)
      return { threadId: thread.id, suggestionId: s.id }
    }
    case 'journal': {
      setDemoTime(ctx, userId, 'night')
      const r = await record({ kind: 'journal', mode: 'listen' })
      return { captureId: r.captureId ?? undefined }
    }
    default: throw new Error('Unknown demo step')
  }
}

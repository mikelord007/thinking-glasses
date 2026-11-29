import { type Db, newId, nowIso } from '../db/db.js'
import { errMsg, log } from '../security/log.js'

export type JobKind =
  | 'capture.transcribe'
  | 'journal.process'
  | 'thread.update'
  | 'notion.capture'
  | 'notion.thread'
  | 'notion.journalDay'
  | 'research.run'

export interface JobRow {
  id: string; user_id: string; kind: JobKind; payload: string; idempotency_key: string; serial_key: string | null
  status: 'queued' | 'running' | 'done' | 'failed'; attempts: number; max_attempts: number; run_after: string
  locked_until: string | null; last_error: string | null; created_at: string; updated_at: string
}

/** Thrown by handlers to ask for a later retry without counting as a failure (e.g. waiting on another job). */
export class RetryLater extends Error { constructor(readonly delayMs: number, msg = 'retry later') { super(msg) } }
/** Thrown by handlers for errors that will not succeed on retry without user action. */
export class PermanentJobError extends Error {}

export interface EnqueueOpts { serialKey?: string; delayMs?: number; maxAttempts?: number; replaceDone?: boolean }

/**
 * Durable job queue on SQLite. Jobs are idempotent by key: enqueueing an existing key is a no-op
 * unless the previous job finished (then it is re-armed, e.g. "re-sync this thread").
 * `serial_key` serializes jobs that touch the same resource (one running at a time).
 */
export class JobQueue {
  constructor(private db: Db) {}

  enqueue(userId: string, kind: JobKind, payload: Record<string, unknown>, idempotencyKey: string, opts: EnqueueOpts = {}): string {
    const now = nowIso()
    const runAfter = new Date(Date.now() + (opts.delayMs ?? 0)).toISOString()
    const existing = this.db.get<JobRow>('SELECT * FROM jobs WHERE idempotency_key = ?', [idempotencyKey])
    if (existing) {
      if (existing.status === 'done' || existing.status === 'failed') {
        if (existing.status === 'done' && !opts.replaceDone) return existing.id
        this.db.run(`UPDATE jobs SET status = 'queued', attempts = 0, run_after = ?, last_error = NULL, payload = ?, updated_at = ? WHERE id = ?`,
          [runAfter, JSON.stringify(payload), now, existing.id])
      } else if (existing.status === 'running' && opts.replaceDone) {
        // Ask for one more run after the current one finishes.
        this.db.run(`UPDATE jobs SET payload = ?, updated_at = ?, last_error = 'rerun-requested' WHERE id = ?`, [JSON.stringify(payload), now, existing.id])
      }
      return existing.id
    }
    const id = newId('job')
    this.db.run(`INSERT INTO jobs (id, user_id, kind, payload, idempotency_key, serial_key, status, attempts, max_attempts, run_after, created_at, updated_at)
      VALUES (?,?,?,?,?,?,'queued',0,?,?,?,?)`,
    [id, userId, kind, JSON.stringify(payload), idempotencyKey, opts.serialKey ?? null, opts.maxAttempts ?? 8, runAfter, now, now])
    return id
  }

  /** Atomically claim the next runnable job whose serial key is not already running. */
  claim(leaseMs = 120_000): JobRow | null {
    return this.db.tx(() => {
      const now = nowIso()
      // Recover jobs whose worker died mid-run.
      this.db.run(`UPDATE jobs SET status = 'queued', updated_at = ? WHERE status = 'running' AND locked_until < ?`, [now, now])
      const job = this.db.get<JobRow>(`SELECT * FROM jobs j WHERE status = 'queued' AND run_after <= ?
        AND (serial_key IS NULL OR NOT EXISTS (SELECT 1 FROM jobs r WHERE r.status = 'running' AND r.serial_key = j.serial_key))
        ORDER BY run_after, created_at LIMIT 1`, [now])
      if (!job) return null
      const lease = new Date(Date.now() + leaseMs).toISOString()
      this.db.run(`UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_until = ?, updated_at = ? WHERE id = ?`, [lease, now, job.id])
      return { ...job, status: 'running', attempts: job.attempts + 1 }
    })
  }

  complete(job: JobRow) {
    const cur = this.db.get<JobRow>('SELECT * FROM jobs WHERE id = ?', [job.id])
    if (cur?.last_error === 'rerun-requested') {
      this.db.run(`UPDATE jobs SET status = 'queued', attempts = 0, last_error = NULL, run_after = ?, updated_at = ? WHERE id = ?`, [nowIso(), nowIso(), job.id])
      return
    }
    this.db.run(`UPDATE jobs SET status = 'done', locked_until = NULL, last_error = NULL, updated_at = ? WHERE id = ?`, [nowIso(), job.id])
  }

  fail(job: JobRow, err: unknown): 'retrying' | 'failed' {
    const now = nowIso()
    if (err instanceof RetryLater) {
      this.db.run(`UPDATE jobs SET status = 'queued', attempts = attempts - 1, run_after = ?, locked_until = NULL, updated_at = ? WHERE id = ?`,
        [new Date(Date.now() + err.delayMs).toISOString(), now, job.id])
      return 'retrying'
    }
    const message = errMsg(err)
    const permanent = err instanceof PermanentJobError
    if (!permanent && job.attempts < job.max_attempts) {
      const backoff = Math.min(15 * 60_000, 2000 * 2 ** (job.attempts - 1)) + Math.floor(Math.random() * 500)
      const hinted = (err as { retryAfterMs?: number | null }).retryAfterMs
      this.db.run(`UPDATE jobs SET status = 'queued', run_after = ?, locked_until = NULL, last_error = ?, updated_at = ? WHERE id = ?`,
        [new Date(Date.now() + Math.max(backoff, hinted ?? 0)).toISOString(), message, now, job.id])
      return 'retrying'
    }
    this.db.run(`UPDATE jobs SET status = 'failed', locked_until = NULL, last_error = ?, updated_at = ? WHERE id = ?`, [message, now, job.id])
    log.warn('job failed permanently', { jobId: job.id, kind: job.kind, attempts: job.attempts })
    return 'failed'
  }

  /** User-initiated retry of a failed job (or one waiting on backoff). */
  retryNow(userId: string, jobId: string): boolean {
    const r = this.db.run(`UPDATE jobs SET status = 'queued', attempts = 0, run_after = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status IN ('failed','queued')`,
      [nowIso(), nowIso(), jobId, userId])
    return r.changes > 0
  }

  pendingFor(userId: string): JobRow[] {
    return this.db.all<JobRow>(`SELECT * FROM jobs WHERE user_id = ? AND status != 'done' ORDER BY created_at DESC LIMIT 100`, [userId])
  }
}

export type JobHandler = (job: JobRow, payload: Record<string, string>) => Promise<void>

export class Worker {
  private timer: NodeJS.Timeout | null = null
  private running = 0
  private stopped = false

  constructor(private queue: JobQueue, private handlers: Partial<Record<JobKind, JobHandler>>, private concurrency = 2, private pollMs = 400) {}

  start() {
    this.stopped = false
    const tick = () => {
      if (this.stopped) return
      void this.pump().finally(() => { if (!this.stopped) this.timer = setTimeout(tick, this.pollMs) })
    }
    tick()
  }

  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer) }

  private async pump() {
    const batch: Promise<void>[] = []
    while (this.running < this.concurrency) {
      const job = this.queue.claim()
      if (!job) break
      this.running++
      batch.push(this.runJob(job).finally(() => { this.running-- }))
    }
    await Promise.all(batch)
  }

  async runJob(job: JobRow) {
    const handler = this.handlers[job.kind]
    try {
      if (!handler) throw new PermanentJobError(`No handler for ${job.kind}`)
      await handler(job, JSON.parse(job.payload))
      this.queue.complete(job)
    } catch (e) {
      const outcome = this.queue.fail(job, e)
      if (!(e instanceof RetryLater)) log.warn('job error', { jobId: job.id, kind: job.kind, outcome, error: errMsg(e) })
    }
  }

  /** Test helper: run until no job is runnable now. */
  async drain(maxJobs = 500) {
    for (let i = 0; i < maxJobs; i++) {
      const job = this.queue.claim()
      if (!job) return i
      await this.runJob(job)
    }
    return maxJobs
  }
}

import fs from 'node:fs'
import path from 'node:path'
import type {
  CalendarPromptsDTO, CaptureDTO, Destination, GlanceStatus, JournalDayDTO, RecordingFinishResponse, RecordingStartRequest,
  ResearchDTO, SuggestionDTO, SuggestionStatus, ThreadDetailDTO, ThreadDTO,
} from '../shared/types.js'
import { buildCalendarPrompts, GENERIC_PROMPTS } from '../shared/calendarPrompts.js'
import { buildResumeCard } from '../shared/resume.js'
import { syncLabel } from '../shared/syncLabels.js'
import { formatLocalDateShort, localDateOf, safeTimeZone } from '../shared/time.js'
import { checkJournalClean, guardPartner, guardReflection, guardThreadUpdate } from './ai/guards.js'
import type { AppContext } from './context.js'
import { newId, nowIso, parseJsonArray } from './db/db.js'
import { type JobRow, PermanentJobError, RetryLater } from './jobs/queue.js'
import { NotionAuthError } from './notion/api.js'
import { NotionSync } from './notion/sync.js'
import {
  type CaptureRow, type DecisionRow, type JournalDayRow, type QuestionRow, type ResearchRow, type SuggestionRow, type ThreadRow,
  NotFoundError, ValidationError, captureDto, decisionDto, getCapture, getSync, getThread, questionDto, researchDto, setSync,
  suggestionDto, threadDto,
} from './repo.js'
import { ResearchUnavailableError } from './research/research.js'
import { errMsg, log } from './security/log.js'
import { pcmDurationMs, TranscriptionUnavailableError } from './stt/stt.js'
import { demoLineFor } from './demo.js'

interface RecordingRow {
  id: string; user_id: string; client_recording_id: string; destination_kind: string; thread_id: string | null
  journal_mode: string | null; status: 'recording' | 'finished' | 'cancelled'; input_source: string; time_zone: string
  started_at: string; finished_at: string | null; bytes: number; scripted_transcript: string | null
  responds_to_suggestion_id: string | null; capture_id: string | null
}

const MAX_RECORDING_BYTES = 16000 * 2 * 60 * 20 // 20 minutes of 16 kHz s16le mono
const MAX_CHUNK_BYTES = 256 * 1024

export class Services {
  readonly notion: NotionSync

  constructor(readonly ctx: AppContext) {
    this.notion = new NotionSync(ctx)
  }

  private get db() { return this.ctx.db }

  // =============== threads ===============

  ensureInbox(userId: string): ThreadRow {
    const existing = this.db.get<ThreadRow>('SELECT * FROM threads WHERE user_id = ? AND is_inbox = 1', [userId])
    if (existing) return existing
    const now = this.ctx.now(userId).toISOString()
    const id = newId('thr')
    this.db.run(`INSERT INTO threads (id, user_id, title, is_inbox, created_at, updated_at) VALUES (?,?,?,1,?,?)`, [id, userId, 'Inbox (unsorted)', now, now])
    return getThread(this.db, userId, id)
  }

  createThread(userId: string, title: string): ThreadDTO {
    const clean = title.replace(/\s+/g, ' ').trim().slice(0, 120)
    if (!clean) throw new ValidationError('A thread needs a name')
    const now = this.ctx.now(userId).toISOString()
    const id = newId('thr')
    this.db.run('INSERT INTO threads (id, user_id, title, created_at, updated_at) VALUES (?,?,?,?,?)', [id, userId, clean, now, now])
    this.enqueueNotionThread(userId, id)
    return threadDto(this.db, getThread(this.db, userId, id))
  }

  listThreads(userId: string, includeArchived = false): ThreadDTO[] {
    const rows = this.db.all<ThreadRow>(`SELECT * FROM threads WHERE user_id = ? ${includeArchived ? '' : "AND status = 'active'"}
      ORDER BY is_inbox ASC, COALESCE((SELECT MAX(recorded_at) FROM captures c WHERE c.thread_id = threads.id), updated_at) DESC`, [userId])
    return rows.map(r => threadDto(this.db, r))
  }

  updateThread(userId: string, threadId: string, patch: { title?: string; status?: 'active' | 'archived' }): ThreadDTO {
    const t = getThread(this.db, userId, threadId)
    if (t.is_inbox && patch.title) throw new ValidationError('The inbox cannot be renamed')
    const title = patch.title !== undefined ? patch.title.replace(/\s+/g, ' ').trim().slice(0, 120) : t.title
    if (!title) throw new ValidationError('A thread needs a name')
    this.db.run('UPDATE threads SET title = ?, status = ?, updated_at = ? WHERE id = ?', [title, patch.status ?? t.status, nowIso(), t.id])
    this.enqueueNotionThread(userId, t.id)
    return threadDto(this.db, getThread(this.db, userId, t.id))
  }

  threadDetail(userId: string, threadId: string): ThreadDetailDTO {
    const t = getThread(this.db, userId, threadId)
    const captures = this.db.all<CaptureRow>('SELECT * FROM captures WHERE thread_id = ? AND user_id = ? ORDER BY recorded_at', [t.id, userId]).map(c => captureDto(this.db, c))
    const decisions = this.db.all<DecisionRow>('SELECT * FROM decisions WHERE thread_id = ? ORDER BY created_at', [t.id]).map(decisionDto)
    const openQuestions = this.db.all<QuestionRow>('SELECT * FROM open_questions WHERE thread_id = ? ORDER BY created_at', [t.id]).map(questionDto)
    const suggestions = this.db.all<SuggestionRow>('SELECT * FROM suggestions WHERE thread_id = ? ORDER BY created_at DESC', [t.id]).map(suggestionDto)
    const research = this.db.all<ResearchRow>('SELECT * FROM research WHERE thread_id = ? ORDER BY created_at DESC', [t.id]).map(researchDto)
    const summaryHistory = this.db.all<{ version: number; summary: string; source_capture_ids: string; created_at: string; provider: string }>(
      'SELECT * FROM thread_summary_versions WHERE thread_id = ? ORDER BY version DESC', [t.id])
      .map(v => ({ version: v.version, summary: v.summary, sourceCaptureIds: parseJsonArray(v.source_capture_ids), createdAt: v.created_at, provider: v.provider }))
    return {
      ...threadDto(this.db, t), summary: t.summary, summaryHistory, decisions, openQuestions, suggestions, research, captures,
      resume: buildResumeCard({ title: t.title, decisions, openQuestions, captures, now: this.ctx.now(userId) }),
    }
  }

  // =============== recordings ===============

  private resolveDestination(userId: string, d: Destination): { kind: string; threadId: string | null; journalMode: string | null } {
    switch (d.kind) {
      case 'journal':
        if (d.mode !== 'listen' && d.mode !== 'reflect') throw new ValidationError('Unknown journal mode')
        return { kind: 'journal', threadId: null, journalMode: d.mode }
      case 'thread': {
        const t = getThread(this.db, userId, d.threadId)
        if (t.status !== 'active') throw new ValidationError('That thread is archived; unarchive it first')
        return { kind: 'thread', threadId: t.id, journalMode: null }
      }
      case 'inbox': return { kind: 'thread', threadId: this.ensureInbox(userId).id, journalMode: null }
      case 'thread-title': return { kind: 'thread-title', threadId: null, journalMode: null }
      default: throw new ValidationError('Unknown destination')
    }
  }

  startRecording(userId: string, req: RecordingStartRequest): { recordingId: string; destinationLabel: string } {
    const user = this.ctx.user(userId)
    if (!req.clientRecordingId || req.clientRecordingId.length > 80) throw new ValidationError('clientRecordingId required')
    if (req.scriptedTranscript && user.mode !== 'demo') throw new ValidationError('Scripted transcripts are only allowed in demo mode')
    if (req.inputSource === 'scripted-demo' && user.mode !== 'demo') throw new ValidationError('Scripted input is demo-only')
    const existing = this.db.get<RecordingRow>('SELECT * FROM recordings WHERE user_id = ? AND client_recording_id = ?', [userId, req.clientRecordingId])
    if (existing) return { recordingId: existing.id, destinationLabel: this.destinationLabel(userId, existing) }
    const dest = this.resolveDestination(userId, req.destination)
    if (req.respondsToSuggestionId) {
      const s = this.db.get<SuggestionRow>('SELECT s.* FROM suggestions s JOIN threads t ON t.id = s.thread_id WHERE s.id = ? AND t.user_id = ?', [req.respondsToSuggestionId, userId])
      if (!s || s.thread_id !== dest.threadId) throw new NotFoundError('Suggestion not found in this thread')
    }
    const scripted = req.scriptedTranscript ?? (user.mode === 'demo' ? demoLineFor(this.ctx, userId, { kind: req.destination.kind, threadId: dest.threadId ?? undefined }) : null)
    const id = newId('rec')
    this.db.run(`INSERT INTO recordings (id, user_id, client_recording_id, destination_kind, thread_id, journal_mode, status, input_source, time_zone, started_at, scripted_transcript, responds_to_suggestion_id)
      VALUES (?,?,?,?,?,?,'recording',?,?,?,?,?)`,
    [id, userId, req.clientRecordingId, dest.kind, dest.threadId, dest.journalMode, req.inputSource, safeTimeZone(req.timeZone), this.ctx.now(user).toISOString(), scripted, req.respondsToSuggestionId ?? null])
    fs.mkdirSync(path.join(this.ctx.audioDir, id), { recursive: true })
    const rec = this.db.get<RecordingRow>('SELECT * FROM recordings WHERE id = ?', [id])!
    return { recordingId: id, destinationLabel: this.destinationLabel(userId, rec) }
  }

  private destinationLabel(userId: string, r: RecordingRow): string {
    if (r.destination_kind === 'journal') return `Journal - ${formatLocalDateShort(localDateOf(r.started_at, r.time_zone))}`
    if (r.destination_kind === 'thread-title') return 'Naming a new idea'
    return r.thread_id ? getThread(this.db, userId, r.thread_id).title : 'Inbox'
  }

  private getRecording(userId: string, id: string): RecordingRow {
    const r = this.db.get<RecordingRow>('SELECT * FROM recordings WHERE id = ? AND user_id = ?', [id, userId])
    if (!r) throw new NotFoundError('Recording not found')
    return r
  }

  appendChunk(userId: string, recordingId: string, seq: number, data: Buffer): { bytes: number } {
    const r = this.getRecording(userId, recordingId)
    if (r.status !== 'recording') throw new ValidationError(`Recording is ${r.status}`)
    if (!Number.isInteger(seq) || seq < 0 || seq > 100000) throw new ValidationError('bad seq')
    if (data.length > MAX_CHUNK_BYTES || data.length % 2 !== 0) throw new ValidationError('bad chunk')
    if (r.bytes + data.length > MAX_RECORDING_BYTES) throw new ValidationError('Recording too long')
    fs.writeFileSync(path.join(this.ctx.audioDir, r.id, `${String(seq).padStart(6, '0')}.pcm`), data)
    // Idempotent: re-sending the same seq replaces it.
    this.db.tx(() => {
      this.db.run('INSERT OR REPLACE INTO recording_chunks (recording_id, seq, bytes) VALUES (?,?,?)', [r.id, seq, data.length])
      this.db.run('UPDATE recordings SET bytes = (SELECT COALESCE(SUM(bytes),0) FROM recording_chunks WHERE recording_id = ?), last_chunk_at = ? WHERE id = ?', [r.id, nowIso(), r.id])
    })
    return { bytes: this.getRecording(userId, r.id).bytes }
  }

  /**
   * Recordings whose client vanished mid-capture (app killed, phone died) still have their streamed
   * chunks on the server. After `idleMs` without new audio they are saved as captures, marked recovered.
   */
  async recoverStaleRecordings(idleMs = 5 * 60_000): Promise<number> {
    const cutoff = new Date(Date.now() - idleMs).toISOString()
    const stale = this.db.all<RecordingRow>("SELECT * FROM recordings WHERE status = 'recording' AND bytes > 0 AND last_chunk_at < ?", [cutoff])
    for (const r of stale) {
      try {
        this.db.run('UPDATE recordings SET recovered = 1 WHERE id = ?', [r.id])
        await this.finishRecording(r.user_id, r.id)
        log.info('recovered interrupted recording', { recordingId: r.id })
      } catch (e) { log.warn('recovery failed', { recordingId: r.id, error: errMsg(e) }) }
    }
    return stale.length
  }

  cancelRecording(userId: string, recordingId: string) {
    const r = this.getRecording(userId, recordingId)
    if (r.status === 'finished') throw new ValidationError('Already saved; delete the capture instead')
    this.db.run("UPDATE recordings SET status = 'cancelled', finished_at = ? WHERE id = ?", [nowIso(), r.id])
    fs.rmSync(path.join(this.ctx.audioDir, r.id), { recursive: true, force: true })
    this.db.run('DELETE FROM recording_chunks WHERE recording_id = ?', [r.id])
  }

  /** Persist the capture first; transcription, AI and Notion all happen afterwards in durable jobs. */
  async finishRecording(userId: string, recordingId: string): Promise<RecordingFinishResponse> {
    const r = this.getRecording(userId, recordingId)
    if (r.status === 'cancelled') return { captureId: null, status: 'cancelled' }
    if (r.status === 'finished') {
      return { captureId: r.capture_id, threadId: r.destination_kind === 'thread-title' ? r.thread_id : undefined, status: r.capture_id || r.thread_id ? 'saved' : 'empty' }
    }
    const chunks = this.db.all<{ seq: number }>('SELECT seq FROM recording_chunks WHERE recording_id = ? ORDER BY seq', [r.id])
    const dir = path.join(this.ctx.audioDir, r.id)
    const pcm = Buffer.concat(chunks.map(c => fs.readFileSync(path.join(dir, `${String(c.seq).padStart(6, '0')}.pcm`))))
    if (pcm.length === 0 && !r.scripted_transcript) {
      this.db.run("UPDATE recordings SET status = 'finished', finished_at = ? WHERE id = ?", [nowIso(), r.id])
      fs.rmSync(dir, { recursive: true, force: true })
      return { captureId: null, status: 'empty' }
    }
    if (r.destination_kind === 'thread-title') return this.finishTitleRecording(userId, r, pcm)

    const user = this.ctx.user(userId)
    const captureId = newId('cap')
    const audioPath = path.join(this.ctx.audioDir, `${captureId}.pcm`)
    fs.writeFileSync(audioPath, pcm)
    const durationMs = r.scripted_transcript && pcm.length === 0 ? Math.max(4000, r.scripted_transcript.split(/\s+/).length * 380) : pcmDurationMs(pcm.length)
    const localDate = localDateOf(r.started_at, r.time_zone)
    const now = nowIso()
    this.db.tx(() => {
      let dayId: string | null = null
      if (r.destination_kind === 'journal') {
        const day = this.db.get<JournalDayRow>('SELECT * FROM journal_days WHERE user_id = ? AND local_date = ?', [userId, localDate])
        dayId = day?.id ?? newId('day')
        if (!day) this.db.run('INSERT INTO journal_days (id, user_id, local_date, time_zone, created_at, updated_at) VALUES (?,?,?,?,?,?)', [dayId, userId, localDate, r.time_zone, now, now])
        else this.db.run('UPDATE journal_days SET updated_at = ? WHERE id = ?', [now, dayId])
      }
      this.db.run(`INSERT INTO captures (id, user_id, recording_id, kind, thread_id, journal_day_id, journal_mode, recorded_at, local_date, time_zone,
          duration_ms, input_source, audio_path, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [captureId, userId, r.id, r.destination_kind === 'journal' ? 'journal' : 'idea', r.thread_id, dayId, r.journal_mode, r.started_at, localDate,
        r.time_zone, durationMs, r.input_source, audioPath, now, now])
      this.db.run("UPDATE recordings SET status = 'finished', finished_at = ?, capture_id = ? WHERE id = ?", [now, captureId, r.id])
      if (r.thread_id) this.db.run('UPDATE threads SET updated_at = ? WHERE id = ?', [now, r.thread_id])
      if (r.responds_to_suggestion_id) this.db.run('UPDATE suggestions SET response_capture_id = ?, updated_at = ? WHERE id = ?', [captureId, now, r.responds_to_suggestion_id])
      setSync(this.db, userId, 'capture', captureId, 'local', this.ctx.notionTarget(userId))
      this.ctx.queue.enqueue(userId, 'capture.transcribe', { captureId }, `transcribe:${captureId}`)
    })
    fs.rmSync(dir, { recursive: true, force: true })
    log.info('capture saved', { captureId, userId, mode: user.mode, bytes: pcm.length })
    return { captureId, threadId: r.thread_id, status: 'saved' }
  }

  private async finishTitleRecording(userId: string, r: RecordingRow, pcm: Buffer): Promise<RecordingFinishResponse> {
    const { transcriber } = this.ctx.providers(userId)
    let title: string
    try {
      const res = await transcriber.transcribe(pcm, { scripted: r.scripted_transcript })
      title = res.text.replace(/^(call it|name it|it'?s called|title)[:,]?\s*/i, '').replace(/[.!?]+$/, '').trim().slice(0, 80)
    } catch (e) {
      log.warn('title transcription failed', { error: errMsg(e) })
      title = ''
    }
    if (!title) title = `Untitled idea - ${formatLocalDateShort(localDateOf(r.started_at, r.time_zone))}`
    const t = this.createThread(userId, title.charAt(0).toUpperCase() + title.slice(1))
    this.db.run("UPDATE recordings SET status = 'finished', finished_at = ?, thread_id = ? WHERE id = ?", [nowIso(), t.id, r.id])
    fs.rmSync(path.join(this.ctx.audioDir, r.id), { recursive: true, force: true })
    return { captureId: null, threadId: t.id, status: 'saved' }
  }

  // =============== captures ===============

  listCaptures(userId: string, limit = 100): CaptureDTO[] {
    return this.db.all<CaptureRow>('SELECT * FROM captures WHERE user_id = ? ORDER BY recorded_at DESC LIMIT ?', [userId, limit]).map(c => captureDto(this.db, c))
  }

  capture(userId: string, id: string): CaptureDTO { return captureDto(this.db, getCapture(this.db, userId, id)) }

  glance(userId: string, id: string): GlanceStatus {
    const c = getCapture(this.db, userId, id)
    const sync = getSync(this.db, 'capture', c.id)
    let glanceLine: string
    if (c.transcript_status === 'pending') glanceLine = 'Saved - transcribing...'
    else if (c.transcript_status === 'failed') glanceLine = 'Audio saved - transcription failed, retry in app'
    else glanceLine = syncLabel(sync)
    let followUp: string | null = null
    if (c.kind === 'journal' && c.journal_mode === 'reflect') followUp = c.reflection_question
    if (c.kind === 'idea' && c.thread_id && c.transcript_status === 'done') {
      const q = this.db.get<{ text: string }>("SELECT text FROM open_questions WHERE thread_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 1", [c.thread_id])
      followUp = q ? `Explore: ${q.text.replace(/\?$/, '')}?` : null
    }
    return { captureId: c.id, transcriptStatus: c.transcript_status, sync, glanceLine, followUp }
  }

  /** Move a mistakenly filed idea capture to another thread. History on both sides is preserved. */
  moveCapture(userId: string, captureId: string, toThreadId: string): CaptureDTO {
    const c = getCapture(this.db, userId, captureId)
    if (c.kind !== 'idea' || !c.thread_id) throw new ValidationError('Only idea captures can be moved between threads')
    const to = getThread(this.db, userId, toThreadId)
    if (to.id === c.thread_id) return captureDto(this.db, c)
    const from = c.thread_id
    this.db.tx(() => {
      this.db.run('UPDATE captures SET thread_id = ?, moved_from_thread_id = ?, incorporated_version = NULL, updated_at = ? WHERE id = ?', [to.id, from, nowIso(), c.id])
      // Decisions/questions that came only from this capture move with it.
      for (const table of ['decisions', 'open_questions']) {
        const rows = this.db.all<{ id: string; source_capture_ids: string }>(`SELECT id, source_capture_ids FROM ${table} WHERE thread_id = ?`, [from])
        for (const row of rows) {
          const ids = parseJsonArray(row.source_capture_ids)
          if (ids.length === 1 && ids[0] === c.id) this.db.run(`UPDATE ${table} SET thread_id = ? WHERE id = ?`, [to.id, row.id])
        }
      }
    })
    if (c.transcript_status === 'done') this.ctx.queue.enqueue(userId, 'thread.update', { threadId: to.id }, `thread.update:${to.id}`, { serialKey: `thread:${to.id}`, replaceDone: true })
    this.enqueueNotionCapture(userId, c.id)
    this.enqueueNotionThread(userId, from)
    this.enqueueNotionThread(userId, to.id)
    return captureDto(this.db, getCapture(this.db, userId, c.id))
  }

  retryTranscription(userId: string, captureId: string) {
    const c = getCapture(this.db, userId, captureId)
    if (c.transcript_status === 'done') return
    if (!c.audio_path || c.audio_deleted_at || !fs.existsSync(c.audio_path)) throw new ValidationError('No audio is kept for this capture')
    this.db.run("UPDATE captures SET transcript_status = 'pending', transcript_error = NULL WHERE id = ?", [c.id])
    this.ctx.queue.enqueue(userId, 'capture.transcribe', { captureId: c.id }, `transcribe:${c.id}`)
    const job = this.db.get<{ id: string }>('SELECT id FROM jobs WHERE idempotency_key = ?', [`transcribe:${c.id}`])
    if (job) this.ctx.queue.retryNow(userId, job.id)
  }

  /** Manual transcript entry, for when no STT provider is available. Marked as typed. */
  setManualTranscript(userId: string, captureId: string, text: string) {
    const c = getCapture(this.db, userId, captureId)
    if (c.transcript_status === 'done') throw new ValidationError('Transcript already exists')
    const t = text.trim()
    if (!t) throw new ValidationError('Empty transcript')
    this.applyTranscript(userId, c, t, 'typed by user')
  }

  private applyTranscript(userId: string, c: CaptureRow, text: string, provider: string) {
    const user = this.ctx.user(userId)
    this.db.tx(() => {
      this.db.run("UPDATE captures SET transcript = ?, transcript_status = 'done', transcript_error = NULL, transcript_provider = ?, updated_at = ? WHERE id = ?",
        [text, provider, nowIso(), c.id])
      if (c.kind === 'journal') this.ctx.queue.enqueue(userId, 'journal.process', { captureId: c.id }, `journal.process:${c.id}`)
      else if (c.thread_id) this.ctx.queue.enqueue(userId, 'thread.update', { threadId: c.thread_id }, `thread.update:${c.thread_id}`, { serialKey: `thread:${c.thread_id}`, replaceDone: true })
    })
    if (c.audio_path && !user.retain_audio) {
      fs.rmSync(c.audio_path, { force: true })
      this.db.run('UPDATE captures SET audio_deleted_at = ? WHERE id = ?', [nowIso(), c.id])
    }
  }

  // =============== job handlers ===============

  async jobTranscribe(_job: JobRow, p: Record<string, string>) {
    const c = this.db.get<CaptureRow>('SELECT * FROM captures WHERE id = ?', [p.captureId])
    if (!c || c.transcript_status === 'done') return
    const rec = c.recording_id ? this.db.get<RecordingRow>('SELECT * FROM recordings WHERE id = ?', [c.recording_id]) : undefined
    const pcm = c.audio_path && fs.existsSync(c.audio_path) ? fs.readFileSync(c.audio_path) : Buffer.alloc(0)
    const { transcriber } = this.ctx.providers(c.user_id)
    try {
      const res = await transcriber.transcribe(pcm, { scripted: rec?.scripted_transcript })
      if (!res.text.trim()) throw new PermanentJobError('No speech was detected in this recording')
      this.applyTranscript(c.user_id, c, res.text.trim(), res.provider)
    } catch (e) {
      const msg = errMsg(e)
      this.db.run("UPDATE captures SET transcript_status = 'failed', transcript_error = ?, updated_at = ? WHERE id = ?", [msg, nowIso(), c.id])
      if (e instanceof TranscriptionUnavailableError) throw new PermanentJobError(msg)
      throw e
    }
  }

  async jobJournal(_job: JobRow, p: Record<string, string>) {
    const c = this.db.get<CaptureRow>('SELECT * FROM captures WHERE id = ?', [p.captureId])
    if (!c || !c.transcript) return
    const { ai } = this.ctx.providers(c.user_id)
    if (c.cleaned_status !== 'done') {
      try {
        const out = await ai.cleanJournal(c.transcript)
        const v = checkJournalClean(out, c.transcript)
        if (v.ok) {
          this.db.run("UPDATE captures SET cleaned_text = ?, cleaned_status = 'done', title = COALESCE(title, ?), updated_at = ? WHERE id = ?", [v.value.cleaned, v.value.title, nowIso(), c.id])
          if (v.value.title) this.db.run('UPDATE journal_days SET title = COALESCE(title, ?) WHERE id = ?', [v.value.title, c.journal_day_id])
        } else {
          log.warn('journal cleaning rejected by guard', { captureId: c.id, reason: v.reason })
          this.db.run("UPDATE captures SET cleaned_status = 'failed', updated_at = ? WHERE id = ?", [nowIso(), c.id])
        }
      } catch (e) {
        // The transcript is already saved; a cleaning failure never blocks saving.
        log.warn('journal cleaning failed', { captureId: c.id, error: errMsg(e) })
        this.db.run("UPDATE captures SET cleaned_status = 'failed', updated_at = ? WHERE id = ?", [nowIso(), c.id])
      }
    }
    if (c.journal_mode === 'reflect' && !c.reflection_question) {
      try {
        const q = guardReflection(await ai.reflect(c.transcript))
        if (q) this.db.run('UPDATE captures SET reflection_question = ? WHERE id = ?', [q, c.id])
      } catch (e) { log.warn('reflection failed', { captureId: c.id, error: errMsg(e) }) }
    }
    this.enqueueNotionCapture(c.user_id, c.id)
  }

  async jobThreadUpdate(_job: JobRow, p: Record<string, string>) {
    const t = this.db.get<ThreadRow>('SELECT * FROM threads WHERE id = ?', [p.threadId])
    if (!t) return
    const userId = t.user_id
    const fresh = this.db.all<CaptureRow>("SELECT * FROM captures WHERE thread_id = ? AND transcript_status = 'done' AND incorporated_version IS NULL ORDER BY recorded_at", [t.id])
    if (fresh.length === 0) return
    const firstWords = (s: string) => s.split(/\s+/).slice(0, 8).join(' ') + (s.split(/\s+/).length > 8 ? '...' : '')
    if (t.is_inbox) {
      // Inbox items are unsorted: keep their words, no synthesis.
      for (const c of fresh) this.db.run('UPDATE captures SET gist = COALESCE(gist, ?), incorporated_version = 0 WHERE id = ?', [firstWords(c.transcript ?? ''), c.id])
      for (const c of fresh) this.enqueueNotionCapture(userId, c.id)
      return
    }
    const { ai } = this.ctx.providers(userId)
    // Bounded context: the current summary plus a few recent incorporated captures, never the full history.
    const earlier = this.db.all<CaptureRow>("SELECT * FROM captures WHERE thread_id = ? AND transcript_status = 'done' AND incorporated_version IS NOT NULL ORDER BY recorded_at DESC LIMIT 6", [t.id]).reverse()
    const decisions = this.db.all<DecisionRow>('SELECT * FROM decisions WHERE thread_id = ? AND superseded_by_id IS NULL ORDER BY created_at', [t.id])
    const questions = this.db.all<QuestionRow>("SELECT * FROM open_questions WHERE thread_id = ? AND status = 'open' ORDER BY created_at", [t.id])
    const candidates = this.db.all<SuggestionRow>("SELECT * FROM suggestions WHERE thread_id = ? AND status = 'candidate'", [t.id])
    const input = {
      title: t.title, previousSummary: t.summary,
      decisions: decisions.map(d => ({ id: d.id, text: d.text })),
      openQuestions: questions.map(q => ({ id: q.id, text: q.text })),
      candidateSuggestions: candidates.map(s => ({ id: s.id, text: s.text })),
      newCaptures: fresh.slice(0, 10).map(c => ({ id: c.id, recordedAt: c.recorded_at, text: (c.transcript ?? '').slice(0, 12000) })),
      earlierCaptures: earlier.map(c => ({ id: c.id, recordedAt: c.recorded_at, text: (c.transcript ?? '').slice(0, 4000) })),
    }
    this.db.run("UPDATE threads SET summary_status = 'updating' WHERE id = ?", [t.id])
    let out
    try {
      out = guardThreadUpdate(await ai.updateThread(input), input)
    } catch (e) {
      this.db.run("UPDATE threads SET summary_status = 'failed' WHERE id = ?", [t.id])
      // Preserve the user's words in Notion even when analysis fails.
      for (const c of fresh) {
        this.db.run('UPDATE captures SET gist = COALESCE(gist, ?) WHERE id = ?', [firstWords(c.transcript ?? ''), c.id])
        this.enqueueNotionCapture(userId, c.id)
      }
      throw e
    }
    if (out.report.droppedDecisions.length) log.info('guard dropped unsupported decisions', { threadId: t.id, n: out.report.droppedDecisions.length })
    const v = out.value
    const incorporatedIds = input.newCaptures.map(c => c.id)
    const now = nowIso()
    const ok = this.db.tx(() => {
      // Optimistic concurrency: only the writer that read version N may write N+1.
      const upd = this.db.run("UPDATE threads SET summary = ?, summary_version = summary_version + 1, summary_status = 'idle', updated_at = ? WHERE id = ? AND summary_version = ?",
        [v.summary, now, t.id, t.summary_version])
      if (upd.changes === 0) return false
      const version = t.summary_version + 1
      this.db.run('INSERT INTO thread_summary_versions (id, thread_id, version, summary, source_capture_ids, provider, created_at) VALUES (?,?,?,?,?,?,?)',
        [newId('sv'), t.id, version, v.summary, JSON.stringify(v.summarySourceCaptureIds), ai.name, now])
      for (const g of v.gists) this.db.run('UPDATE captures SET gist = ? WHERE id = ?', [g.gist, g.captureId])
      for (const d of v.newDecisions) {
        const id = newId('dec')
        this.db.run('INSERT INTO decisions (id, thread_id, text, origin, source_capture_ids, evidence_quote, created_at) VALUES (?,?,?,?,?,?,?)',
          [id, t.id, d.text, 'user-capture', JSON.stringify([d.sourceCaptureId]), d.evidenceQuote, now])
        if (d.supersedesDecisionId) this.db.run('UPDATE decisions SET superseded_by_id = ?, superseded_at = ? WHERE id = ? AND thread_id = ?', [id, now, d.supersedesDecisionId, t.id])
      }
      for (const q of v.newOpenQuestions) {
        this.db.run('INSERT INTO open_questions (id, thread_id, text, source_capture_ids, created_at) VALUES (?,?,?,?,?)', [newId('q'), t.id, q.text, JSON.stringify([q.sourceCaptureId]), now])
      }
      for (const id of v.resolvedQuestionIds) this.db.run("UPDATE open_questions SET status = 'resolved', resolved_at = ? WHERE id = ? AND thread_id = ?", [now, id, t.id])
      for (const id of incorporatedIds) {
        this.db.run('UPDATE captures SET incorporated_version = ?, gist = COALESCE(gist, ?) WHERE id = ?', [version, firstWords(fresh.find(c => c.id === id)?.transcript ?? ''), id])
      }
      return true
    })
    if (!ok) throw new RetryLater(50, 'thread changed concurrently; recomputing')
    for (const id of incorporatedIds) this.enqueueNotionCapture(userId, id)
    this.enqueueNotionThread(userId, t.id)
    if (fresh.length > incorporatedIds.length) throw new RetryLater(10, 'more captures to incorporate')
  }

  async jobNotion(job: JobRow, p: Record<string, string>) {
    const kind = job.kind === 'notion.thread' ? 'thread' : 'capture'
    const id = kind === 'thread' ? p.threadId : p.captureId
    const userId = job.user_id
    const target = this.ctx.notionTarget(userId)
    if (target === 'none') { setSync(this.db, userId, kind, id, 'local', 'none'); return }
    setSync(this.db, userId, kind, id, 'syncing', target)
    try {
      if (kind === 'thread') await this.notion.syncThreadState(userId, id)
      else {
        const c = this.db.get<CaptureRow>('SELECT * FROM captures WHERE id = ? AND user_id = ?', [id, userId])
        if (!c) return
        if (c.transcript_status !== 'done') { setSync(this.db, userId, kind, id, 'local', target); return }
        if (c.kind === 'journal') await this.notion.syncJournalCapture(userId, id)
        else await this.notion.syncIdeaCapture(userId, id)
      }
      setSync(this.db, userId, kind, id, 'synced', target)
    } catch (e) {
      setSync(this.db, userId, kind, id, 'failed', target, errMsg(e))
      if (e instanceof NotionAuthError) {
        this.db.run("UPDATE notion_connections SET status = 'needs-reauth', last_error = ?, updated_at = ? WHERE user_id = ?", [errMsg(e), nowIso(), userId])
        throw new PermanentJobError(errMsg(e))
      }
      throw e
    }
  }

  enqueueNotionCapture(userId: string, captureId: string) {
    const target = this.ctx.notionTarget(userId)
    if (target === 'none') { setSync(this.db, userId, 'capture', captureId, 'local', 'none'); return }
    setSync(this.db, userId, 'capture', captureId, 'queued', target)
    this.ctx.queue.enqueue(userId, 'notion.capture', { captureId }, `notion.capture:${captureId}`, { serialKey: `notion:${userId}`, replaceDone: true })
  }

  enqueueNotionThread(userId: string, threadId: string) {
    const target = this.ctx.notionTarget(userId)
    if (target === 'none') { setSync(this.db, userId, 'thread', threadId, 'local', 'none'); return }
    setSync(this.db, userId, 'thread', threadId, 'queued', target)
    this.ctx.queue.enqueue(userId, 'notion.thread', { threadId }, `notion.thread:${threadId}`, { serialKey: `notion:${userId}`, replaceDone: true })
  }

  /** After connecting Notion: backfill everything that has not been synced. */
  syncAll(userId: string) {
    for (const c of this.db.all<{ id: string }>("SELECT c.id FROM captures c LEFT JOIN sync_state s ON s.entity_kind = 'capture' AND s.entity_id = c.id WHERE c.user_id = ? AND c.transcript_status = 'done' AND (s.state IS NULL OR s.state != 'synced') ORDER BY c.recorded_at", [userId])) this.enqueueNotionCapture(userId, c.id)
    for (const t of this.db.all<{ id: string }>('SELECT id FROM threads WHERE user_id = ?', [userId])) this.enqueueNotionThread(userId, t.id)
  }

  // =============== thinking partner ===============

  async partner(userId: string, threadId: string, action: 'build' | 'challenge', focus: string | null): Promise<SuggestionDTO> {
    const t = getThread(this.db, userId, threadId)
    if (action !== 'build' && action !== 'challenge') throw new ValidationError('Unknown action')
    const recent = this.db.all<CaptureRow>("SELECT * FROM captures WHERE thread_id = ? AND transcript_status = 'done' ORDER BY recorded_at DESC LIMIT 6", [t.id])
    if (recent.length === 0) throw new ValidationError('Add a thought to this idea first')
    const { ai } = this.ctx.providers(userId)
    const decisions = this.db.all<DecisionRow>('SELECT * FROM decisions WHERE thread_id = ? AND superseded_by_id IS NULL ORDER BY created_at DESC', [t.id])
    const questions = this.db.all<QuestionRow>("SELECT * FROM open_questions WHERE thread_id = ? AND status = 'open'", [t.id])
    const raw = await ai.partner({
      action, title: t.title, summary: t.summary, decisions: decisions.map(d => d.text), openQuestions: questions.map(q => q.text),
      recentCaptures: recent.map(c => ({ id: c.id, recordedAt: c.recorded_at, text: (c.transcript ?? '').slice(0, 6000) })),
      focus: focus?.slice(0, 300) ?? null,
    })
    const out = guardPartner(raw, recent.map(c => c.id))
    const id = newId('sug')
    const now = nowIso()
    this.db.run(`INSERT INTO suggestions (id, thread_id, action, text, detail, status, grounded_in_capture_ids, provider, created_at, updated_at)
      VALUES (?,?,?,?,?,'proposed',?,?,?,?)`, [id, t.id, action, out.text, out.detail, JSON.stringify(out.groundedInCaptureIds), ai.name, now, now])
    this.enqueueNotionThread(userId, t.id)
    return suggestionDto(this.db.get<SuggestionRow>('SELECT * FROM suggestions WHERE id = ?', [id])!)
  }

  private getSuggestion(userId: string, id: string): SuggestionRow {
    const s = this.db.get<SuggestionRow>('SELECT s.* FROM suggestions s JOIN threads t ON t.id = s.thread_id WHERE s.id = ? AND t.user_id = ?', [id, userId])
    if (!s) throw new NotFoundError('Suggestion not found')
    return s
  }

  /** Saving as a candidate keeps it a suggestion. It never becomes a decision implicitly. */
  setSuggestionStatus(userId: string, id: string, status: Exclude<SuggestionStatus, 'adopted'>): SuggestionDTO {
    if (!['proposed', 'candidate', 'rejected', 'dismissed'].includes(status)) throw new ValidationError('Bad status')
    const s = this.getSuggestion(userId, id)
    if (s.status === 'adopted') throw new ValidationError('Already adopted as a decision')
    this.db.run('UPDATE suggestions SET status = ?, updated_at = ? WHERE id = ?', [status, nowIso(), s.id])
    this.enqueueNotionThread(userId, s.thread_id)
    return suggestionDto(this.getSuggestion(userId, id))
  }

  /** Explicit, separately confirmed user action: turn a suggestion into a decision. */
  adoptSuggestion(userId: string, id: string): { suggestion: SuggestionDTO; decisionId: string } {
    const s = this.getSuggestion(userId, id)
    const decisionId = newId('dec')
    const now = nowIso()
    this.db.tx(() => {
      this.db.run('INSERT INTO decisions (id, thread_id, text, origin, source_capture_ids, evidence_quote, created_at) VALUES (?,?,?,?,?,?,?)',
        [decisionId, s.thread_id, s.text, 'promoted-suggestion', s.grounded_in_capture_ids, null, now])
      this.db.run("UPDATE suggestions SET status = 'adopted', updated_at = ? WHERE id = ?", [now, s.id])
    })
    this.enqueueNotionThread(userId, s.thread_id)
    return { suggestion: suggestionDto(this.getSuggestion(userId, id)), decisionId }
  }

  addDecision(userId: string, threadId: string, text: string) {
    const t = getThread(this.db, userId, threadId)
    const clean = text.trim().slice(0, 200)
    if (!clean) throw new ValidationError('Empty decision')
    this.db.run('INSERT INTO decisions (id, thread_id, text, origin, created_at) VALUES (?,?,?,?,?)', [newId('dec'), t.id, clean, 'companion', nowIso()])
    this.enqueueNotionThread(userId, t.id)
  }

  setQuestionStatus(userId: string, questionId: string, status: 'open' | 'resolved') {
    const q = this.db.get<QuestionRow>('SELECT q.* FROM open_questions q JOIN threads t ON t.id = q.thread_id WHERE q.id = ? AND t.user_id = ?', [questionId, userId])
    if (!q) throw new NotFoundError('Question not found')
    this.db.run('UPDATE open_questions SET status = ?, resolved_at = ? WHERE id = ?', [status, status === 'resolved' ? nowIso() : null, q.id])
    this.enqueueNotionThread(userId, q.thread_id)
  }

  // =============== research ===============

  /** Only the question and idea title are sent to the research provider. Journal content never is. */
  startResearch(userId: string, threadId: string, question: string): ResearchDTO {
    const t = getThread(this.db, userId, threadId)
    const q = question.trim().slice(0, 300)
    if (!q) throw new ValidationError('Ask a question to research')
    const { research } = this.ctx.providers(userId)
    const id = newId('res')
    const now = nowIso()
    if (!research.available) {
      this.db.run(`INSERT INTO research (id, thread_id, question, status, provider, error, created_at, updated_at) VALUES (?,?,?,'unavailable','none',?,?,?)`,
        [id, t.id, q, research.unavailableReason, now, now])
    } else {
      this.db.run(`INSERT INTO research (id, thread_id, question, status, provider, created_at, updated_at) VALUES (?,?,?,'queued',?,?,?)`, [id, t.id, q, research.name, now, now])
      this.ctx.queue.enqueue(userId, 'research.run', { researchId: id }, `research:${id}`, { maxAttempts: 3 })
    }
    return researchDto(this.db.get<ResearchRow>('SELECT * FROM research WHERE id = ?', [id])!)
  }

  research(userId: string, id: string): ResearchDTO {
    const r = this.db.get<ResearchRow>('SELECT r.* FROM research r JOIN threads t ON t.id = r.thread_id WHERE r.id = ? AND t.user_id = ?', [id, userId])
    if (!r) throw new NotFoundError('Research not found')
    return researchDto(r)
  }

  async jobResearch(job: JobRow, p: Record<string, string>) {
    const r = this.db.get<ResearchRow>('SELECT * FROM research WHERE id = ?', [p.researchId])
    if (!r || r.status === 'done') return
    const t = this.db.get<ThreadRow>('SELECT * FROM threads WHERE id = ?', [r.thread_id])!
    const { research } = this.ctx.providers(t.user_id)
    this.db.run("UPDATE research SET status = 'running', updated_at = ? WHERE id = ?", [nowIso(), r.id])
    try {
      const out = await research.research(r.question, { threadTitle: t.title })
      this.db.run("UPDATE research SET status = 'done', takeaway = ?, findings = ?, sources = ?, error = NULL, updated_at = ? WHERE id = ?",
        [out.takeaway, JSON.stringify(out.findings), JSON.stringify(out.sources), nowIso(), r.id])
      this.enqueueNotionThread(t.user_id, t.id)
    } catch (e) {
      const unavailable = e instanceof ResearchUnavailableError
      const final = unavailable || job.attempts >= job.max_attempts
      this.db.run('UPDATE research SET status = ?, error = ?, updated_at = ? WHERE id = ?', [unavailable ? 'unavailable' : final ? 'failed' : 'queued', errMsg(e), nowIso(), r.id])
      if (unavailable) throw new PermanentJobError(errMsg(e))
      throw e
    }
  }

  // =============== journal ===============

  journalDays(userId: string): Omit<JournalDayDTO, 'captures' | 'reflectionQuestions'>[] {
    return this.db.all<JournalDayRow>('SELECT * FROM journal_days WHERE user_id = ? ORDER BY local_date DESC LIMIT 120', [userId]).map(d => ({
      localDate: d.local_date, timeZone: d.time_zone, title: d.title, createdAt: d.created_at, updatedAt: d.updated_at,
      captureCount: this.db.get<{ n: number }>('SELECT COUNT(*) n FROM captures WHERE journal_day_id = ?', [d.id])!.n,
      sync: this.daySync(d.id),
    }))
  }

  private daySync(dayId: string) {
    const states = this.db.all<{ id: string }>('SELECT id FROM captures WHERE journal_day_id = ?', [dayId]).map(c => getSync(this.db, 'capture', c.id))
    const order = ['failed', 'syncing', 'queued', 'local', 'synced'] as const
    for (const s of order) { const hit = states.find(x => x.state === s); if (hit) return hit }
    return { state: 'local' as const, target: 'none' as const }
  }

  journalDay(userId: string, localDate: string): JournalDayDTO {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate)) throw new ValidationError('Bad date')
    const d = this.db.get<JournalDayRow>('SELECT * FROM journal_days WHERE user_id = ? AND local_date = ?', [userId, localDate])
    if (!d) throw new NotFoundError('No journal entries on that day')
    const caps = this.db.all<CaptureRow>('SELECT * FROM captures WHERE journal_day_id = ? AND user_id = ? ORDER BY recorded_at', [d.id, userId])
    return {
      localDate: d.local_date, timeZone: d.time_zone, title: d.title, createdAt: d.created_at, updatedAt: d.updated_at,
      captureCount: caps.length, sync: this.daySync(d.id), captures: caps.map(c => captureDto(this.db, c)),
      reflectionQuestions: caps.filter(c => c.reflection_question).map(c => ({ captureId: c.id, question: c.reflection_question! })),
    }
  }

  async calendarPrompts(userId: string, localDate: string, tz: string): Promise<CalendarPromptsDTO> {
    const generic = (): CalendarPromptsDTO['prompts'] => GENERIC_PROMPTS.slice(0, 2).map(text => ({ text, source: 'generic' }))
    const cal = this.ctx.calendar(userId)
    if (!cal) return { localDate, status: 'not-connected', message: null, prompts: generic() }
    try {
      const events = await cal.listEvents(localDate, safeTimeZone(tz))
      return { localDate, status: cal.simulated ? 'simulated' : 'ok', message: cal.simulated ? 'Simulated calendar (demo data)' : null, prompts: buildCalendarPrompts(events, tz) }
    } catch (e) {
      log.warn('calendar unavailable', { userId, error: errMsg(e) })
      return { localDate, status: 'unavailable', message: 'Calendar is unavailable right now. You can still journal.', prompts: generic() }
    }
  }
}

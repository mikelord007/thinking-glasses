import type {
  CaptureDTO, DecisionDTO, OpenQuestionDTO, ResearchDTO, SuggestionDTO, SyncInfo, SyncState, ThreadDTO,
} from '../shared/types.js'
import { type Db, nowIso, parseJsonArray } from './db/db.js'

export class NotFoundError extends Error { constructor(what = 'Not found') { super(what) } }
export class ValidationError extends Error {}

export interface UserRow {
  id: string; mode: 'real' | 'demo'; display_name: string | null; time_zone: string; simulated_now: string | null
  input_source_pref: 'glasses' | 'phone'; retain_audio: number; onboarding_done: number; created_at: string
}
export interface ThreadRow {
  id: string; user_id: string; title: string; status: 'active' | 'archived'; is_inbox: number; summary: string | null
  summary_version: number; summary_status: 'idle' | 'updating' | 'failed'; created_at: string; updated_at: string
}
export interface CaptureRow {
  id: string; user_id: string; recording_id: string | null; kind: 'journal' | 'idea'; thread_id: string | null
  journal_day_id: string | null; journal_mode: 'listen' | 'reflect' | null; recorded_at: string; local_date: string
  time_zone: string; duration_ms: number; input_source: CaptureDTO['inputSource']; transcript: string | null
  transcript_status: CaptureDTO['transcriptStatus']; transcript_error: string | null; transcript_provider: string | null
  cleaned_text: string | null; cleaned_status: CaptureDTO['cleanedStatus']; gist: string | null; title: string | null
  reflection_question: string | null; audio_path: string | null; audio_deleted_at: string | null
  incorporated_version: number | null; moved_from_thread_id: string | null; created_at: string; updated_at: string
}
export interface JournalDayRow { id: string; user_id: string; local_date: string; time_zone: string; title: string | null; created_at: string; updated_at: string }
export interface DecisionRow { id: string; thread_id: string; text: string; origin: DecisionDTO['origin']; source_capture_ids: string; evidence_quote: string | null; created_at: string; superseded_by_id: string | null; superseded_at: string | null }
export interface QuestionRow { id: string; thread_id: string; text: string; status: 'open' | 'resolved'; source_capture_ids: string; created_at: string; resolved_at: string | null }
export interface SuggestionRow { id: string; thread_id: string; action: 'build' | 'challenge'; text: string; detail: string | null; status: SuggestionDTO['status']; grounded_in_capture_ids: string; provider: string; response_capture_id: string | null; created_at: string; updated_at: string }
export interface ResearchRow { id: string; thread_id: string; question: string; status: ResearchDTO['status']; takeaway: string | null; findings: string; sources: string; provider: string; error: string | null; created_at: string; updated_at: string }
export interface SyncRow { user_id: string; entity_kind: string; entity_id: string; state: SyncState; target: SyncInfo['target']; last_error: string | null; synced_at: string | null; attempts: number }

// ---- ownership-checked getters: every read is scoped by user id ----

export function getUser(db: Db, id: string): UserRow {
  const u = db.get<UserRow>('SELECT * FROM users WHERE id = ?', [id])
  if (!u) throw new NotFoundError('User not found')
  return u
}

export function getThread(db: Db, userId: string, threadId: string): ThreadRow {
  const t = db.get<ThreadRow>('SELECT * FROM threads WHERE id = ? AND user_id = ?', [threadId, userId])
  if (!t) throw new NotFoundError('Thread not found')
  return t
}

export function getCapture(db: Db, userId: string, captureId: string): CaptureRow {
  const c = db.get<CaptureRow>('SELECT * FROM captures WHERE id = ? AND user_id = ?', [captureId, userId])
  if (!c) throw new NotFoundError('Capture not found')
  return c
}

export function getSync(db: Db, kind: string, id: string): SyncInfo {
  const r = db.get<SyncRow>('SELECT * FROM sync_state WHERE entity_kind = ? AND entity_id = ?', [kind, id])
  if (!r) return { state: 'local', target: 'none' }
  return { state: r.state, target: r.target, lastError: r.last_error, syncedAt: r.synced_at, attempts: r.attempts }
}

export function setSync(db: Db, userId: string, kind: string, id: string, state: SyncState, target: SyncInfo['target'], err: string | null = null) {
  const now = nowIso()
  db.run(`INSERT INTO sync_state (user_id, entity_kind, entity_id, state, target, last_error, synced_at, attempts, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(entity_kind, entity_id) DO UPDATE SET state = excluded.state, target = excluded.target,
      last_error = excluded.last_error, updated_at = excluded.updated_at,
      synced_at = CASE WHEN excluded.state = 'synced' THEN excluded.synced_at ELSE sync_state.synced_at END,
      attempts = CASE WHEN excluded.state IN ('syncing') THEN sync_state.attempts + 1 WHEN excluded.state = 'synced' THEN 0 ELSE sync_state.attempts END`,
  [userId, kind, id, state, target, err, state === 'synced' ? now : null, state === 'syncing' ? 1 : 0, now])
}

// ---- DTO mappers ----

export function captureDto(db: Db, c: CaptureRow): CaptureDTO {
  const t = c.thread_id ? db.get<{ title: string; is_inbox: number }>('SELECT title, is_inbox FROM threads WHERE id = ?', [c.thread_id]) : undefined
  return {
    id: c.id, kind: c.kind, threadId: c.thread_id, threadTitle: t?.title ?? null, isInbox: !!t?.is_inbox,
    localDate: c.local_date, timeZone: c.time_zone, recordedAt: c.recorded_at, durationMs: c.duration_ms,
    inputSource: c.input_source, journalMode: c.journal_mode, transcript: c.transcript, transcriptStatus: c.transcript_status,
    transcriptError: c.transcript_error, transcriptProvider: c.transcript_provider, cleanedText: c.cleaned_text,
    cleanedStatus: c.cleaned_status, gist: c.gist, title: c.title, audioRetained: !!c.audio_path && !c.audio_deleted_at,
    movedFromThreadId: c.moved_from_thread_id, sync: getSync(db, 'capture', c.id),
  }
}

export function threadDto(db: Db, t: ThreadRow): ThreadDTO {
  const stats = db.get<{ n: number; last: string | null }>('SELECT COUNT(*) n, MAX(recorded_at) last FROM captures WHERE thread_id = ?', [t.id])!
  return {
    id: t.id, title: t.title, status: t.status, isInbox: !!t.is_inbox, createdAt: t.created_at, updatedAt: t.updated_at,
    captureCount: stats.n, lastCaptureAt: stats.last, summaryVersion: t.summary_version, summaryStatus: t.summary_status,
    sync: getSync(db, 'thread', t.id),
  }
}

export const decisionDto = (d: DecisionRow): DecisionDTO => ({
  id: d.id, text: d.text, origin: d.origin, sourceCaptureIds: parseJsonArray(d.source_capture_ids), evidenceQuote: d.evidence_quote,
  createdAt: d.created_at, supersededById: d.superseded_by_id, supersededAt: d.superseded_at,
})
export const questionDto = (q: QuestionRow): OpenQuestionDTO => ({
  id: q.id, text: q.text, status: q.status, sourceCaptureIds: parseJsonArray(q.source_capture_ids), createdAt: q.created_at, resolvedAt: q.resolved_at,
})
export const suggestionDto = (s: SuggestionRow): SuggestionDTO => ({
  id: s.id, action: s.action, text: s.text, detail: s.detail, status: s.status, groundedInCaptureIds: parseJsonArray(s.grounded_in_capture_ids),
  provider: s.provider, createdAt: s.created_at, updatedAt: s.updated_at, responseCaptureId: s.response_capture_id,
})
export const researchDto = (r: ResearchRow): ResearchDTO => ({
  id: r.id, question: r.question, status: r.status, takeaway: r.takeaway, findings: JSON.parse(r.findings), sources: JSON.parse(r.sources),
  provider: r.provider, error: r.error, createdAt: r.created_at,
})

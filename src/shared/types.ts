// Shared domain + API types used by the backend, the glasses controller and the companion.

export type UserMode = 'real' | 'demo'
export type InputSource = 'glasses' | 'phone' | 'scripted-demo'
export type CaptureKind = 'journal' | 'idea'
export type JournalMode = 'listen' | 'reflect'

/** Where a recording is filed. */
export type Destination =
  | { kind: 'journal'; mode: JournalMode }
  | { kind: 'thread'; threadId: string }
  | { kind: 'new-thread' } // first thought of a new idea; the idea is named afterwards from what was said

export type TranscriptStatus = 'pending' | 'done' | 'failed'
export type ProcessStatus = 'pending' | 'done' | 'failed' | 'skipped'

/**
 * Sync state for anything that is written to Notion.
 *  local   – saved durably on the Thinking Glasses server only (no Notion connected)
 *  queued  – a sync job exists and is waiting
 *  syncing – a job is talking to Notion right now
 *  synced  – Notion acknowledged the write
 *  failed  – the last attempt failed; retry is available
 */
export type SyncState = 'local' | 'queued' | 'syncing' | 'synced' | 'failed'

export interface SyncInfo {
  state: SyncState
  target: 'notion' | 'simulated-notion' | 'none'
  lastError?: string | null
  syncedAt?: string | null
  attempts?: number
}

export interface CaptureDTO {
  id: string
  kind: CaptureKind
  threadId: string | null
  threadTitle?: string | null
  localDate: string
  timeZone: string
  recordedAt: string
  durationMs: number
  inputSource: InputSource
  journalMode: JournalMode | null
  transcript: string | null
  transcriptStatus: TranscriptStatus
  transcriptError: string | null
  transcriptProvider: string | null
  cleanedText: string | null
  cleanedStatus: ProcessStatus
  gist: string | null
  title: string | null
  audioRetained: boolean
  movedFromThreadId: string | null
  sync: SyncInfo
}

export type SuggestionStatus = 'proposed' | 'candidate' | 'rejected' | 'dismissed' | 'adopted'
export type PartnerAction = 'build' | 'challenge'

export interface DecisionDTO {
  id: string
  text: string
  origin: 'user-capture' | 'promoted-suggestion' | 'companion'
  sourceCaptureIds: string[]
  evidenceQuote: string | null
  createdAt: string
  supersededById: string | null
  supersededAt: string | null
}

export interface OpenQuestionDTO {
  id: string
  text: string
  status: 'open' | 'resolved'
  sourceCaptureIds: string[]
  createdAt: string
  resolvedAt: string | null
}

export interface SuggestionDTO {
  id: string
  action: PartnerAction
  text: string
  detail: string | null
  status: SuggestionStatus
  groundedInCaptureIds: string[]
  provider: string
  createdAt: string
  updatedAt: string
  responseCaptureId: string | null
}

export interface ResearchSource { url: string; title: string | null }
export interface ResearchFinding {
  statement: string
  kind: 'evidence' | 'inference' | 'uncertainty'
  sourceUrls: string[]
}
export interface ResearchDTO {
  id: string
  question: string
  status: 'queued' | 'running' | 'done' | 'unavailable' | 'failed'
  takeaway: string | null
  findings: ResearchFinding[]
  sources: ResearchSource[]
  provider: string
  error: string | null
  createdAt: string
}

export interface SummaryVersionDTO {
  version: number
  summary: string
  sourceCaptureIds: string[]
  createdAt: string
  provider: string
}

export interface ResumeCard {
  title: string
  decided: string | null
  open: string | null
  latest: string | null
  /** e.g. "3 captures · last 2 days ago" */
  meta: string
}

export interface ThreadDTO {
  id: string
  title: string
  status: 'active' | 'archived'
  createdAt: string
  updatedAt: string
  captureCount: number
  lastCaptureAt: string | null
  summaryVersion: number
  summaryStatus: 'idle' | 'updating' | 'failed'
  sync: SyncInfo
}

export interface ThreadDetailDTO extends ThreadDTO {
  summary: string | null
  summaryHistory: SummaryVersionDTO[]
  decisions: DecisionDTO[]
  openQuestions: OpenQuestionDTO[]
  suggestions: SuggestionDTO[]
  research: ResearchDTO[]
  captures: CaptureDTO[]
  resume: ResumeCard
}

export interface JournalDayDTO {
  localDate: string
  timeZone: string
  title: string | null
  captureCount: number
  createdAt: string
  updatedAt: string
  sync: SyncInfo
  captures: CaptureDTO[]
  reflectionQuestions: { captureId: string; question: string }[]
}

/** `short` is a one-to-three word label for the glasses (calendar prompts only). */
export interface CalendarPrompt { text: string; source: 'calendar' | 'generic'; eventId?: string; short?: string }
export interface CalendarPromptsDTO {
  localDate: string
  status: 'not-connected' | 'ok' | 'unavailable' | 'simulated'
  message: string | null
  prompts: CalendarPrompt[]
}

export interface IntegrationStatus {
  configured: boolean
  connected: boolean
  mode: 'live' | 'simulated' | 'unavailable'
  label: string
  detail?: string | null
}

export interface MeDTO {
  userId: string
  mode: UserMode
  displayName: string | null
  timeZone: string
  simulatedNow: string | null
  inputSourcePreference: 'glasses' | 'phone'
  retainAudio: boolean
  onboardingDone: boolean
  integrations: {
    notion: IntegrationStatus & { journalDatabaseUrl?: string | null; ideasDatabaseUrl?: string | null; workspaceName?: string | null }
    calendar: IntegrationStatus
    ai: IntegrationStatus
    transcription: IntegrationStatus
    research: IntegrationStatus
  }
  pendingSync: number
  failedSync: number
}

export interface RecordingStartRequest {
  destination: Destination
  timeZone: string
  inputSource: InputSource
  clientRecordingId: string
  respondsToSuggestionId?: string | null
  /** Demo mode only: the line this simulated recording "says". Rejected for real users. */
  scriptedTranscript?: string | null
}

export interface RecordingFinishResponse {
  captureId: string | null
  threadId?: string | null
  status: 'saved' | 'cancelled' | 'empty'
}

export interface SyncJobDTO {
  id: string
  kind: string
  label: string
  status: 'queued' | 'running' | 'done' | 'failed'
  attempts: number
  lastError: string | null
  updatedAt: string
  runAfter: string
}

export interface GlanceStatus {
  captureId: string
  transcriptStatus: TranscriptStatus
  sync: SyncInfo
  glanceLine: string
  followUp: string | null
  /** Current title of the idea this capture belongs to (it changes once a new idea is named). */
  threadTitle: string | null
}

import type {
  CalendarPromptsDTO, CaptureDTO, GlanceStatus, JournalDayDTO, MeDTO, RecordingFinishResponse, RecordingStartRequest,
  ResearchDTO, SuggestionDTO, SyncJobDTO, ThreadDetailDTO, ThreadDTO,
} from '../shared/types'

// The backend origin. In the packaged .ehpk it is baked in at build time (and whitelisted in app.json);
// when the companion is served by the backend itself it is same-origin.
export const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') ?? ''

const TOKEN_KEY = 'tg.token'

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export type TokenStore = { get(): Promise<string | null>; set(v: string | null): Promise<void> }

/** Default token storage: WebView localStorage (persists across backgrounding per Even Hub docs). */
export const localTokenStore: TokenStore = {
  async get() { try { return localStorage.getItem(TOKEN_KEY) } catch { return null } },
  async set(v) { try { if (v) localStorage.setItem(TOKEN_KEY, v); else localStorage.removeItem(TOKEN_KEY) } catch { /* storage unavailable */ } },
}

export class Api {
  private token: string | null = null
  private listeners = new Set<() => void>()

  constructor(private store: TokenStore = localTokenStore, private base = API_BASE, private fetchImpl: typeof fetch = (...a) => fetch(...a)) {}

  async init(): Promise<boolean> { this.token = await this.store.get(); return !!this.token }
  get signedIn() { return !!this.token }
  onAuthChange(cb: () => void) { this.listeners.add(cb); return () => this.listeners.delete(cb) }
  async setToken(t: string | null) { this.token = t; await this.store.set(t); this.listeners.forEach(l => l()) }

  async req<T>(method: string, path: string, body?: unknown, opts: { raw?: BodyInit; timeoutMs?: number } = {}): Promise<T> {
    const headers: Record<string, string> = {}
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    let payload: BodyInit | undefined = opts.raw
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body) }
    if (opts.raw) headers['Content-Type'] = 'application/octet-stream'
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 30000)
    let res: Response
    try {
      res = await this.fetchImpl(`${this.base}${path}`, { method, headers, body: payload, signal: ctl.signal })
    } catch {
      throw new ApiError("Can't reach the Thinking Glasses server", 0)
    } finally { clearTimeout(timer) }
    const json = await res.json().catch(() => ({}))
    if (res.status === 401 && this.token) await this.setToken(null)
    if (!res.ok) throw new ApiError((json as { error?: string }).error ?? `Request failed (${res.status})`, res.status)
    return json as T
  }

  // auth
  async register(timeZone: string) { const r = await this.req<{ token: string }>('POST', '/api/auth/register', { timeZone, label: 'Even app' }); await this.setToken(r.token) }
  async startDemo(timeZone: string) { const r = await this.req<{ token: string }>('POST', '/api/demo/start', { timeZone }); await this.setToken(r.token) }
  async pair(code: string) { const r = await this.req<{ token: string }>('POST', '/api/auth/pair', { code }); await this.setToken(r.token) }
  pairCode() { return this.req<{ code: string; expiresInSeconds: number }>('POST', '/api/auth/pair-code') }
  async logout() { await this.req('POST', '/api/auth/logout').catch(() => undefined); await this.setToken(null) }
  me() { return this.req<MeDTO>('GET', '/api/me') }
  updateMe(p: Partial<{ timeZone: string; inputSourcePreference: 'glasses' | 'phone'; retainAudio: boolean; onboardingDone: boolean; displayName: string }>) { return this.req<MeDTO>('PATCH', '/api/me', p) }

  // threads
  threads(archived = false) { return this.req<ThreadDTO[]>('GET', `/api/threads${archived ? '?archived=1' : ''}`) }
  thread(id: string) { return this.req<ThreadDetailDTO>('GET', `/api/threads/${id}`) }
  createThread(title: string) { return this.req<ThreadDTO>('POST', '/api/threads', { title }) }
  updateThread(id: string, p: { title?: string; status?: 'active' | 'archived' }) { return this.req<ThreadDTO>('PATCH', `/api/threads/${id}`, p) }
  partner(id: string, action: 'build' | 'challenge', focus?: string) { return this.req<SuggestionDTO>('POST', `/api/threads/${id}/partner`, { action, focus }, { timeoutMs: 120000 }) }
  setSuggestion(id: string, status: 'proposed' | 'candidate' | 'rejected' | 'dismissed') { return this.req<SuggestionDTO>('PATCH', `/api/suggestions/${id}`, { status }) }
  adoptSuggestion(id: string) { return this.req('POST', `/api/suggestions/${id}/adopt`) }
  addDecision(threadId: string, text: string) { return this.req('POST', `/api/threads/${threadId}/decisions`, { text }) }
  setQuestion(id: string, status: 'open' | 'resolved') { return this.req('PATCH', `/api/questions/${id}`, { status }) }
  research(threadId: string, question: string) { return this.req<ResearchDTO>('POST', `/api/threads/${threadId}/research`, { question }) }
  researchStatus(id: string) { return this.req<ResearchDTO>('GET', `/api/research/${id}`) }

  // recordings
  startRecording(r: RecordingStartRequest) { return this.req<{ recordingId: string; destinationLabel: string }>('POST', '/api/recordings', r) }
  uploadChunk(id: string, seq: number, pcm: Uint8Array) { return this.req('PUT', `/api/recordings/${id}/chunks/${seq}`, undefined, { raw: pcm as unknown as BodyInit }) }
  finishRecording(id: string) { return this.req<RecordingFinishResponse>('POST', `/api/recordings/${id}/finish`, undefined, { timeoutMs: 60000 }) }
  cancelRecording(id: string) { return this.req('POST', `/api/recordings/${id}/cancel`) }

  // captures
  captures() { return this.req<CaptureDTO[]>('GET', '/api/captures') }
  capture(id: string) { return this.req<CaptureDTO>('GET', `/api/captures/${id}`) }
  glance(id: string) { return this.req<GlanceStatus>('GET', `/api/captures/${id}/glance`) }
  moveCapture(id: string, threadId: string) { return this.req<CaptureDTO>('POST', `/api/captures/${id}/move`, { threadId }) }
  retryTranscription(id: string) { return this.req('POST', `/api/captures/${id}/retry-transcription`) }
  manualTranscript(id: string, text: string) { return this.req('POST', `/api/captures/${id}/manual-transcript`, { text }) }
  resyncCapture(id: string) { return this.req('POST', `/api/captures/${id}/resync`) }

  // journal
  journalDays() { return this.req<Omit<JournalDayDTO, 'captures' | 'reflectionQuestions'>[]>('GET', '/api/journal') }
  journalDay(date: string) { return this.req<JournalDayDTO>('GET', `/api/journal/${date}`) }
  journalStreak(tz: string) { return this.req<{ days: number }>('GET', `/api/journal/streak?tz=${encodeURIComponent(tz)}`) }
  reflectPrompt(tz: string) { return this.req<{ question: string; source: 'calendar' | 'generic' }>('GET', `/api/journal/reflect-prompt?tz=${encodeURIComponent(tz)}`, undefined, { timeoutMs: 12000 }) }
  prompts(tz: string, date?: string) { return this.req<CalendarPromptsDTO>('GET', `/api/journal/prompts?tz=${encodeURIComponent(tz)}${date ? `&date=${date}` : ''}`) }

  // sync
  jobs() { return this.req<SyncJobDTO[]>('GET', '/api/sync/jobs') }
  retryJob(id: string) { return this.req('POST', `/api/sync/jobs/${id}/retry`) }
  syncAll() { return this.req('POST', '/api/sync/all') }

  // integrations
  notionOauthStart() { return this.req<{ url: string }>('GET', '/api/integrations/notion/oauth/start') }
  notionDevToken() { return this.req<{ ok: boolean; parentPageId: string | null }>('POST', '/api/integrations/notion/dev-token') }
  notionPages(q = '') { return this.req<{ id: string; title: string; url: string | null }[]>('GET', `/api/integrations/notion/pages?q=${encodeURIComponent(q)}`) }
  notionParent(pageId: string) { return this.req<MeDTO>('POST', '/api/integrations/notion/parent', { pageId }, { timeoutMs: 60000 }) }
  notionDisconnect() { return this.req<MeDTO>('POST', '/api/integrations/notion/disconnect') }
  notionPreview(kind: 'thread' | 'journal', id: string) { return this.req<{ page: { id: string; blocks: PreviewBlock[] } | null }>('GET', `/api/integrations/notion/preview/${kind}/${id}`) }
  googleOauthStart() { return this.req<{ url: string }>('GET', '/api/integrations/google/oauth/start') }
  googleCalendars() { return this.req<{ calendars: { id: string; summary: string; primary: boolean }[]; selected: string[] }>('GET', '/api/integrations/google/calendars') }
  setGoogleCalendars(ids: string[]) { return this.req('PUT', '/api/integrations/google/calendars', { ids }) }
  googleDisconnect() { return this.req<MeDTO>('POST', '/api/integrations/google/disconnect') }

  // demo
  demoTime(when: 'morning' | 'afternoon' | 'evening' | 'night') { return this.req<MeDTO>('POST', '/api/demo/time', { when }) }
  demoStep(step: string) { return this.req<{ threadId?: string; captureId?: string; suggestionId?: string }>('POST', '/api/demo/step', { step }) }
  demoOutage(on: boolean) { return this.req<{ outage: boolean }>('POST', '/api/demo/notion-outage', { on }) }
  demoState() { return this.req<{ notionOutage: boolean }>('GET', '/api/demo/state') }
}

export interface PreviewBlock { id: string; type: string; text: string; children: PreviewBlock[] }

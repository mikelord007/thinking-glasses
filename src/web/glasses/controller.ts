import type { Destination, InputSource, JournalMode, ResearchDTO, ResumeCard, SuggestionDTO, ThreadDTO } from '../../shared/types'
import { glance } from '../../shared/glassesText'
import { formatDuration, formatLocalDateShort, localDateOf } from '../../shared/time'
import type { Api } from '../api'
import type { GlassesInput, GlassesPlatform, Lifecycle, Screen } from './platform'
import { ChunkUploader } from './recorder'

/*
 * Gesture mapping (identical on the G2 temple touchpads and the optional R1 ring; verified event set
 * in docs/PLATFORM.md):
 *   swipe up/down  - move selection in a list (native list behaviour)
 *   tap            - choose the selected item; on the recording screen: stop & save
 *   double-tap     - back; on the recording screen: ask to discard; on Home: system exit dialog
 *   long press     - not required for anything (the OS may claim it for its menu)
 * Contextual menu (if the Even app supports it): Home, Where did I leave off?
 */

type Dest =
  | { kind: 'journal'; mode: JournalMode; prompt?: string | null }
  | { kind: 'thread'; thread: ThreadDTO }
  | { kind: 'inbox' }
  | { kind: 'thread-title' }

type View =
  | { name: 'home' }
  | { name: 'journal' }
  | { name: 'prompts'; prompts: string[]; note: string | null }
  | { name: 'ideas'; threads: ThreadDTO[] }
  | { name: 'thread'; thread: ThreadDTO; note?: string }
  | { name: 'resume'; thread: ThreadDTO; card: ResumeCard }
  | { name: 'working'; title: string; text: string }
  | { name: 'suggestion'; thread: ThreadDTO; suggestion: SuggestionDTO }
  | { name: 'researchPick'; thread: ThreadDTO; questions: string[] }
  | { name: 'researchResult'; thread: ThreadDTO; research: ResearchDTO }
  | { name: 'recording'; dest: Dest; label: string; confirmCancel: boolean }
  | { name: 'saving'; dest: Dest; label: string }
  | { name: 'saved'; dest: Dest; label: string; captureId: string; line: string; followUp: string | null }
  | { name: 'message'; title: string; text: string; back: View }
  | { name: 'error'; text: string; retry: (() => void) | null; back: View }

const MAX_MS: Record<Dest['kind'], number> = { journal: 15 * 60_000, thread: 5 * 60_000, inbox: 5 * 60_000, 'thread-title': 15_000 }
const MENU = { home: 1, resume: 2 }

export interface ControllerOptions {
  demo: boolean
  inputSource: 'glasses' | 'phone'
  timeZone: string
  now: () => Date
  /** Silence watchdog: auto-save if no audio arrives for this long while recording (real mode). */
  silenceMs?: number
  pollMs?: number
}

export class GlassesController {
  private view: View = { name: 'home' }
  private stack: View[] = []
  private rec: { uploader: ChunkUploader; dest: Dest; label: string; startedAt: number; timer: ReturnType<typeof setInterval> | null; source: InputSource } | null = null
  private busy = false
  private disposers: (() => void)[] = []
  private pollToken = 0
  /** Last screen shown, for tests and the preview. */
  lastScreen: Screen | null = null

  constructor(private p: GlassesPlatform, private api: Api, private opts: ControllerOptions) {}

  async start() {
    this.disposers.push(this.p.onInput(e => { void this.onInput(e) }))
    this.disposers.push(this.p.onAudio(pcm => this.rec?.uploader.push(pcm)))
    this.disposers.push(this.p.onLifecycle(e => { void this.onLifecycle(e) }))
    await this.go({ name: 'home' }, false)
  }

  dispose() { this.disposers.forEach(d => d()); if (this.rec?.timer) clearInterval(this.rec.timer) }

  get isRecording() { return !!this.rec }
  get currentView() { return this.view.name }

  // ---------------- rendering ----------------

  private today() { return formatLocalDateShort(localDateOf(this.opts.now(), this.opts.timeZone)) }

  private screenFor(v: View): Screen {
    const demo = this.opts.demo ? ' [demo]' : ''
    const menu = [{ id: MENU.home, name: 'Home' }]
    switch (v.name) {
      case 'home': return { header: `Thinking Glasses${demo}`, list: ['Journal', 'Ideas', 'Quick capture (Inbox)'], menu }
      case 'journal': return { header: `Journal - ${this.today()}`, list: ['Just listen', 'Help me reflect', "Today's prompts"], menu }
      case 'prompts': return { header: "Today's prompts", body: [...v.prompts.map(p => `- ${p}`), v.note ?? ''].filter(Boolean).join('\n'), list: ['Record (just listen)', 'Record with reflection'], menu }
      case 'ideas': return { header: 'Ideas', list: ['+ New idea (say its name)', 'Inbox (quick capture)', ...v.threads.filter(t => !t.isInbox).slice(0, 8).map(t => t.title)], menu }
      case 'thread': return {
        header: v.thread.title,
        ...(v.note ? { body: v.note } : {}),
        list: ['Add a thought', 'Where did I leave off?', 'Challenge this', 'Build on this', 'Research a question'],
        menu: [...menu, { id: MENU.resume, name: 'Where did I leave off?' }],
      }
      case 'resume': return {
        header: v.card.title,
        body: [
          `Decided: ${v.card.decided ?? '(nothing decided yet)'}`,
          `Open: ${v.card.open ?? '(no open question)'}`,
          `Latest: ${v.card.latest ?? '(no captures yet)'}`,
          v.card.meta,
        ].map(l => glance(l, 2, 52)).join('\n'),
        list: ['Add a thought', 'Back'], menu,
      }
      case 'working': return { header: v.title, body: v.text }
      case 'suggestion': return {
        header: `AI suggestion - ${v.suggestion.action === 'challenge' ? 'Challenge' : 'Build on'}`,
        body: glance(v.suggestion.text, 4, 52) + '\n(a suggestion, not a decision)',
        list: ['Save as candidate', 'Dismiss', 'Respond (record)'], menu,
      }
      case 'researchPick': return v.questions.length
        ? { header: 'Research which question?', list: v.questions.slice(0, 6), menu }
        : { header: 'Research', body: 'No open questions in this idea yet.\nAdd one by voice ("When should...?") or in the app.\n\ndouble-tap: back', menu }
      case 'researchResult': {
        const r = v.research
        const text = r.status === 'done'
          ? `${glance(r.takeaway ?? '', 4, 52)}\n${r.sources.length} source${r.sources.length === 1 ? '' : 's'} - details in the app`
          : r.status === 'unavailable' ? glance(`Research unavailable: ${r.error ?? ''}`, 5, 52)
            : r.status === 'failed' ? glance(`Research failed: ${r.error ?? 'unknown error'}. Try again later.`, 5, 52)
              : 'Researching... (this can take a minute)'
        return { header: `Research: ${r.question}`, body: text + '\n\ndouble-tap: back', menu }
      }
      case 'recording': {
        if (v.confirmCancel) return { header: v.label, body: 'Discard this recording?\n\ndouble-tap: discard\ntap: keep recording' }
        return { header: v.label, body: this.recordingBody() }
      }
      case 'saving': return { header: v.label, body: 'Saving...' }
      case 'saved': {
        const list = v.dest.kind === 'journal'
          ? (v.dest.mode === 'reflect' && v.followUp ? ['Done', 'Answer it'] : ['Done', 'Add more'])
          : v.dest.kind === 'thread' ? ['Done', 'Add another thought', 'Challenge this', 'Build on this'] : ['Done', 'Add another']
        return { header: v.label, body: this.savedBody(v), list, menu }
      }
      case 'message': return { header: v.title, body: v.text + '\n\ndouble-tap: back', menu }
      case 'error': return { header: 'Something went wrong', body: v.text, list: v.retry ? ['Retry', 'Home'] : ['Home'] }
    }
  }

  private recordingBody(): string {
    if (!this.rec) return ''
    const ms = this.opts.demo && this.rec.uploader.bytes === 0 ? Date.now() - this.rec.startedAt : (this.rec.uploader.bytes / 32000) * 1000
    const d = this.rec.dest
    const mode = d.kind === 'journal' ? (d.mode === 'reflect' ? 'help me reflect' : 'just listen') : d.kind === 'thread-title' ? 'say a short name' : 'idea capture'
    const src = this.opts.demo ? 'Demo: scripted line' : this.p.micLabel(this.rec.source === 'phone' ? 'phone' : 'glasses')
    const prompt = d.kind === 'journal' && d.prompt ? `${glance(d.prompt, 2, 52)}\n` : ''
    return `${prompt}* REC  ${formatDuration(ms)}\n${src} - ${mode}\n\ntap: stop & save\ndouble-tap: cancel`
  }

  private savedBody(v: Extract<View, { name: 'saved' }>): string {
    const follow = v.followUp ? `\n${glance(v.followUp, 2, 52)}` : ''
    return `${v.line}${follow}`
  }

  private async go(v: View, push = true) {
    if (push && this.view.name !== v.name) this.stack.push(this.view)
    else if (push && this.view.name === v.name) { /* replace same-kind view */ }
    this.view = v
    const s = this.screenFor(v)
    this.lastScreen = s
    try {
      await this.p.show(s)
    } catch (e) {
      console.error('render failed', e)
    }
  }

  private async back() {
    if (this.view.name === 'home') { await this.p.exit(); return }
    let prev = this.stack.pop()
    // Never return into transient screens.
    while (prev && ['working', 'saving', 'recording', 'saved', 'error', 'message'].includes(prev.name)) prev = this.stack.pop()
    await this.refreshAndGo(prev ?? { name: 'home' })
  }

  private async refreshAndGo(v: View) {
    try {
      if (v.name === 'ideas') v = { name: 'ideas', threads: await this.api.threads() }
      if (v.name === 'thread') {
        const cur = v.thread
        v = { name: 'thread', thread: (await this.api.threads()).find(t => t.id === cur.id) ?? cur } // drop stale notes
      }
    } catch { /* show cached */ }
    this.view = v
    const s = this.screenFor(v)
    this.lastScreen = s
    await this.p.show(s).catch(e => console.error(e))
  }

  private async home() { this.stack = []; await this.go({ name: 'home' }, false) }

  // ---------------- input ----------------

  private async onInput(e: GlassesInput) {
    if (e.type === 'menu') {
      if (this.rec) return // never navigate away from a live recording via menu
      if (e.id === MENU.home) return this.home()
      if (e.id === MENU.resume && 'thread' in this.view && this.view.thread) return this.resume(this.view.thread)
      return
    }
    if (this.view.name === 'recording') return this.onRecordingInput(e)
    if (this.busy) return
    if (e.type === 'double') return this.back()
    if (e.type !== 'select' && e.type !== 'click') return
    const idx = e.type === 'select' ? e.index : 0
    this.busy = true
    try { await this.choose(idx) } finally { this.busy = false }
  }

  private async choose(i: number) {
    const v = this.view
    switch (v.name) {
      case 'home':
        if (i === 0) return this.go({ name: 'journal' })
        if (i === 1) return this.openIdeas()
        if (i === 2) return this.startRecording({ kind: 'inbox' })
        return
      case 'journal':
        if (i === 0) return this.startRecording({ kind: 'journal', mode: 'listen' })
        if (i === 1) return this.startRecording({ kind: 'journal', mode: 'reflect', prompt: await this.firstPrompt() })
        if (i === 2) return this.openPrompts()
        return
      case 'prompts':
        return this.startRecording({ kind: 'journal', mode: i === 1 ? 'reflect' : 'listen', prompt: i === 1 ? v.prompts[0] : null })
      case 'ideas': {
        if (i === 0) return this.startRecording({ kind: 'thread-title' })
        if (i === 1) return this.startRecording({ kind: 'inbox' })
        const t = v.threads.filter(x => !x.isInbox)[i - 2]
        if (t) return this.go({ name: 'thread', thread: t })
        return
      }
      case 'thread':
        if (i === 0) return this.startRecording({ kind: 'thread', thread: v.thread })
        if (i === 1) return this.resume(v.thread)
        if (i === 2) return this.partner(v.thread, 'challenge')
        if (i === 3) return this.partner(v.thread, 'build')
        if (i === 4) return this.researchPick(v.thread)
        return
      case 'resume':
        if (i === 0) return this.startRecording({ kind: 'thread', thread: v.thread })
        return this.back()
      case 'suggestion': {
        if (i === 0 || i === 1) {
          try {
            await this.api.setSuggestion(v.suggestion.id, i === 0 ? 'candidate' : 'dismissed')
          } catch (err) { return this.fail(err, () => void this.choose(i)) }
          return this.go({ name: 'thread', thread: v.thread, note: i === 0 ? 'Saved as a candidate (still a suggestion, not a decision).' : 'Dismissed.' })
        }
        if (i === 2) return this.startRecording({ kind: 'thread', thread: v.thread }, v.suggestion.id)
        return
      }
      case 'researchPick':
        if (v.questions[i]) return this.runResearch(v.thread, v.questions[i])
        return
      case 'saved': {
        if (i === 0) { this.pollToken++; return this.back() }
        const d = v.dest
        if (d.kind === 'journal') return this.startRecording({ kind: 'journal', mode: d.mode, prompt: d.mode === 'reflect' ? v.followUp : null })
        if (d.kind === 'thread') {
          if (i === 1) return this.startRecording(d)
          if (i === 2) return this.partner(d.thread, 'challenge')
          if (i === 3) return this.partner(d.thread, 'build')
        }
        if (d.kind === 'inbox') return this.startRecording(d)
        return
      }
      case 'error':
        if (v.retry && i === 0) return v.retry()
        return this.home()
      default:
        return
    }
  }

  private async onLifecycle(e: Lifecycle) {
    if (e === 'exit' || e === 'abnormal-exit') {
      // The app is closing: stop the microphone and save what was captured.
      if (this.rec) await this.stopRecording('The app was closed. Saved what was recorded.')
      await this.p.stopMic().catch(() => undefined)
      return
    }
    if (e === 'device-connected' || e === 'foreground-enter' || e === 'visible') {
      // Re-render after reconnect / returning to foreground; the glasses may have lost our page.
      const s = this.screenFor(this.view)
      this.lastScreen = s
      await this.p.show(s).catch(() => undefined)
    }
  }

  // ---------------- flows ----------------

  private async fail(err: unknown, retry: (() => void) | null) {
    const msg = err instanceof Error ? err.message : String(err)
    await this.go({ name: 'error', text: glance(msg, 4, 52), retry, back: this.view })
  }

  private async openIdeas() {
    try { await this.go({ name: 'ideas', threads: await this.api.threads() }) } catch (e) { await this.fail(e, () => void this.openIdeas()) }
  }

  private async promptsData() {
    const r = await this.api.prompts(this.opts.timeZone)
    const note = r.status === 'simulated' ? '(simulated calendar - demo)' : r.status === 'unavailable' ? '(calendar unavailable)' : r.status === 'not-connected' ? '' : null
    return { prompts: r.prompts.map(p => p.text), note }
  }

  private async firstPrompt(): Promise<string | null> {
    try { return (await this.promptsData()).prompts[0] ?? null } catch { return 'Which part of today is still on your mind?' }
  }

  private async openPrompts() {
    try {
      const d = await this.promptsData()
      await this.go({ name: 'prompts', prompts: d.prompts, note: d.note })
    } catch (e) { await this.fail(e, () => void this.openPrompts()) }
  }

  private async resume(t: ThreadDTO) {
    try {
      const d = await this.api.thread(t.id)
      await this.go({ name: 'resume', thread: t, card: d.resume })
    } catch (e) { await this.fail(e, () => void this.resume(t)) }
  }

  private async partner(t: ThreadDTO, action: 'build' | 'challenge') {
    await this.go({ name: 'working', title: action === 'challenge' ? 'Challenge this' : 'Build on this', text: 'Thinking...' })
    try {
      const s = await this.api.partner(t.id, action)
      await this.go({ name: 'suggestion', thread: t, suggestion: s })
    } catch (e) {
      await this.go({ name: 'message', title: 'Thinking partner', text: glance(e instanceof Error ? e.message : String(e), 4, 52), back: { name: 'thread', thread: t } })
    }
  }

  private async researchPick(t: ThreadDTO) {
    try {
      const d = await this.api.thread(t.id)
      await this.go({ name: 'researchPick', thread: t, questions: d.openQuestions.filter(q => q.status === 'open').map(q => q.text) })
    } catch (e) { await this.fail(e, () => void this.researchPick(t)) }
  }

  private async runResearch(t: ThreadDTO, q: string) {
    try {
      let r = await this.api.research(t.id, q)
      await this.go({ name: 'researchResult', thread: t, research: r })
      const token = ++this.pollToken
      for (let i = 0; i < 40 && (r.status === 'queued' || r.status === 'running'); i++) {
        await new Promise(res => setTimeout(res, this.opts.pollMs ?? 3000))
        if (token !== this.pollToken || this.view.name !== 'researchResult') return
        r = await this.api.researchStatus(r.id)
      }
      if (this.view.name === 'researchResult') await this.go({ name: 'researchResult', thread: t, research: r }, false)
    } catch (e) { await this.fail(e, () => void this.runResearch(t, q)) }
  }

  private destination(d: Dest): Destination {
    if (d.kind === 'journal') return { kind: 'journal', mode: d.mode }
    if (d.kind === 'thread') return { kind: 'thread', threadId: d.thread.id }
    return { kind: d.kind }
  }

  private async startRecording(dest: Dest, respondsToSuggestionId?: string) {
    if (this.rec) return
    const source: InputSource = this.opts.demo ? 'scripted-demo' : this.opts.inputSource
    let started: { recordingId: string; destinationLabel: string }
    try {
      started = await this.api.startRecording({
        destination: this.destination(dest), timeZone: this.opts.timeZone, inputSource: source,
        clientRecordingId: `r-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, respondsToSuggestionId: respondsToSuggestionId ?? null,
      })
    } catch (e) { return this.fail(e, () => void this.startRecording(dest, respondsToSuggestionId)) }
    const uploader = new ChunkUploader(this.api, started.recordingId)
    this.rec = { uploader, dest, label: started.destinationLabel, startedAt: Date.now(), timer: null, source }
    // Show the recording indicator before the microphone opens, so listening is never covert.
    await this.go({ name: 'recording', dest, label: started.destinationLabel, confirmCancel: false })
    const ok = await this.p.startMic(this.opts.inputSource).catch(() => false)
    if (!ok && !this.opts.demo) {
      await this.api.cancelRecording(started.recordingId).catch(() => undefined)
      this.rec = null
      return this.go({ name: 'message', title: 'Microphone', text: "The microphone didn't start. Nothing was recorded.", back: this.stack.at(-1) ?? { name: 'home' } })
    }
    uploader.lastAudioAt = Date.now()
    this.rec.timer = setInterval(() => { void this.tick() }, 1000)
  }

  private async tick() {
    const r = this.rec
    if (!r || this.view.name !== 'recording') return
    const elapsed = Date.now() - r.startedAt
    if (elapsed >= MAX_MS[r.dest.kind]) return this.stopRecording('Reached the time limit. Saved.')
    if (!this.opts.demo && Date.now() - r.uploader.lastAudioAt > (this.opts.silenceMs ?? 6000)) {
      return this.stopRecording(r.uploader.bytes > 0 ? 'Audio stopped (glasses disconnected?). Saved what was recorded.' : null)
    }
    if (!this.view.confirmCancel) await this.p.updateBody(this.recordingBody()).catch(() => undefined)
  }

  private async onRecordingInput(e: GlassesInput) {
    const v = this.view
    if (v.name !== 'recording') return
    if (v.confirmCancel) {
      if (e.type === 'double') return this.cancelRecording()
      if (e.type === 'click' || e.type === 'select') return this.go({ ...v, confirmCancel: false }, false)
      return
    }
    if (e.type === 'click' || e.type === 'select') return this.stopRecording(null)
    if (e.type === 'double') return this.go({ ...v, confirmCancel: true }, false)
  }

  private async cancelRecording() {
    const r = this.rec
    if (!r) return
    this.rec = null
    if (r.timer) clearInterval(r.timer)
    await this.p.stopMic().catch(() => undefined)
    await this.api.cancelRecording(r.uploader.recordingId).catch(() => undefined)
    await this.go({ name: 'message', title: r.label, text: 'Discarded. Nothing was saved.', back: this.stack.at(-1) ?? { name: 'home' } }, false)
  }

  private async stopRecording(reason: string | null) {
    const r = this.rec
    if (!r) return
    this.rec = null
    if (r.timer) clearInterval(r.timer)
    await this.p.stopMic().catch(() => undefined)
    await this.go({ name: 'saving', dest: r.dest, label: r.label }, false)
    await this.finish(r, reason)
  }

  private async finish(r: { uploader: ChunkUploader; dest: Dest; label: string }, reason: string | null) {
    const complete = await r.uploader.drain()
    if (!complete) {
      return this.go({
        name: 'error', back: { name: 'home' },
        text: `Couldn't reach the server. ${r.uploader.unsentChunks} part(s) of this recording are held on the phone. Keep the app open and retry.`,
        retry: () => void this.finish(r, reason),
      }, false)
    }
    let res
    try { res = await this.api.finishRecording(r.uploader.recordingId) } catch (e) {
      return this.go({ name: 'error', back: { name: 'home' }, text: `Couldn't confirm the save: ${e instanceof Error ? e.message : e}. The server has the audio; retry.`, retry: () => void this.finish(r, reason) }, false)
    }
    if (res.status === 'empty') return this.go({ name: 'message', title: r.label, text: 'No audio was captured, so nothing was saved.', back: this.stack.at(-1) ?? { name: 'home' } }, false)
    if (r.dest.kind === 'thread-title') {
      const threads = await this.api.threads().catch(() => [] as ThreadDTO[])
      const t = threads.find(x => x.id === res.threadId)
      if (!t) return this.home()
      this.stack.push({ name: 'ideas', threads })
      const untitled = t.title.startsWith('Untitled idea')
      return this.go({ name: 'thread', thread: t, note: untitled ? 'Could not hear a name; rename it in the app. Tap "Add a thought".' : `New idea: ${t.title}` }, false)
    }
    if (!res.captureId) return this.home()
    const view: View = { name: 'saved', dest: r.dest, label: r.label, captureId: res.captureId, line: reason ?? 'Saved - transcribing...', followUp: null }
    await this.go(view, false)
    void this.pollSaved(res.captureId, reason)
  }

  /** Update the saved card in place (no full redraw) as transcription and Notion sync progress. */
  private async pollSaved(captureId: string, reason: string | null) {
    const token = ++this.pollToken
    let last = ''
    for (let i = 0; i < 40; i++) {
      await new Promise(res => setTimeout(res, this.opts.pollMs ?? 1500))
      if (token !== this.pollToken || this.view.name !== 'saved' || this.view.captureId !== captureId) return
      let g
      try { g = await this.api.glance(captureId) } catch { continue }
      const v = this.view
      const line = reason ? `${reason}\n${g.glanceLine}` : g.glanceLine
      const followUp = g.followUp
      const key = line + (followUp ?? '')
      if (key !== last) {
        last = key
        const hadFollow = !!v.followUp
        this.view = { ...v, line, followUp }
        // A new follow-up changes the list options, which needs a rebuild; otherwise update text only.
        if (!hadFollow && followUp) await this.go(this.view, false)
        else await this.p.updateBody(this.savedBody(this.view)).catch(() => undefined)
      }
      if (g.transcriptStatus === 'failed' || g.sync.state === 'synced' || (g.sync.state === 'local' && g.sync.target === 'none' && g.transcriptStatus === 'done' && (g.followUp || i > 6))) return
    }
  }
}

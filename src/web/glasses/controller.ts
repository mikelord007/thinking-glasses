import type { Destination, InputSource, JournalMode, ResumeCard, SuggestionDTO, ThreadDTO } from '../../shared/types'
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
 *
 * Display rule: unlit pixels are see-through, so every screen shows only what is needed to act.
 * No app name, no headers that repeat the obvious, at most two or three options.
 */

type Dest =
  | { kind: 'journal'; mode: JournalMode; prompt?: string | null }
  | { kind: 'thread'; thread: ThreadDTO }
  | { kind: 'new-thread' } // the first thought of a new idea; the server names the idea from what was said

/** The one extra option offered on an idea, chosen from its state. */
type Second = 'resume' | 'challenge' | 'build' | null
const SECOND_LABEL: Record<Exclude<Second, null>, string> = { resume: 'Where did I leave off?', challenge: 'Challenge this', build: 'Build on this' }

type View =
  | { name: 'home' }
  | { name: 'journal' }
  | { name: 'ideas'; threads: ThreadDTO[] }
  | { name: 'thread'; thread: ThreadDTO; second: Second; items: string[]; note?: string }
  | { name: 'items'; thread: ThreadDTO; items: string[] }
  | { name: 'resume'; thread: ThreadDTO; card: ResumeCard }
  | { name: 'working'; text: string }
  | { name: 'suggestion'; thread: ThreadDTO; suggestion: SuggestionDTO }
  | { name: 'recording'; dest: Dest; label: string; confirmCancel: boolean }
  | { name: 'saving'; dest: Dest; label: string }
  | { name: 'saved'; dest: Dest; label: string; captureId: string; line: string; followUp: string | null }
  | { name: 'message'; title: string; text: string; back: View }
  | { name: 'error'; text: string; retry: (() => void) | null; back: View }

const MAX_MS: Record<Dest['kind'], number> = { journal: 15 * 60_000, thread: 5 * 60_000, 'new-thread': 5 * 60_000 }
const MENU = { home: 1, resume: 2 }
const short = (s: string, n = 30) => (s.length > n ? s.slice(0, n - 3).trimEnd() + '...' : s)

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
    // Warm today's calendar labels so Journal opens with them already shortened.
    void this.api.prompts(this.opts.timeZone).catch(() => undefined)
  }

  dispose() { this.disposers.forEach(d => d()); if (this.rec?.timer) clearInterval(this.rec.timer) }

  get isRecording() { return !!this.rec }
  get currentView() { return this.view.name }

  // ---------------- rendering ----------------

  private today() { return formatLocalDateShort(localDateOf(this.opts.now(), this.opts.timeZone)) }

  /** Today's calendar as a few words, e.g. "GrowthX Marketing, API workshop". Empty without a calendar. */
  private recapLine(maxLines = 2): string {
    if (!this.recap.length) return ''
    return glance(this.recap.map(r => r.short).join(', ') + (this.recapSimulated ? ' (demo calendar)' : ''), maxLines, 52)
  }

  private screenFor(v: View): Screen {
    const menu = [{ id: MENU.home, name: 'Home' }]
    switch (v.name) {
      // Demo mode is always labelled; otherwise Home is just the two choices.
      case 'home': return { header: this.opts.demo ? 'Demo' : '', list: ['Journal', 'Ideas'], menu }
      case 'journal': {
        const recap = this.recapLine()
        // The streak is shown here and nowhere else, and only once there is one.
        return { header: this.today(), ...(this.streak > 0 ? { corner: `\u2605 ${this.streak}` } : {}), ...(recap ? { body: recap } : {}), list: ['Just listen', 'Help me reflect'], menu }
      }
      case 'ideas': return { header: '', list: ['+ New idea', ...v.threads.slice(0, 8).map(t => short(t.title))], menu }
      case 'thread': return {
        header: short(v.thread.title, 44),
        ...(v.note ? { body: v.note } : {}),
        list: this.threadOptions(v).map(o => o.label),
        menu: [...menu, { id: MENU.resume, name: 'Where did I leave off?' }],
      }
      // Everything the user said they could do in this idea. Plain text: the firmware scrolls it when it is long.
      case 'items': return { header: 'Actionable items', body: v.items.map(t => glance(`- ${t}`, 2, 52)).join('\n'), menu }
      case 'resume': return {
        header: short(v.card.title, 44),
        body: [
          `To do: ${v.card.decided ?? '(nothing yet)'}`,
          `Open: ${v.card.open ?? '(no open question)'}`,
          `Latest: ${v.card.latest ?? '(no captures yet)'}`,
        ].map(l => glance(l, 2, 52)).join('\n'),
        list: ['Add a thought'], menu,
      }
      case 'working': return { header: '', body: v.text }
      case 'suggestion': return {
        // Always labelled as the AI's suggestion, never shown as the user's decision.
        header: 'AI suggestion',
        body: glance(v.suggestion.text, 4, 52),
        list: ['Save', 'Dismiss', 'Respond'], menu,
      }
      case 'recording': {
        if (v.confirmCancel) return { header: '', body: 'Discard this recording?\ntap: keep   double-tap: discard' }
        return { header: '', body: this.recordingBody() }
      }
      case 'saving': return { header: '', body: 'Saving...' }
      case 'saved': {
        const list = v.dest.kind === 'journal' && v.dest.mode === 'reflect' && v.followUp ? ['Done', 'Answer it'] : ['Done', 'Add more']
        return { header: short(v.label, 44), body: this.savedBody(v), list, menu }
      }
      case 'message': return { header: '', body: v.text, menu }
      case 'error': return { header: '', body: v.text, list: v.retry ? ['Retry', 'Home'] : ['Home'] }
    }
  }

  private recordingBody(): string {
    if (!this.rec) return ''
    const ms = this.opts.demo && this.rec.uploader.bytes === 0 ? Date.now() - this.rec.startedAt : (this.rec.uploader.bytes / 32000) * 1000
    const d = this.rec.dest
    // One line of context (what you are adding to), then the indicator. The source is named whenever it is not the glasses mic.
    const context = d.kind === 'journal' ? (d.prompt ? glance(d.prompt, 3, 52) : this.recapLine(1)) : d.kind === 'thread' ? short(d.thread.title, 44) : ''
    const src = this.opts.demo ? ' (demo script)' : this.rec.source === 'phone' ? ' (phone mic)' : ''
    return `${context ? context + '\n' : ''}REC ${formatDuration(ms)}${src}\ntap: save   double-tap: cancel`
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
      if (v.name === 'journal') this.streak = (await this.api.journalStreak(this.opts.timeZone)).days // an entry just saved may have extended it
      if (v.name === 'thread') {
        const cur = v.thread
        v = await this.threadView((await this.api.threads()).find(t => t.id === cur.id) ?? cur) // drop stale notes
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
        if (i === 0) return this.openJournal()
        if (i === 1) return this.openIdeas()
        return
      case 'journal':
        if (i === 0) return this.startRecording({ kind: 'journal', mode: 'listen' })
        if (i === 1) return this.startReflect()
        return
      case 'ideas': {
        // A new idea starts recording straight away; it is named afterwards from what was said.
        if (i === 0) return this.startRecording({ kind: 'new-thread' })
        const t = v.threads[i - 1]
        if (t) return this.go(await this.threadView(t))
        return
      }
      case 'thread':
        return this.threadOptions(v)[i]?.run()
      case 'resume':
        if (i === 0) return this.startRecording({ kind: 'thread', thread: v.thread })
        return
      case 'suggestion': {
        if (i === 0 || i === 1) {
          try {
            await this.api.setSuggestion(v.suggestion.id, i === 0 ? 'candidate' : 'dismissed')
          } catch (err) { return this.fail(err, () => void this.choose(i)) }
          return this.go({ ...(await this.threadView(v.thread)), note: i === 0 ? 'Saved as a candidate, not one of your items.' : 'Dismissed.' } as View)
        }
        if (i === 2) return this.startRecording({ kind: 'thread', thread: v.thread }, v.suggestion.id)
        return
      }
      case 'saved': {
        if (i === 0) { this.pollToken++; return this.back() }
        const d = v.dest
        if (d.kind === 'journal') return this.startRecording({ kind: 'journal', mode: d.mode, prompt: d.mode === 'reflect' ? v.followUp : null })
        if (d.kind === 'thread') return this.startRecording(d)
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

  /** The options on an idea, in order: add a thought, one option picked from its state, and its actionable items if it has any. */
  private threadOptions(v: Extract<View, { name: 'thread' }>): { label: string; run: () => Promise<unknown> }[] {
    const second = v.second
    return [
      { label: 'Add a thought', run: () => this.startRecording({ kind: 'thread', thread: v.thread }) },
      ...(second ? [{ label: SECOND_LABEL[second], run: () => (second === 'resume' ? this.resume(v.thread) : this.partner(v.thread, second)) }] : []),
      ...(v.items.length ? [{ label: 'Actionable items', run: () => this.go({ name: 'items', thread: v.thread, items: v.items }) }] : []),
    ]
  }

  /**
   * An idea offers "Add a thought" plus one more option, picked from its state:
   * not touched today -> where you left off; touched today with actionable items -> challenge it; otherwise build on it.
   * Its actionable items (newest first) are listed behind a third option when there are any.
   */
  private async threadView(t: ThreadDTO): Promise<View> {
    let second: Second = null
    let items: string[] = []
    if (t.captureCount > 0) {
      try {
        items = (await this.api.thread(t.id)).decisions.filter(d => !d.supersededAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(d => d.text)
      } catch { /* show the idea without its items */ }
      const today = localDateOf(this.opts.now(), this.opts.timeZone)
      if (!t.lastCaptureAt || localDateOf(t.lastCaptureAt, this.opts.timeZone) !== today) second = 'resume'
      else second = items.length ? 'challenge' : 'build'
    }
    return { name: 'thread', thread: t, second, items }
  }

  /** Today's calendar events, when a calendar is connected: the full prompt and a short label for the display. */
  private recap: { text: string; short: string }[] = []
  private recapSimulated = false
  /** Consecutive days with a journal entry. */
  private streak = 0

  /** Open Journal with today's calendar recap. Journaling never waits long for, or depends on, the calendar. */
  private async openJournal() {
    this.recap = []; this.recapSimulated = false
    const streak = this.api.journalStreak(this.opts.timeZone).then(s => { this.streak = s.days }).catch(() => { this.streak = 0 })
    try {
      const [r] = await Promise.race([
        Promise.all([this.api.prompts(this.opts.timeZone), streak]),
        new Promise<[null]>(res => setTimeout(() => res([null]), 2500)),
      ])
      if (r && (r.status === 'ok' || r.status === 'simulated')) {
        this.recap = r.prompts.filter(p => p.source === 'calendar').map(p => ({ text: p.text, short: p.short ?? p.text }))
        this.recapSimulated = r.status === 'simulated'
      }
    } catch { /* fall through to the plain journal menu */ }
    await this.go({ name: 'journal' })
  }

  /**
   * "Help me reflect" opens with one question: a specific one about something on today's calendar when a
   * calendar is connected, otherwise a general one. It is usually ready already; if not, say so while waiting.
   */
  private async startReflect() {
    const fallback = 'Which part of today is still on your mind?'
    const pending = this.api.reflectPrompt(this.opts.timeZone).then(r => r.question).catch(() => fallback)
    let q = await Promise.race([pending, new Promise<null>(res => setTimeout(() => res(null), 400))])
    if (q === null) {
      await this.go({ name: 'working', text: 'Finding a question...' })
      q = await pending
    }
    return this.startRecording({ kind: 'journal', mode: 'reflect', prompt: q })
  }

  private async resume(t: ThreadDTO) {
    try {
      const d = await this.api.thread(t.id)
      await this.go({ name: 'resume', thread: t, card: d.resume })
    } catch (e) { await this.fail(e, () => void this.resume(t)) }
  }

  private async partner(t: ThreadDTO, action: 'build' | 'challenge') {
    await this.go({ name: 'working', text: 'Thinking...' })
    try {
      const s = await this.api.partner(t.id, action)
      await this.go({ name: 'suggestion', thread: t, suggestion: s })
    } catch (e) {
      await this.go({ name: 'message', title: 'Thinking partner', text: glance(e instanceof Error ? e.message : String(e), 4, 52), back: await this.threadView(t) })
    }
  }

  private destination(d: Dest): Destination {
    if (d.kind === 'journal') return { kind: 'journal', mode: d.mode }
    if (d.kind === 'thread') return { kind: 'thread', threadId: d.thread.id }
    return { kind: 'new-thread' }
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
    let dest = r.dest, label = r.label
    if (dest.kind === 'new-thread' && res.threadId) {
      // The idea now exists; from here on it behaves like any other idea. Its name arrives once it is transcribed.
      const t = (await this.api.threads().catch(() => [] as ThreadDTO[])).find(x => x.id === res.threadId)
      if (t) { dest = { kind: 'thread', thread: t }; label = t.title }
    }
    if (!res.captureId) return this.home()
    const view: View = { name: 'saved', dest, label, captureId: res.captureId, line: reason ?? 'Saved - transcribing...', followUp: null }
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
      let v = this.view
      // A new idea gets its name once the first thought is transcribed: show it as soon as it exists.
      if (v.dest.kind === 'thread' && g.threadTitle && g.threadTitle !== v.dest.thread.title) {
        v = this.view = { ...v, label: g.threadTitle, dest: { kind: 'thread', thread: { ...v.dest.thread, title: g.threadTitle } } }
        await this.go(v, false)
      }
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

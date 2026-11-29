import type { GlassesInput, GlassesPlatform, Lifecycle, Screen } from './platform'

export interface PreviewState { screen: Screen | null; selected: number; micOn: boolean; micError: string | null; renders: number }

/**
 * In-browser emulation of the glasses display and gestures, for desktop use and tests.
 * It is NOT the official Even Hub simulator and is labelled "Glasses preview" in the UI.
 * Lists behave like the native list: swipe up/down moves the selection, tap chooses.
 */
export class PreviewPlatform implements GlassesPlatform {
  readonly kind = 'preview' as const
  state: PreviewState = { screen: null, selected: 0, micOn: false, micError: null, renders: 0 }
  private inputCbs = new Set<(e: GlassesInput) => void>()
  private audioCbs = new Set<(p: Uint8Array) => void>()
  private lifeCbs = new Set<(e: Lifecycle) => void>()
  private viewCbs = new Set<(s: PreviewState) => void>()
  private media: { stream: MediaStream; ctx: AudioContext; node: ScriptProcessorNode } | null = null

  constructor(private useBrowserMic = true) {}

  micLabel(source: 'glasses' | 'phone') { return source === 'glasses' ? 'Browser mic (preview)' : 'Browser mic (preview)' }

  subscribe(cb: (s: PreviewState) => void) { this.viewCbs.add(cb); cb(this.state); return () => { this.viewCbs.delete(cb) } }
  private notify() { this.viewCbs.forEach(cb => cb({ ...this.state })) }

  async show(screen: Screen) { this.state = { ...this.state, screen, selected: 0, renders: this.state.renders + 1 }; this.notify() }
  async updateBody(text: string) { if (this.state.screen) { this.state = { ...this.state, screen: { ...this.state.screen, body: text } }; this.notify() } }

  /** Called by the preview UI buttons / keyboard. */
  press(kind: 'click' | 'double' | 'up' | 'down' | 'longPress' | 'longRelease') {
    const list = this.state.screen?.list
    if (list?.length && (kind === 'up' || kind === 'down')) {
      const n = list.length
      this.state = { ...this.state, selected: (this.state.selected + (kind === 'down' ? 1 : n - 1)) % n }
      this.notify()
      return
    }
    if (list?.length && kind === 'click') return this.emit({ type: 'select', index: this.state.selected })
    this.emit({ type: kind } as GlassesInput)
  }
  menu(id: number) { this.emit({ type: 'menu', id }) }
  lifecycle(e: Lifecycle) { this.lifeCbs.forEach(cb => cb(e)) }
  /** Test hook: inject PCM as if from the microphone. */
  feedAudio(pcm: Uint8Array) { this.audioCbs.forEach(cb => cb(pcm)) }

  private emit(e: GlassesInput) { this.inputCbs.forEach(cb => cb(e)) }

  async startMic(): Promise<boolean> {
    this.state = { ...this.state, micOn: true, micError: null }
    this.notify()
    if (!this.useBrowserMic || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return true
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
      const ctx = new AudioContext()
      const src = ctx.createMediaStreamSource(stream)
      const node = ctx.createScriptProcessor(4096, 1, 1)
      const ratio = ctx.sampleRate / 16000
      node.onaudioprocess = ev => {
        const input = ev.inputBuffer.getChannelData(0)
        const outLen = Math.floor(input.length / ratio)
        const out = new Uint8Array(outLen * 2)
        const view = new DataView(out.buffer)
        for (let i = 0; i < outLen; i++) {
          const s = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)]))
          view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
        }
        this.audioCbs.forEach(cb => cb(out))
      }
      src.connect(node)
      node.connect(ctx.destination)
      this.media = { stream, ctx, node }
      return true
    } catch (e) {
      this.state = { ...this.state, micError: e instanceof Error ? e.message : 'Microphone unavailable' }
      this.notify()
      return true // still allow scripted/demo recordings
    }
  }

  async stopMic() {
    if (this.media) {
      this.media.node.disconnect()
      this.media.stream.getTracks().forEach(t => t.stop())
      await this.media.ctx.close().catch(() => undefined)
      this.media = null
    }
    this.state = { ...this.state, micOn: false }
    this.notify()
  }

  onInput(cb: (e: GlassesInput) => void) { this.inputCbs.add(cb); return () => { this.inputCbs.delete(cb) } }
  onAudio(cb: (p: Uint8Array) => void) { this.audioCbs.add(cb); return () => { this.audioCbs.delete(cb) } }
  onLifecycle(cb: (e: Lifecycle) => void) { this.lifeCbs.add(cb); return () => { this.lifeCbs.delete(cb) } }
  async exit() { this.state = { ...this.state, screen: { header: 'Thinking Glasses', body: '(Exit requested - on the glasses this shows the system exit dialog.)' } }; this.notify() }
}

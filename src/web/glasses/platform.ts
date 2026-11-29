// Our own narrow boundary around the glasses. The Even Hub implementation lives in evenhub.ts;
// preview.ts is an in-browser emulation used on desktop and in tests. Nothing else touches the SDK.

export type GlassesInput =
  | { type: 'click' }
  | { type: 'double' }
  | { type: 'up' }
  | { type: 'down' }
  | { type: 'select'; index: number }
  | { type: 'longPress' }
  | { type: 'longRelease' }
  | { type: 'menu'; id: number }

export type Lifecycle = 'exit' | 'abnormal-exit' | 'foreground-enter' | 'foreground-exit' | 'device-connected' | 'device-disconnected' | 'hidden' | 'visible'

export interface Screen {
  /** One short line at the top (destination / context). Empty string: no header, content starts at the top. */
  header: string
  /** A few characters in the top-right corner (e.g. the journal streak). Only drawn when there is a header row. */
  corner?: string
  /** Body text. Omit for list-only screens. */
  body?: string
  /** Selectable options (native list, swipe to move, tap to choose). */
  list?: string[]
  /** OS contextual-menu items (long-press / menu gesture). Optional enhancement. */
  menu?: { id: number; name: string }[]
}

export interface GlassesPlatform {
  readonly kind: 'evenhub' | 'preview'
  /** Human label for the microphone in use, shown on recording screens and stored as provenance. */
  micLabel(source: 'glasses' | 'phone'): string
  show(screen: Screen): Promise<void>
  /** Flicker-free update of the body text of the current screen. */
  updateBody(text: string): Promise<void>
  startMic(source: 'glasses' | 'phone'): Promise<boolean>
  stopMic(): Promise<void>
  onInput(cb: (e: GlassesInput) => void): () => void
  onAudio(cb: (pcm: Uint8Array) => void): () => void
  onLifecycle(cb: (e: Lifecycle) => void): () => void
  /** Root-level exit: shows the system exit confirmation (required by Even Hub review). */
  exit(): Promise<void>
}

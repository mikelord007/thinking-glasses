import { useEffect, useRef, useState } from 'preact/hooks'
import type { MeDTO } from '../../../shared/types'
import { GlassesController } from '../../glasses/controller'
import { PreviewPlatform, type PreviewState } from '../../glasses/preview'
import { api } from '../ui'

/**
 * In-browser emulation of the glasses UI, driven by the same controller as the real glasses.
 * It is not the official Even Hub simulator and proves nothing about hardware rendering.
 */
export function GlassesPreviewPage({ me }: { me: MeDTO }) {
  const platform = useRef<PreviewPlatform | null>(null)
  const [state, setState] = useState<PreviewState | null>(null)
  const inEven = !!(window as unknown as { __tgGlassesActive?: boolean }).__tgGlassesActive

  useEffect(() => {
    if (inEven) return
    const p = new PreviewPlatform(!(me.mode === 'demo'))
    platform.current = p
    const unsub = p.subscribe(setState)
    const ctl = new GlassesController(p, api(), {
      demo: me.mode === 'demo', inputSource: me.inputSourcePreference, timeZone: me.timeZone,
      now: () => (me.simulatedNow ? new Date(me.simulatedNow) : new Date()),
    })
    void ctl.start()
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (target.closest('input,textarea,select')) return
      const map: Record<string, 'up' | 'down' | 'click' | 'double'> = { ArrowUp: 'up', ArrowDown: 'down', Enter: 'click', ' ': 'click', Escape: 'double', Backspace: 'double' }
      const k = map[e.key]
      if (k && target.closest('.glasses-preview')) { e.preventDefault(); p.press(k) }
    }
    window.addEventListener('keydown', onKey)
    return () => { unsub(); ctl.dispose(); void p.stopMic(); window.removeEventListener('keydown', onKey) }

  }, [me.mode, me.timeZone, me.inputSourcePreference])

  if (inEven) return <p>You're in the Even app: the real glasses display is active. The preview is for desktop browsers.</p>
  const s = state?.screen
  return (
    <div>
      <h1 class="page-title">Glasses preview</h1>
      <p class="lede">An in-browser emulation of the Thinking Glasses display (576×288, single-colour), driven by the same code that runs on the glasses. It is <strong>not</strong> the official Even Hub simulator and not a hardware test.{me.mode === 'demo' ? ' In demo mode, recordings use scripted lines.' : ' Recording uses this browser\'s microphone.'}</p>
      <div class="glasses-preview" tabIndex={0} aria-label="Glasses preview. Arrow keys swipe, Enter taps, Escape double-taps.">
        <div class="lens" role="img" aria-label={s ? `${s.header}. ${s.body ?? ''} ${(s.list ?? []).join(', ')}` : 'blank'}>
          {s && (
            <>
              {s.header && <div class="lens-header"><span>{s.header}</span>{s.corner && <span>{s.corner}</span>}</div>}
              {s.body !== undefined && <pre class="lens-body">{s.body}</pre>}
              {s.list && (
                <ul class="lens-list">
                  {s.list.map((it, i) => <li key={i} class={i === state!.selected ? 'sel' : ''}>{it}</li>)}
                </ul>
              )}
            </>
          )}
        </div>
        <div class="gestures" role="group" aria-label="Gestures">
          <button class="btn" onClick={() => platform.current?.press('up')}>Swipe up</button>
          <button class="btn" onClick={() => platform.current?.press('down')}>Swipe down</button>
          <button class="btn btn-primary" onClick={() => platform.current?.press('click')}>Tap</button>
          <button class="btn" onClick={() => platform.current?.press('double')}>Double-tap</button>
        </div>
        {state?.micOn && <p class="mic-on" role="status">● Microphone on</p>}
        {state?.micError && <p class="warn small">Microphone: {state.micError}</p>}
      </div>
      <p class="muted small">Keyboard: ↑/↓ swipe, Enter tap, Esc double-tap (focus the preview first).</p>
    </div>
  )
}

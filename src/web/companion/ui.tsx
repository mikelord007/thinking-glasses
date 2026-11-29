import type { ComponentChildren } from 'preact'
import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import type { SyncInfo } from '../../shared/types'
import { syncLabel } from '../../shared/syncLabels'
import { formatLocalTime } from '../../shared/time'
import type { Api } from '../api'

// ---------- data hook ----------
export function useData<T>(load: () => Promise<T>, deps: unknown[], pollMs?: number) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const alive = useRef(true)
  const reload = useCallback(async () => {
    try {
      const d = await load()
      if (alive.current) { setData(d); setError(null) }
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : String(e))
    } finally { if (alive.current) setLoading(false) }
  }, deps)
  useEffect(() => {
    alive.current = true
    setLoading(true)
    void reload()
    let t: ReturnType<typeof setInterval> | undefined
    if (pollMs) t = setInterval(() => { if (!document.hidden) void reload() }, pollMs)
    return () => { alive.current = false; if (t) clearInterval(t) }
  }, [reload, pollMs])
  return { data, error, loading, reload }
}

// ---------- routing ----------
export function useRoute(): string[] {
  const parse = () => (location.hash.replace(/^#\/?/, '').split('?')[0] || 'today').split('/').map(decodeURIComponent)
  const [r, setR] = useState(parse)
  useEffect(() => {
    const on = () => { setR(parse()); window.scrollTo({ top: 0 }) }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return r
}
export const go = (path: string) => { location.hash = `#/${path}` }
export const queryParam = (k: string) => new URLSearchParams(location.hash.split('?')[1] ?? '').get(k)

// ---------- small components ----------
export function SyncBadge({ sync, compact }: { sync: SyncInfo; compact?: boolean }) {
  const tone = sync.state === 'synced' ? 'ok' : sync.state === 'failed' ? 'bad' : sync.state === 'local' && sync.target === 'none' ? 'muted' : 'pending'
  return (
    <span class={`badge badge-${tone}`} title={sync.lastError ?? undefined}>
      <span class="dot" aria-hidden="true" />{compact && sync.state === 'synced' ? (sync.target === 'simulated-notion' ? 'Simulated Notion' : 'In Notion') : syncLabel(sync)}
    </span>
  )
}

export function Time({ iso, tz }: { iso: string; tz: string }) {
  return <time dateTime={iso}>{formatLocalTime(iso, tz)}</time>
}

export function formatDate(iso: string, tz: string) {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso))
}

export function Empty({ title, children }: { title: string; children?: ComponentChildren }) {
  return <div class="empty"><p class="empty-title">{title}</p>{children && <div class="empty-body">{children}</div>}</div>
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return <p class="loading" role="status">{label}…</p>
}

export function ErrorNote({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div class="error-note" role="alert">
      <span>{error}</span>
      {onRetry && <button class="btn btn-quiet" onClick={onRetry}>Try again</button>}
    </div>
  )
}

export function Button({ onClick, children, kind = 'default', disabled, type = 'button', label }: {
  onClick?: () => unknown | Promise<unknown>; children: ComponentChildren; kind?: 'default' | 'primary' | 'quiet' | 'danger'; disabled?: boolean; type?: 'button' | 'submit'; label?: string
}) {
  const [busy, setBusy] = useState(false)
  return (
    <button type={type} aria-label={label} class={`btn btn-${kind}`} disabled={disabled || busy} aria-busy={busy}
      onClick={onClick ? async () => { setBusy(true); try { await onClick() } finally { setBusy(false) } } : undefined}>
      {children}
    </button>
  )
}

export function Section({ title, aside, children, id }: { title: string; aside?: ComponentChildren; children: ComponentChildren; id?: string }) {
  return (
    <section class="section" aria-labelledby={id}>
      <div class="section-head"><h2 id={id}>{title}</h2>{aside}</div>
      {children}
    </section>
  )
}

/** A small "more" menu for actions that are rarely needed. Closes on choice, outside click or Escape. */
export function Menu({ label, items }: { label: string; items: Array<{ label: string; onSelect: () => unknown }> }) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const close = (e: Event) => {
      const el = ref.current
      if (!el?.open) return
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !el.contains(e.target as Node)) el.open = false
    }
    document.addEventListener('click', close)
    document.addEventListener('keydown', close)
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', close) }
  }, [])
  return (
    <details class="menu" ref={ref}>
      <summary class="icon-btn" aria-label={label}>
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>
      </summary>
      <div class="menu-pop">
        {items.map(it => <button key={it.label} type="button" onClick={() => { if (ref.current) ref.current.open = false; void it.onSelect() }}>{it.label}</button>)}
      </div>
    </details>
  )
}

export const ApiContext = { current: null as unknown as Api }
export const api = () => ApiContext.current

export function useToast() {
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(null), 4000); return () => clearTimeout(t) }, [msg])
  const node = msg ? <div class="toast" role="status">{msg}</div> : null
  return { toast: setMsg, node }
}

import { useState } from 'preact/hooks'
import { api, Button, ErrorNote } from '../ui'

export function WelcomePage({ inEvenApp }: { inEvenApp: boolean }) {
  const [err, setErr] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const run = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn() } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } }
  return (
    <main class="welcome" id="main">
      <p class="brand big"><span class="brand-mark" aria-hidden="true" /> Thinking Glasses</p>
      <h1 class="hero">Capture a thought now.<br />Keep thinking later.</h1>
      <p class="lede">Speak a journal entry, or keep adding to an idea across mornings, walks and evenings. Each idea remembers what you said, what you could do next and what's still open.</p>
      {err && <ErrorNote error={err} />}
      <div class="welcome-actions">
        {inEvenApp ? (
          <Button kind="primary" onClick={run(() => api().register(tz))}>Get started</Button>
        ) : (
          <form onSubmit={e => { e.preventDefault(); void run(() => api().pair(code))() }}>
            <label for="code">Pairing code from the Even app</label>
            <input id="code" class="input" inputMode="numeric" autoComplete="one-time-code" placeholder="123 456" value={code} onInput={e => setCode((e.target as HTMLInputElement).value)} />
            <Button type="submit" kind="primary" disabled={code.replace(/\D/g, '').length !== 6}>Open my notebook</Button>
          </form>
        )}
        <Button onClick={run(() => api().startDemo(tz))}>Try the demo</Button>
        {!inEvenApp && <p class="muted small">The demo uses fictional data. Your account is created in the Even app on your phone, or you can <button class="link" onClick={run(() => api().register(tz))}>create one in this browser</button>.</p>}
      </div>
    </main>
  )
}

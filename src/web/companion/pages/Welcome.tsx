import { useState } from 'preact/hooks'
import { api, Button, ErrorNote } from '../ui'

export function WelcomePage({ inEvenApp }: { inEvenApp: boolean }) {
  const [err, setErr] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const run = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn() } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } }
  return (
    <main class="welcome" id="main">
      <p class="brand big"><span class="brand-mark" aria-hidden="true">◐</span> Thinking Glasses</p>
      <h1 class="hero">Capture a thought now.<br />Keep thinking later.</h1>
      <p class="lede">Speak a journal entry at the end of the day, or add to an idea across mornings, walks and evenings. Each idea keeps one evolving record: what you said, what you decided, what's still open, and what the AI suggested.</p>
      {err && <ErrorNote error={err} />}
      <div class="welcome-actions">
        {inEvenApp ? (
          <Button kind="primary" onClick={run(() => api().register(tz))}>Get started</Button>
        ) : (
          <form class="row" onSubmit={e => { e.preventDefault(); void run(() => api().pair(code))() }}>
            <label for="code">Pairing code from the Even app</label>
            <input id="code" class="input" inputMode="numeric" autoComplete="one-time-code" placeholder="123 456" value={code} onInput={e => setCode((e.target as HTMLInputElement).value)} />
            <Button type="submit" kind="primary" disabled={code.replace(/\D/g, '').length !== 6}>Open my notebook</Button>
          </form>
        )}
        <div class="or"><span>or</span></div>
        <Button onClick={run(() => api().startDemo(tz))}>Try the demo (fictional data)</Button>
        {!inEvenApp && <p class="muted small">New here? Install Thinking Glasses from Even Hub on your phone; your account is created there. <button class="link" onClick={run(() => api().register(tz))}>Create an account in this browser instead</button></p>}
      </div>
    </main>
  )
}

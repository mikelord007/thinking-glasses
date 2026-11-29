import { useEffect, useState } from 'preact/hooks'
import type { MeDTO } from '../../shared/types'
import { api, ErrorNote, Loading, useData, useRoute } from './ui'
import { TodayPage } from './pages/Today'
import { IdeasPage, ThreadPage } from './pages/Ideas'
import { JournalDayPage, JournalPage } from './pages/Journal'
import { CapturesPage } from './pages/Captures'
import { SyncPage } from './pages/Sync'
import { SettingsPage } from './pages/Settings'
import { DemoPage } from './pages/Demo'
import { WelcomePage } from './pages/Welcome'
import { ConnectedPage, SetupPage } from './pages/Setup'
import { GlassesPreviewPage } from './pages/GlassesPreview'

// Three places to read; everything else (settings, sync, demo) is one tap away but out of the way.
const NAV = [
  { path: 'today', label: 'Today', also: ['captures'] },
  { path: 'ideas', label: 'Ideas', also: ['thread'] },
  { path: 'journal', label: 'Journal', also: ['day'] },
]

export function App({ glassesStatus }: { glassesStatus: string | null }) {
  const [signedIn, setSignedIn] = useState(api().signedIn)
  useEffect(() => api().onAuthChange(() => setSignedIn(api().signedIn)), [])
  const route = useRoute()
  // The OAuth return page must work in a browser that isn't signed in (sign-in may happen outside the Even app).
  if (route[0] === 'connected') return <ConnectedPage service={route[1] ?? ''} signedIn={signedIn} />
  if (!signedIn) return <WelcomePage inEvenApp={glassesStatus !== null} />
  return <Shell glassesStatus={glassesStatus} />
}

function Shell({ glassesStatus }: { glassesStatus: string | null }) {
  const route = useRoute()
  const { data: me, error, reload } = useData<MeDTO>(() => api().me(), [route[0]], 15000)
  const section = route[0]
  if (error && !me) return <main class="page"><ErrorNote error={error} onRetry={reload} /></main>
  if (!me) return <main class="page"><Loading /></main>
  const demoTime = me.simulatedNow ? new Date(me.simulatedNow).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: me.timeZone }) : null
  const waiting = me.failedSync > 0 ? `${me.failedSync} not synced` : me.pendingSync > 0 ? `Syncing ${me.pendingSync}` : null
  // First run on a real account: offer the two connections before anything else. Skippable, never repeated.
  const firstRun = !me.onboardingDone && me.mode !== 'demo' && section === 'today'
  return (
    <div class="app">
      <a class="skip" href="#main">Skip to content</a>
      {me.mode === 'demo' && (
        <div class="demo-banner" role="note">
          <span>Demo mode: fictional data, simulated services{demoTime ? `, clock at ${demoTime}` : ''}</span>
          <a href="#/demo">Controls</a>
        </div>
      )}
      <header class="topbar">
        <div class="topbar-in">
          <a class="brand" href="#/today" aria-label="Thinking Glasses, today">
            <span class="brand-mark" aria-hidden="true" /> Thinking Glasses
          </a>
          <nav class="tabs" aria-label="Main">
            <ul>
              {NAV.map(n => (
                <li key={n.path}><a href={`#/${n.path}`} aria-current={section === n.path || n.also.includes(section ?? '') ? 'page' : undefined}>{n.label}</a></li>
              ))}
            </ul>
          </nav>
          <div class="top-end">
            {glassesStatus && <span class="glasses-status" title="Glasses app status">{glassesStatus.replace(/^Glasses: /, '')}</span>}
            {waiting && <a class={`sync-chip${me.failedSync > 0 ? ' bad' : ''}`} href="#/sync">{waiting}</a>}
            <a class="icon-btn" href="#/settings" aria-label="Settings" aria-current={section === 'settings' || section === 'sync' ? 'page' : undefined}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.9 2.9l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.9-2.9l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.9-2.9l.1.1a1.7 1.7 0 0 0 1.8.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.9 2.9l-.1.1a1.7 1.7 0 0 0-.3 1.8v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
              </svg>
            </a>
          </div>
        </div>
      </header>
      <main id="main" class="page" tabIndex={-1}>
        <div class="view" key={route.join('/')}>
          {firstRun && <SetupPage me={me} onChange={reload} />}
          {!firstRun && section === 'today' && <TodayPage me={me} />}
          {section === 'ideas' && <IdeasPage me={me} />}
          {section === 'thread' && route[1] && <ThreadPage id={route[1]} me={me} />}
          {section === 'journal' && <JournalPage me={me} />}
          {section === 'day' && route[1] && <JournalDayPage date={route[1]} me={me} />}
          {section === 'captures' && <CapturesPage me={me} />}
          {section === 'sync' && <SyncPage me={me} />}
          {section === 'settings' && <SettingsPage me={me} onChange={reload} />}
          {section === 'demo' && me.mode === 'demo' && <DemoPage me={me} onChange={reload} />}
          {section === 'glasses' && <GlassesPreviewPage me={me} />}
        </div>
      </main>
    </div>
  )
}

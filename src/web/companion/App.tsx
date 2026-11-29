import { useEffect, useState } from 'preact/hooks'
import type { MeDTO } from '../../shared/types'
import { api, ErrorNote, go, Loading, useData, useRoute } from './ui'
import { TodayPage } from './pages/Today'
import { IdeasPage, ThreadPage } from './pages/Ideas'
import { JournalDayPage, JournalPage } from './pages/Journal'
import { CapturesPage } from './pages/Captures'
import { SyncPage } from './pages/Sync'
import { SettingsPage } from './pages/Settings'
import { DemoPage } from './pages/Demo'
import { WelcomePage } from './pages/Welcome'
import { GlassesPreviewPage } from './pages/GlassesPreview'

const NAV = [
  { path: 'today', label: 'Today' },
  { path: 'ideas', label: 'Ideas' },
  { path: 'journal', label: 'Journal' },
  { path: 'captures', label: 'Captures' },
  { path: 'sync', label: 'Sync' },
  { path: 'settings', label: 'Settings' },
]

export function App({ glassesStatus }: { glassesStatus: string | null }) {
  const [signedIn, setSignedIn] = useState(api().signedIn)
  useEffect(() => api().onAuthChange(() => setSignedIn(api().signedIn)), [])
  if (!signedIn) return <WelcomePage inEvenApp={glassesStatus !== null} />
  return <Shell glassesStatus={glassesStatus} />
}

function Shell({ glassesStatus }: { glassesStatus: string | null }) {
  const route = useRoute()
  const { data: me, error, reload } = useData<MeDTO>(() => api().me(), [route[0]], 15000)
  const section = route[0]
  if (error && !me) return <main class="page"><ErrorNote error={error} onRetry={reload} /></main>
  if (!me) return <main class="page"><Loading /></main>
  const nav = me.mode === 'demo' ? [...NAV, { path: 'demo', label: 'Demo' }] : NAV
  return (
    <div class="app">
      <a class="skip" href="#main">Skip to content</a>
      {me.mode === 'demo' && (
        <div class="demo-banner" role="note">
          <strong>Demo mode:</strong> fictional data, simulated time{me.simulatedNow ? ` (${new Date(me.simulatedNow).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: me.timeZone })})` : ''}, simulated Notion &amp; calendar, scripted transcripts, rule-based demo AI.
          <a href="#/demo">Demo controls</a>
        </div>
      )}
      <header class="topbar">
        <a class="brand" href="#/today" aria-label="Thinking Glasses, today">
          <span class="brand-mark" aria-hidden="true">◐</span> Thinking Glasses
        </a>
        <nav aria-label="Main">
          <ul>
            {nav.map(n => (
              <li key={n.path}><a href={`#/${n.path}`} aria-current={section === n.path || (section === 'thread' && n.path === 'ideas') || (section === 'day' && n.path === 'journal') ? 'page' : undefined}>{n.label}
                {n.path === 'sync' && me.failedSync > 0 && <span class="nav-count" aria-label={`${me.failedSync} failed`}>{me.failedSync}</span>}
              </a></li>
            ))}
          </ul>
        </nav>
        {glassesStatus && <span class="glasses-status" title="Glasses app status">{glassesStatus}</span>}
      </header>
      <main id="main" class="page" tabIndex={-1}>
        {!me.onboardingDone && section !== 'settings' && <SetupNudge />}
        {section === 'today' && <TodayPage me={me} />}
        {section === 'ideas' && <IdeasPage me={me} />}
        {section === 'thread' && route[1] && <ThreadPage id={route[1]} me={me} />}
        {section === 'journal' && <JournalPage me={me} />}
        {section === 'day' && route[1] && <JournalDayPage date={route[1]} me={me} />}
        {section === 'captures' && <CapturesPage me={me} />}
        {section === 'sync' && <SyncPage me={me} />}
        {section === 'settings' && <SettingsPage me={me} onChange={reload} />}
        {section === 'demo' && me.mode === 'demo' && <DemoPage me={me} onChange={reload} />}
        {section === 'glasses' && <GlassesPreviewPage me={me} />}
      </main>
      <footer class="foot">
        <span>Capture a thought now. Keep thinking later.</span>
        <a href="#/glasses">Glasses preview</a>
      </footer>
    </div>
  )
}

function SetupNudge() {
  return (
    <aside class="nudge">
      <p><strong>Finish setup.</strong> Connect Notion so captures save there automatically, and optionally a calendar for journal prompts.</p>
      <button class="btn btn-primary" onClick={() => go('settings')}>Open setup</button>
    </aside>
  )
}

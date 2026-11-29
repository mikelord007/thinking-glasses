import { render } from 'preact'
import { Api, ApiError, localTokenStore, type TokenStore } from './api'
import { App } from './companion/App'
import { ApiContext } from './companion/ui'
import { detectEvenHub, EvenHubPlatform } from './glasses/evenhub'
import { GlassesController, type ControllerOptions } from './glasses/controller'
import '@fontsource-variable/inter/wght.css'
import './companion/styles.css'

const root = document.getElementById('app')!

async function boot() {
  const inEven = await detectEvenHub()
  let platform: EvenHubPlatform | null = null
  let store: TokenStore = localTokenStore
  if (inEven) {
    try {
      platform = await EvenHubPlatform.connect()
      const p = platform
      // Mirror the token into the Even app's bridge storage as a backup to WebView localStorage.
      store = {
        async get() { return (await localTokenStore.get()) ?? (await p.storageGet('tg.token')) },
        async set(v) { await localTokenStore.set(v); await p.storageSet('tg.token', v ?? '') },
      }
    } catch (e) { console.error('Even Hub bridge failed', e) }
  }
  const api = new Api(store)
  ApiContext.current = api
  await api.init()

  let status: string | null = platform ? 'Glasses: starting' : null
  const draw = () => render(<App glassesStatus={status} />, root)
  draw()
  if (!platform) return
  ;(window as unknown as { __tgGlassesActive?: boolean }).__tgGlassesActive = true
  const p = platform

  // Glasses must show something immediately (review rule: no black screen on first run).
  let controller: GlassesController | null = null
  const opts: ControllerOptions = { demo: false, inputSource: 'glasses', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, now: () => new Date() }
  let simulatedNow: string | null = null

  async function refreshMe() {
    const me = await api.me()
    opts.demo = me.mode === 'demo'
    opts.inputSource = me.inputSourcePreference
    opts.timeZone = me.timeZone
    simulatedNow = me.simulatedNow
    opts.now = () => (simulatedNow ? new Date(simulatedNow) : new Date())
  }

  async function startController() {
    try { await refreshMe() } catch (e) {
      // A stale token (401) signs out; onAuthChange then shows the welcome screen instead.
      if (e instanceof ApiError && e.status === 401) return
      console.error(e)
    }
    controller?.dispose()
    controller = new GlassesController(p, api, opts)
    await controller.start()
    status = opts.demo ? 'Glasses: demo' : 'Glasses: connected'
    draw()
  }

  let welcomeOff: (() => void) | null = null
  async function welcome() {
    status = 'Glasses: waiting for setup'
    draw()
    await p.show({ header: 'Thinking Glasses', body: 'Welcome. Finish setup on your phone,\nor choose below.', list: ['Start (your account)', 'Try the demo'] })
    welcomeOff?.()
    welcomeOff = p.onInput(async e => {
      if (e.type === 'double') { await p.exit(); return }
      if (e.type !== 'select') return
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
      try {
        if (e.index === 0) await api.register(tz)
        else await api.startDemo(tz)
      } catch (err) {
        await p.show({ header: 'Thinking Glasses', body: `Couldn't reach the server.\n${err instanceof Error ? err.message : ''}`, list: ['Start (your account)', 'Try the demo'] })
      }
    })
  }

  api.onAuthChange(() => {
    if (api.signedIn) { welcomeOff?.(); welcomeOff = null; void startController() } else { controller?.dispose(); controller = null; void welcome() }
    draw()
  })
  if (api.signedIn) await startController()
  else await welcome()
  setInterval(() => { if (api.signedIn) void refreshMe().catch(() => undefined) }, 15000)
}

void boot()

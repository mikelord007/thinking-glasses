import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import type { MeDTO, RecordingStartRequest, SyncJobDTO } from '../shared/types.js'
import { isValidTimeZone, localDateOf } from '../shared/time.js'
import type { AppContext } from './context.js'
import { newId, nowIso } from './db/db.js'
import { createDemoUser, runDemoStep, setDemoTime, type DemoTime } from './demo.js'
import { NotFoundError, ValidationError, getThread } from './repo.js'
import { randomToken, sha256 } from './security/crypto.js'
import { errMsg, log } from './security/log.js'
import type { Services } from './services.js'
import { GOOGLE_SCOPES, GoogleCalendar } from './calendar/calendar.js'

type Env = { Variables: { userId: string } }

const JOB_LABELS: Record<string, string> = {
  'capture.transcribe': 'Transcribe capture',
  'journal.process': 'Clean journal entry',
  'thread.update': 'Update idea summary',
  'notion.capture': 'Write capture to Notion',
  'notion.thread': 'Update idea page in Notion',
  'notion.journalDay': 'Update journal day in Notion',
  'research.run': 'Research question',
}

/** Small fixed-window limiter for unauthenticated endpoints. */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>()
  return (key: string) => {
    const now = Date.now()
    const h = hits.get(key)
    if (!h || h.reset < now) { hits.set(key, { n: 1, reset: now + windowMs }); return true }
    h.n++
    return h.n <= max
  }
}

export function createApp(ctx: AppContext, svc: Services) {
  const app = new Hono<Env>()
  const db = ctx.db
  const cfg = ctx.config
  const registerLimit = limiter(30, 60 * 60_000)
  const pairLimit = limiter(10, 60_000)

  // Bearer tokens only (no cookies), so a permissive CORS origin is safe and is required for the
  // Even Hub WebView, whose origin is not a normal web origin.
  app.use('/api/*', cors({ origin: '*', allowHeaders: ['Authorization', 'Content-Type'], allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'], maxAge: 600 }))

  app.onError((err, c) => {
    if (err instanceof NotFoundError) return c.json({ error: err.message }, 404)
    if (err instanceof ValidationError) return c.json({ error: err.message }, 400)
    log.error('request failed', { path: c.req.path, error: errMsg(err) })
    return c.json({ error: 'Something went wrong on the server. Your saved captures are safe.' }, 500)
  })

  const ip = (c: Context) => c.req.header('x-forwarded-for')?.split(',')[0].trim() ?? 'local'

  function issueToken(userId: string, kind: 'device' | 'browser', label: string | null) {
    const token = `tg_${randomToken(32)}`
    db.run('INSERT INTO auth_tokens (token_hash, user_id, kind, label, created_at) VALUES (?,?,?,?,?)', [sha256(token), userId, kind, label, nowIso()])
    return token
  }

  // ---------- public ----------
  app.get('/api/health', c => c.json({ ok: true, time: nowIso() }))

  app.post('/api/auth/register', async c => {
    if (!registerLimit(ip(c))) return c.json({ error: 'Too many requests' }, 429)
    const body = await c.req.json().catch(() => ({})) as { timeZone?: string; label?: string }
    const tz = body.timeZone && isValidTimeZone(body.timeZone) ? body.timeZone : 'UTC'
    const id = newId('usr')
    db.run(`INSERT INTO users (id, mode, time_zone, created_at) VALUES (?, 'real', ?, ?)`, [id, tz, nowIso()])
    return c.json({ token: issueToken(id, 'device', body.label?.slice(0, 60) ?? 'Even app'), userId: id })
  })

  app.post('/api/auth/pair', async c => {
    if (!pairLimit(ip(c))) return c.json({ error: 'Too many attempts; wait a minute' }, 429)
    const { code } = await c.req.json().catch(() => ({})) as { code?: string }
    const clean = (code ?? '').replace(/\D/g, '')
    const row = db.get<{ code_hash: string; user_id: string; expires_at: string; used_at: string | null }>('SELECT * FROM pairing_codes WHERE code_hash = ?', [sha256(clean)])
    if (!row || row.used_at || row.expires_at < nowIso()) return c.json({ error: 'That code is not valid. Create a new one in the Even app.' }, 400)
    db.run('UPDATE pairing_codes SET used_at = ? WHERE code_hash = ?', [nowIso(), row.code_hash])
    return c.json({ token: issueToken(row.user_id, 'browser', 'Browser') })
  })

  app.post('/api/demo/start', async c => {
    if (!registerLimit(ip(c))) return c.json({ error: 'Too many requests' }, 429)
    const body = await c.req.json().catch(() => ({})) as { timeZone?: string }
    const userId = createDemoUser(ctx, body.timeZone ?? 'UTC')
    return c.json({ token: issueToken(userId, 'browser', 'Demo'), userId })
  })

  // OAuth callbacks are public (the browser arrives from the provider) and are bound to a user by `state`.
  app.get('/oauth/notion/callback', async c => {
    const st = consumeState(c.req.query('state'), 'notion')
    if (!st) return c.redirect(`${cfg.publicBaseUrl}/#/connected/notion?error=state`)
    const code = c.req.query('code')
    if (!code || !cfg.notionClientId || !cfg.notionClientSecret || !ctx.cipher) return c.redirect(`${cfg.publicBaseUrl}/#/connected/notion?error=denied`)
    const res = await ctx.fetchImpl('https://api.notion.com/v1/oauth/token', {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${cfg.notionClientId}:${cfg.notionClientSecret}`).toString('base64')}`, 'Content-Type': 'application/json', 'Notion-Version': '2026-03-11' },
      body: JSON.stringify({ grant_type: 'authorization_code', code, redirect_uri: `${cfg.publicBaseUrl}/oauth/notion/callback` }),
    })
    if (!res.ok) { log.warn('notion token exchange failed', { status: res.status }); return c.redirect(`${cfg.publicBaseUrl}/#/connected/notion?error=exchange`) }
    const j = await res.json() as { access_token: string; refresh_token?: string | null; workspace_id?: string; workspace_name?: string; bot_id?: string }
    upsertNotion(st.user_id, 'oauth', j.access_token, j.refresh_token ?? null, j.workspace_id ?? null, j.workspace_name ?? null, j.bot_id ?? null)
    return c.redirect(`${cfg.publicBaseUrl}/#/connected/notion`)
  })

  app.get('/oauth/google/callback', async c => {
    const st = consumeState(c.req.query('state'), 'google')
    if (!st) return c.redirect(`${cfg.publicBaseUrl}/#/connected/calendar?error=state`)
    const code = c.req.query('code')
    if (!code || !cfg.googleClientId || !cfg.googleClientSecret || !ctx.cipher) return c.redirect(`${cfg.publicBaseUrl}/#/connected/calendar?error=denied`)
    const res = await ctx.fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: cfg.googleClientId, client_secret: cfg.googleClientSecret, redirect_uri: `${cfg.publicBaseUrl}/oauth/google/callback`, grant_type: 'authorization_code' }),
    })
    if (!res.ok) { log.warn('google token exchange failed', { status: res.status }); return c.redirect(`${cfg.publicBaseUrl}/#/connected/calendar?error=exchange`) }
    const j = await res.json() as { access_token: string; refresh_token?: string; expires_in: number; scope: string }
    const granted = j.scope.split(' ')
    if (!granted.includes(GOOGLE_SCOPES[0])) return c.redirect(`${cfg.publicBaseUrl}/#/connected/calendar?error=scope`)
    const now = nowIso()
    db.run(`INSERT INTO google_connections (user_id, access_token_enc, refresh_token_enc, expires_at, scopes, status, created_at, updated_at) VALUES (?,?,?,?,?,'connected',?,?)
      ON CONFLICT(user_id) DO UPDATE SET access_token_enc = excluded.access_token_enc, refresh_token_enc = COALESCE(excluded.refresh_token_enc, google_connections.refresh_token_enc),
      expires_at = excluded.expires_at, scopes = excluded.scopes, status = 'connected', last_error = NULL, updated_at = excluded.updated_at`,
    [st.user_id, ctx.cipher.encrypt(j.access_token), j.refresh_token ? ctx.cipher.encrypt(j.refresh_token) : null, new Date(Date.now() + j.expires_in * 1000).toISOString(), j.scope, now, now])
    return c.redirect(`${cfg.publicBaseUrl}/#/connected/calendar`)
  })

  function newState(userId: string, provider: string) {
    const state = randomToken(24)
    db.run('INSERT INTO oauth_states (state_hash, user_id, provider, expires_at) VALUES (?,?,?,?)', [sha256(state), userId, provider, new Date(Date.now() + 10 * 60_000).toISOString()])
    return state
  }
  function consumeState(state: string | undefined, provider: string) {
    if (!state) return null
    const row = db.get<{ state_hash: string; user_id: string; provider: string; expires_at: string; used_at: string | null }>('SELECT * FROM oauth_states WHERE state_hash = ?', [sha256(state)])
    if (!row || row.provider !== provider || row.used_at || row.expires_at < nowIso()) return null
    db.run('UPDATE oauth_states SET used_at = ? WHERE state_hash = ?', [nowIso(), row.state_hash])
    return row
  }
  function upsertNotion(userId: string, mode: 'oauth' | 'internal-token', token: string, refresh: string | null, wsId: string | null, wsName: string | null, botId: string | null) {
    if (!ctx.cipher) throw new ValidationError('Server is missing APP_ENCRYPTION_KEY; cannot store Notion credentials')
    const now = nowIso()
    db.run(`INSERT INTO notion_connections (user_id, mode, access_token_enc, refresh_token_enc, workspace_id, workspace_name, bot_id, status, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,'connected',?,?)
      ON CONFLICT(user_id) DO UPDATE SET mode = excluded.mode, access_token_enc = excluded.access_token_enc, refresh_token_enc = excluded.refresh_token_enc,
        workspace_id = excluded.workspace_id, workspace_name = excluded.workspace_name, bot_id = excluded.bot_id, status = 'connected', last_error = NULL, updated_at = excluded.updated_at`,
    [userId, mode, ctx.cipher.encrypt(token), refresh ? ctx.cipher.encrypt(refresh) : null, wsId, wsName, botId, now, now])
  }

  // ---------- authenticated ----------
  app.use('/api/*', async (c, next) => {
    const h = c.req.header('authorization') ?? ''
    const token = h.startsWith('Bearer ') ? h.slice(7).trim() : ''
    if (!token) return c.json({ error: 'Not signed in' }, 401)
    const row = db.get<{ user_id: string; last_used_at: string | null }>('SELECT user_id, last_used_at FROM auth_tokens WHERE token_hash = ? AND revoked_at IS NULL', [sha256(token)])
    if (!row) return c.json({ error: 'Session expired' }, 401)
    if (!row.last_used_at || Date.now() - new Date(row.last_used_at).getTime() > 3600_000) db.run('UPDATE auth_tokens SET last_used_at = ? WHERE token_hash = ?', [nowIso(), sha256(token)])
    c.set('userId', row.user_id)
    await next()
  })

  const uid = (c: Context<Env>) => c.get('userId')

  app.post('/api/auth/logout', c => {
    const token = (c.req.header('authorization') ?? '').slice(7).trim()
    db.run('UPDATE auth_tokens SET revoked_at = ? WHERE token_hash = ?', [nowIso(), sha256(token)])
    return c.json({ ok: true })
  })

  app.post('/api/auth/pair-code', c => {
    const code = String(Math.floor(100000 + Math.random() * 900000))
    db.run('INSERT OR REPLACE INTO pairing_codes (code_hash, user_id, expires_at) VALUES (?,?,?)', [sha256(code), uid(c), new Date(Date.now() + 10 * 60_000).toISOString()])
    return c.json({ code, expiresInSeconds: 600 })
  })

  app.get('/api/me', c => c.json(me(uid(c))))

  app.patch('/api/me', async c => {
    const b = await c.req.json() as Partial<{ timeZone: string; inputSourcePreference: 'glasses' | 'phone'; retainAudio: boolean; onboardingDone: boolean; displayName: string }>
    const userId = uid(c)
    if (b.timeZone !== undefined) { if (!isValidTimeZone(b.timeZone)) throw new ValidationError('Unknown time zone'); db.run('UPDATE users SET time_zone = ? WHERE id = ?', [b.timeZone, userId]) }
    if (b.inputSourcePreference) db.run('UPDATE users SET input_source_pref = ? WHERE id = ?', [b.inputSourcePreference === 'phone' ? 'phone' : 'glasses', userId])
    if (b.retainAudio !== undefined) db.run('UPDATE users SET retain_audio = ? WHERE id = ?', [b.retainAudio ? 1 : 0, userId])
    if (b.onboardingDone !== undefined) db.run('UPDATE users SET onboarding_done = ? WHERE id = ?', [b.onboardingDone ? 1 : 0, userId])
    if (b.displayName !== undefined) db.run('UPDATE users SET display_name = ? WHERE id = ?', [b.displayName.slice(0, 60) || null, userId])
    return c.json(me(userId))
  })

  function me(userId: string): MeDTO {
    const u = ctx.user(userId)
    const p = ctx.providers(u)
    const demo = u.mode === 'demo'
    const conn = ctx.notionConn(userId)
    const gc = db.get<{ status: string }>('SELECT status FROM google_connections WHERE user_id = ?', [userId])
    const counts = db.get<{ pending: number; failed: number }>(`SELECT
      SUM(CASE WHEN state IN ('queued','syncing') THEN 1 ELSE 0 END) pending, SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END) failed
      FROM sync_state WHERE user_id = ?`, [userId])!
    const notionReady = !!conn && conn.status === 'connected' && (conn.mode === 'simulated' || !!conn.parent_page_id)
    return {
      userId, mode: u.mode, displayName: u.display_name, timeZone: u.time_zone, simulatedNow: u.simulated_now,
      inputSourcePreference: u.input_source_pref, retainAudio: !!u.retain_audio, onboardingDone: !!u.onboarding_done,
      integrations: {
        notion: {
          configured: demo || !!(cfg.notionClientId && cfg.notionClientSecret) || (cfg.allowDevTokenNotion && !!cfg.notionInternalToken),
          connected: notionReady, mode: demo ? 'simulated' : conn ? 'live' : 'unavailable',
          label: demo ? 'Simulated Notion (demo)' : !conn ? 'Not connected' : conn.status === 'needs-reauth' ? 'Reconnect needed' : !conn.parent_page_id ? 'Choose a page' : `Connected${conn.workspace_name ? ` to ${conn.workspace_name}` : ''}`,
          detail: conn?.last_error ?? null, workspaceName: conn?.workspace_name ?? null,
          journalDatabaseUrl: conn?.journal_database_id && conn.mode !== 'simulated' ? `https://www.notion.so/${conn.journal_database_id.replace(/-/g, '')}` : null,
          ideasDatabaseUrl: conn?.ideas_database_id && conn.mode !== 'simulated' ? `https://www.notion.so/${conn.ideas_database_id.replace(/-/g, '')}` : null,
        },
        calendar: {
          configured: demo || !!(cfg.googleClientId && cfg.googleClientSecret), connected: demo || gc?.status === 'connected',
          mode: demo ? 'simulated' : gc ? 'live' : 'unavailable',
          label: demo ? 'Simulated calendar (demo)' : !gc ? 'Not connected (optional)' : gc.status === 'connected' ? 'Google Calendar connected (read-only)' : 'Reconnect needed',
        },
        ai: { configured: p.ai.live || demo, connected: p.ai.live || demo, mode: p.ai.live ? 'live' : 'simulated', label: p.ai.name },
        transcription: { configured: p.transcriber.available, connected: p.transcriber.available, mode: demo ? 'simulated' : p.transcriber.available ? 'live' : 'unavailable', label: p.transcriber.available ? p.transcriber.name : 'Not configured' },
        research: { configured: p.research.available, connected: p.research.available, mode: p.research.available ? 'live' : 'unavailable', label: p.research.available ? p.research.name : 'Unavailable', detail: p.research.unavailableReason },
      },
      pendingSync: counts.pending ?? 0, failedSync: counts.failed ?? 0,
    }
  }

  // ---------- threads ----------
  app.get('/api/threads', c => c.json(svc.listThreads(uid(c), c.req.query('archived') === '1')))
  app.post('/api/threads', async c => { const b = await c.req.json() as { title: string }; return c.json(svc.createThread(uid(c), b.title ?? '')) })
  app.get('/api/threads/:id', c => c.json(svc.threadDetail(uid(c), c.req.param('id'))))
  app.patch('/api/threads/:id', async c => c.json(svc.updateThread(uid(c), c.req.param('id'), await c.req.json())))
  app.post('/api/threads/:id/partner', async c => {
    const b = await c.req.json() as { action: 'build' | 'challenge'; focus?: string }
    try {
      return c.json(await svc.partner(uid(c), c.req.param('id'), b.action, b.focus ?? null))
    } catch (e) {
      if (e instanceof ValidationError || e instanceof NotFoundError) throw e
      log.warn('partner failed', { error: errMsg(e) })
      return c.json({ error: 'The thinking partner is unavailable right now. Your thread is saved.' }, 503)
    }
  })
  app.post('/api/threads/:id/decisions', async c => { svc.addDecision(uid(c), c.req.param('id'), (await c.req.json() as { text: string }).text ?? ''); return c.json({ ok: true }) })
  app.post('/api/threads/:id/research', async c => c.json(svc.startResearch(uid(c), c.req.param('id'), (await c.req.json() as { question: string }).question ?? '')))
  app.post('/api/threads/:id/resync', c => { getThread(db, uid(c), c.req.param('id')); svc.enqueueNotionThread(uid(c), c.req.param('id')); return c.json({ ok: true }) })
  app.get('/api/research/:id', c => c.json(svc.research(uid(c), c.req.param('id'))))
  app.patch('/api/suggestions/:id', async c => c.json(svc.setSuggestionStatus(uid(c), c.req.param('id'), (await c.req.json() as { status: 'proposed' | 'candidate' | 'rejected' | 'dismissed' }).status)))
  app.post('/api/suggestions/:id/adopt', c => c.json(svc.adoptSuggestion(uid(c), c.req.param('id'))))
  app.patch('/api/questions/:id', async c => { svc.setQuestionStatus(uid(c), c.req.param('id'), (await c.req.json() as { status: 'open' | 'resolved' }).status); return c.json({ ok: true }) })

  // ---------- recordings & captures ----------
  app.post('/api/recordings', async c => c.json(svc.startRecording(uid(c), await c.req.json() as RecordingStartRequest)))
  app.put('/api/recordings/:id/chunks/:seq', async c => {
    const buf = Buffer.from(await c.req.arrayBuffer())
    return c.json(svc.appendChunk(uid(c), c.req.param('id'), Number(c.req.param('seq')), buf))
  })
  app.post('/api/recordings/:id/finish', async c => c.json(await svc.finishRecording(uid(c), c.req.param('id'))))
  app.post('/api/recordings/:id/cancel', c => { svc.cancelRecording(uid(c), c.req.param('id')); return c.json({ ok: true }) })

  app.get('/api/captures', c => c.json(svc.listCaptures(uid(c))))
  app.get('/api/captures/:id', c => c.json(svc.capture(uid(c), c.req.param('id'))))
  app.get('/api/captures/:id/glance', c => c.json(svc.glance(uid(c), c.req.param('id'))))
  app.post('/api/captures/:id/move', async c => c.json(svc.moveCapture(uid(c), c.req.param('id'), (await c.req.json() as { threadId: string }).threadId)))
  app.post('/api/captures/:id/retry-transcription', c => { svc.retryTranscription(uid(c), c.req.param('id')); return c.json({ ok: true }) })
  app.post('/api/captures/:id/manual-transcript', async c => { svc.setManualTranscript(uid(c), c.req.param('id'), (await c.req.json() as { text: string }).text ?? ''); return c.json({ ok: true }) })
  app.post('/api/captures/:id/resync', c => { svc.capture(uid(c), c.req.param('id')); svc.enqueueNotionCapture(uid(c), c.req.param('id')); return c.json({ ok: true }) })

  // ---------- journal ----------
  app.get('/api/journal', c => c.json(svc.journalDays(uid(c))))
  app.get('/api/journal/prompts', async c => {
    const u = ctx.user(uid(c))
    const tz = c.req.query('tz') && isValidTimeZone(c.req.query('tz')!) ? c.req.query('tz')! : u.time_zone
    const date = c.req.query('date') ?? localDateOf(ctx.now(u), tz)
    return c.json(await svc.calendarPrompts(u.id, date, tz))
  })
  app.get('/api/journal/streak', c => {
    const u = ctx.user(uid(c))
    const tz = c.req.query('tz') && isValidTimeZone(c.req.query('tz')!) ? c.req.query('tz')! : u.time_zone
    return c.json({ days: svc.journalStreak(u.id, tz) })
  })
  app.get('/api/journal/reflect-prompt', async c => {
    const u = ctx.user(uid(c))
    const tz = c.req.query('tz') && isValidTimeZone(c.req.query('tz')!) ? c.req.query('tz')! : u.time_zone
    return c.json(await svc.reflectPrompt(u.id, localDateOf(ctx.now(u), tz), tz))
  })
  app.get('/api/journal/:date', c => c.json(svc.journalDay(uid(c), c.req.param('date'))))

  // ---------- sync status ----------
  app.get('/api/sync/jobs', c => {
    const jobs: SyncJobDTO[] = ctx.queue.pendingFor(uid(c)).map(j => ({
      id: j.id, kind: j.kind, label: JOB_LABELS[j.kind] ?? j.kind, status: j.status === 'done' ? 'done' : j.status,
      attempts: j.attempts, lastError: j.last_error, updatedAt: j.updated_at, runAfter: j.run_after,
    }))
    return c.json(jobs)
  })
  app.post('/api/sync/jobs/:id/retry', c => c.json({ ok: ctx.queue.retryNow(uid(c), c.req.param('id')) }))
  app.post('/api/sync/all', c => { svc.syncAll(uid(c)); return c.json({ ok: true }) })

  // ---------- integrations: Notion ----------
  app.get('/api/integrations/notion/oauth/start', c => {
    if (!cfg.notionClientId || !cfg.notionClientSecret) return c.json({ error: 'Notion OAuth is not configured on this server (NOTION_CLIENT_ID / NOTION_CLIENT_SECRET).' }, 400)
    if (ctx.user(uid(c)).mode === 'demo') return c.json({ error: 'Demo mode uses simulated Notion.' }, 400)
    const q = new URLSearchParams({ client_id: cfg.notionClientId, response_type: 'code', owner: 'user', redirect_uri: `${cfg.publicBaseUrl}/oauth/notion/callback`, state: newState(uid(c), 'notion') })
    return c.json({ url: `https://api.notion.com/v1/oauth/authorize?${q}` })
  })
  /** Developer-only path for local testing: use the server's internal integration token. */
  app.post('/api/integrations/notion/dev-token', c => {
    if (!cfg.allowDevTokenNotion || !cfg.notionInternalToken) return c.json({ error: 'No developer integration token is configured on this server.' }, 400)
    if (ctx.user(uid(c)).mode === 'demo') return c.json({ error: 'Demo mode uses simulated Notion.' }, 400)
    upsertNotion(uid(c), 'internal-token', cfg.notionInternalToken, null, null, 'Developer integration', null)
    if (cfg.notionParentPageId) db.run('UPDATE notion_connections SET parent_page_id = ? WHERE user_id = ?', [cfg.notionParentPageId, uid(c)])
    return c.json({ ok: true, parentPageId: cfg.notionParentPageId })
  })
  app.get('/api/integrations/notion/pages', async c => {
    const api = ctx.notion(uid(c))
    if (!api) return c.json({ error: 'Notion is not connected' }, 400)
    return c.json(await api.searchPages(c.req.query('q') ?? ''))
  })
  app.post('/api/integrations/notion/parent', async c => {
    const { pageId } = await c.req.json() as { pageId: string }
    const userId = uid(c)
    const conn = ctx.notionConn(userId)
    if (!conn || conn.mode === 'simulated') return c.json({ error: 'Connect Notion first' }, 400)
    if (!/^[0-9a-f-]{32,36}$/i.test(pageId ?? '')) throw new ValidationError('Pick a page from the list')
    db.run('UPDATE notion_connections SET parent_page_id = ?, journal_database_id = NULL, journal_data_source_id = NULL, ideas_database_id = NULL, ideas_data_source_id = NULL, updated_at = ? WHERE user_id = ?', [pageId, nowIso(), userId])
    db.run("DELETE FROM notion_mappings WHERE user_id = ?", [userId])
    try {
      await svc.notion.ensureDatabases(userId, svc.notion.api(userId))
    } catch (e) {
      return c.json({ error: `Could not create the databases: ${errMsg(e)}` }, 502)
    }
    svc.syncAll(userId)
    return c.json(me(userId))
  })
  app.post('/api/integrations/notion/disconnect', c => {
    db.run("UPDATE notion_connections SET status = 'disconnected', access_token_enc = NULL, refresh_token_enc = NULL, updated_at = ? WHERE user_id = ? AND mode != 'simulated'", [nowIso(), uid(c)])
    return c.json(me(uid(c)))
  })
  app.get('/api/integrations/notion/check', async c => {
    // Lightweight live check that the stored token works (used by setup and the smoke test).
    const api = ctx.notion(uid(c))
    if (!api) return c.json({ ok: false, error: 'Not connected' })
    try { const pages = await api.searchPages(''); return c.json({ ok: true, pagesVisible: pages.length, simulated: api.simulated }) } catch (e) { return c.json({ ok: false, error: errMsg(e) }) }
  })
  app.get('/api/integrations/notion/preview/:kind/:id', c => {
    // Demo-only: render what was written to simulated Notion.
    if (ctx.notionTarget(uid(c)) !== 'simulated-notion') return c.json({ error: 'Preview is only for simulated Notion' }, 400)
    const kind = c.req.param('kind') === 'journal' ? 'journal_day' : 'thread'
    let entityId = c.req.param('id')
    if (kind === 'journal_day') {
      const d = db.get<{ id: string }>('SELECT id FROM journal_days WHERE user_id = ? AND local_date = ?', [uid(c), entityId])
      if (!d) throw new NotFoundError()
      entityId = d.id
    } else getThread(db, uid(c), entityId)
    const pageId = svc.notion.pageId(kind, entityId)
    if (!pageId) return c.json({ page: null })
    return c.json({ page: { id: pageId, blocks: ctx.simulatedNotion(uid(c)).tree(pageId) } })
  })

  // ---------- integrations: Google Calendar ----------
  app.get('/api/integrations/google/oauth/start', c => {
    if (!cfg.googleClientId || !cfg.googleClientSecret) return c.json({ error: 'Google Calendar is not configured on this server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).' }, 400)
    const q = new URLSearchParams({
      client_id: cfg.googleClientId, redirect_uri: `${cfg.publicBaseUrl}/oauth/google/callback`, response_type: 'code', scope: GOOGLE_SCOPES.join(' '),
      access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state: newState(uid(c), 'google'),
    })
    return c.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${q}` })
  })
  app.get('/api/integrations/google/calendars', async c => {
    const cal = ctx.calendar(uid(c))
    if (!(cal instanceof GoogleCalendar)) return c.json({ error: 'Google Calendar is not connected' }, 400)
    const selected = JSON.parse(db.get<{ calendar_ids: string }>('SELECT calendar_ids FROM google_connections WHERE user_id = ?', [uid(c)])?.calendar_ids ?? '["primary"]') as string[]
    return c.json({ calendars: await cal.listCalendars(), selected })
  })
  app.put('/api/integrations/google/calendars', async c => {
    const { ids } = await c.req.json() as { ids: string[] }
    db.run('UPDATE google_connections SET calendar_ids = ?, updated_at = ? WHERE user_id = ?', [JSON.stringify((ids ?? []).slice(0, 5).map(String)), nowIso(), uid(c)])
    return c.json({ ok: true })
  })
  app.post('/api/integrations/google/disconnect', async c => {
    const row = db.get<{ access_token_enc: string }>('SELECT access_token_enc FROM google_connections WHERE user_id = ?', [uid(c)])
    if (row && ctx.cipher) {
      await ctx.fetchImpl(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(ctx.cipher.decrypt(row.access_token_enc))}`, { method: 'POST' }).catch(() => undefined)
    }
    db.run('DELETE FROM google_connections WHERE user_id = ?', [uid(c)])
    return c.json(me(uid(c)))
  })

  // ---------- demo controls (demo users only) ----------
  app.use('/api/demo/*', async (c, next) => {
    if (ctx.user(uid(c)).mode !== 'demo') return c.json({ error: 'Demo controls are only available in demo mode' }, 403)
    await next()
  })
  app.post('/api/demo/time', async c => { setDemoTime(ctx, uid(c), (await c.req.json() as { when: DemoTime }).when); return c.json(me(uid(c))) })
  app.post('/api/demo/step', async c => c.json(await runDemoStep(ctx, svc, uid(c), (await c.req.json() as { step: string }).step)))
  app.post('/api/demo/notion-outage', async c => {
    const { on } = await c.req.json() as { on: boolean }
    ctx.simulatedNotion(uid(c)).faults.outage = !!on
    if (!on) for (const j of ctx.queue.pendingFor(uid(c))) ctx.queue.retryNow(uid(c), j.id)
    return c.json({ outage: !!on })
  })
  app.get('/api/demo/state', c => c.json({ notionOutage: !!ctx.simulatedNotion(uid(c)).faults.outage }))

  // Unknown API routes
  app.all('/api/*', c => c.json({ error: 'Not found' }, 404))

  return app
}

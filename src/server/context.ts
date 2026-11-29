import path from 'node:path'
import fs from 'node:fs'
import type { Config } from './config.js'
import type { Db } from './db/db.js'
import { JobQueue } from './jobs/queue.js'
import type { AiProvider } from './ai/types.js'
import { FixtureAi } from './ai/fixture.js'
import { ClaudeAi } from './ai/claude.js'
import { type Transcriber, OpenAiCompatibleTranscriber, ScriptedTranscriber, UnavailableTranscriber } from './stt/stt.js'
import { ClaudeWebResearch, type ResearchProvider, UnavailableResearch } from './research/research.js'
import { TokenCipher } from './security/crypto.js'
import type { NotionApi } from './notion/api.js'
import { HttpNotionApi, NotionAuthError } from './notion/api.js'
import { SimulatedNotionApi } from './notion/sim.js'
import type { CalendarProvider } from './calendar/calendar.js'
import { DemoCalendar, GoogleCalendar } from './calendar/calendar.js'
import type { UserRow } from './repo.js'
import { getUser } from './repo.js'

export interface Providers {
  ai: AiProvider
  transcriber: Transcriber
  research: ResearchProvider
}

export interface NotionConnRow {
  user_id: string; mode: 'oauth' | 'internal-token' | 'simulated'; access_token_enc: string | null; refresh_token_enc: string | null
  workspace_id: string | null; workspace_name: string | null; bot_id: string | null; parent_page_id: string | null
  journal_database_id: string | null; journal_data_source_id: string | null; ideas_database_id: string | null
  ideas_data_source_id: string | null; status: string; last_error: string | null
}

/**
 * Everything a request or job needs. Real users get the configured live providers;
 * demo users always get deterministic, clearly-labelled simulated providers.
 */
export class AppContext {
  readonly queue: JobQueue
  readonly cipher: TokenCipher | null
  readonly audioDir: string
  private demoProviders: Providers
  private realProviders: Providers
  private simNotion = new Map<string, SimulatedNotionApi>()
  /** Optional override used by tests to inject a fake Notion for real-mode users. */
  notionOverride: ((userId: string) => NotionApi | null) | null = null
  calendarOverride: ((userId: string) => CalendarProvider | null) | null = null
  fetchImpl: typeof fetch = fetch

  constructor(readonly db: Db, readonly config: Config, overrides: Partial<Providers> = {}) {
    this.queue = new JobQueue(db)
    this.cipher = config.encryptionKey ? new TokenCipher(config.encryptionKey) : null
    this.audioDir = path.join(config.dataDir, 'audio')
    fs.mkdirSync(this.audioDir, { recursive: true })
    const fixture = new FixtureAi()
    this.demoProviders = {
      ai: fixture,
      transcriber: new ScriptedTranscriber(),
      research: new UnavailableResearch('Research uses live web search and is not available in demo mode. Nothing was searched.'),
    }
    const claude = config.anthropicApiKey ? new ClaudeAi(config.anthropicApiKey, config.anthropicModel) : null
    this.realProviders = {
      ai: overrides.ai ?? claude ?? fixture,
      transcriber: overrides.transcriber ?? (config.sttApiKey ? new OpenAiCompatibleTranscriber(config.sttApiKey, config.sttBaseUrl, config.sttModel) : new UnavailableTranscriber()),
      research: overrides.research ?? (claude && config.researchEnabled
        ? new ClaudeWebResearch(claude.anthropic, claude.modelId)
        : new UnavailableResearch(config.researchEnabled ? 'Research needs ANTHROPIC_API_KEY (Claude web search). Capture and other AI actions still work.' : 'Research is disabled on this server.')),
    }
  }

  user(userId: string): UserRow { return getUser(this.db, userId) }

  providers(user: UserRow | string): Providers {
    const u = typeof user === 'string' ? this.user(user) : user
    return u.mode === 'demo' ? this.demoProviders : this.realProviders
  }

  /** Server time, or the demo user's simulated clock. */
  now(user: UserRow | string): Date {
    const u = typeof user === 'string' ? this.user(user) : user
    return u.simulated_now ? new Date(u.simulated_now) : new Date()
  }

  notionConn(userId: string): NotionConnRow | undefined {
    return this.db.get<NotionConnRow>('SELECT * FROM notion_connections WHERE user_id = ?', [userId])
  }

  simulatedNotion(userId: string): SimulatedNotionApi {
    let s = this.simNotion.get(userId)
    if (!s) { s = new SimulatedNotionApi(this.db, userId); this.simNotion.set(userId, s) }
    return s
  }

  /** Returns a Notion client for the user's connection, or null if not connected. */
  notion(userId: string): NotionApi | null {
    if (this.notionOverride) return this.notionOverride(userId)
    const conn = this.notionConn(userId)
    if (!conn || conn.status === 'disconnected') return null
    if (conn.mode === 'simulated') return this.simulatedNotion(userId)
    if (!this.cipher || !conn.access_token_enc) return null
    const enc = conn.access_token_enc
    return new HttpNotionApi(async () => {
      if (conn.status === 'needs-reauth') throw new NotionAuthError('Reconnect Notion to continue syncing', 401, 'unauthorized', false)
      return this.cipher!.decrypt(enc)
    }, this.fetchImpl)
  }

  notionTarget(userId: string): 'notion' | 'simulated-notion' | 'none' {
    if (this.notionOverride) return this.notionOverride(userId)?.simulated ? 'simulated-notion' : 'notion'
    const conn = this.notionConn(userId)
    if (!conn || conn.status === 'disconnected') return 'none'
    return conn.mode === 'simulated' ? 'simulated-notion' : 'notion'
  }

  calendar(userId: string): CalendarProvider | null {
    if (this.calendarOverride) return this.calendarOverride(userId)
    const u = this.user(userId)
    if (u.mode === 'demo') return new DemoCalendar()
    const row = this.db.get<{ status: string }>('SELECT status FROM google_connections WHERE user_id = ?', [userId])
    if (!row || row.status === 'disconnected' || !this.cipher || !this.config.googleClientId || !this.config.googleClientSecret) return null
    return new GoogleCalendar(this.db, this.cipher, userId, this.config.googleClientId, this.config.googleClientSecret, this.fetchImpl)
  }
}

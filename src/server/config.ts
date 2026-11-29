import path from 'node:path'

/** All configuration comes from environment variables. See .env.example. Secrets never reach the client bundle. */
export interface Config {
  port: number
  publicBaseUrl: string
  dataDir: string
  encryptionKey: string | null
  anthropicApiKey: string | null
  anthropicModel: string
  sttApiKey: string | null
  sttBaseUrl: string
  sttModel: string
  notionClientId: string | null
  notionClientSecret: string | null
  notionInternalToken: string | null
  notionParentPageId: string | null
  googleClientId: string | null
  googleClientSecret: string | null
  researchEnabled: boolean
  workerEnabled: boolean
  staticDir: string | null
  allowDevTokenNotion: boolean
}

const env = (k: string) => {
  const v = process.env[k]
  return v && v.trim() ? v.trim() : null
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const port = Number(env('PORT') ?? 8787)
  const cfg: Config = {
    port,
    publicBaseUrl: (env('PUBLIC_BASE_URL') ?? `http://localhost:${port}`).replace(/\/$/, ''),
    dataDir: path.resolve(env('DATA_DIR') ?? './data'),
    encryptionKey: env('APP_ENCRYPTION_KEY'),
    anthropicApiKey: env('ANTHROPIC_API_KEY'),
    anthropicModel: env('ANTHROPIC_MODEL') ?? 'claude-opus-5-5',
    sttApiKey: env('STT_API_KEY'),
    sttBaseUrl: (env('STT_BASE_URL') ?? 'https://api.openai.com/v1').replace(/\/$/, ''),
    sttModel: env('STT_MODEL') ?? 'gpt-4o-transcribe',
    notionClientId: env('NOTION_CLIENT_ID'),
    notionClientSecret: env('NOTION_CLIENT_SECRET'),
    notionInternalToken: env('NOTION_INTERNAL_TOKEN'),
    notionParentPageId: env('NOTION_PARENT_PAGE_ID'),
    googleClientId: env('GOOGLE_CLIENT_ID'),
    googleClientSecret: env('GOOGLE_CLIENT_SECRET'),
    researchEnabled: (env('RESEARCH_ENABLED') ?? 'true') !== 'false',
    workerEnabled: (env('WORKER_ENABLED') ?? 'true') !== 'false',
    staticDir: env('STATIC_DIR') ?? path.resolve('./dist'),
    allowDevTokenNotion: (env('ALLOW_NOTION_INTERNAL_TOKEN') ?? 'true') !== 'false',
  }
  return { ...cfg, ...overrides }
}

// Minimal Notion REST client for API version 2026-03-11 (databases contain data sources;
// block insertion uses `position`). Verified against developers.notion.com — see docs/PLATFORM.md.

export const NOTION_VERSION = '2026-03-11'
export const NOTION_BASE = 'https://api.notion.com/v1'

export type NotionBlock = Record<string, unknown> & { type: string }
export interface AppendedBlock { id: string; type: string }
export interface ChildBlock { id: string; type: string; text: string; in_trash?: boolean }
export type Position = { type: 'start' } | { type: 'end' } | { type: 'after_block'; after_block: { id: string } }

export class NotionError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly retryable: boolean, readonly retryAfterMs: number | null = null) {
    super(message)
  }
}
export class NotionAuthError extends NotionError {}

export interface NotionApi {
  readonly simulated: boolean
  createDatabase(parentPageId: string, title: string, properties: Record<string, unknown>): Promise<{ databaseId: string; dataSourceId: string; url: string | null }>
  queryDataSourceByKey(dataSourceId: string, keyProperty: string, key: string): Promise<{ id: string; url: string | null } | null>
  createPage(dataSourceId: string, properties: Record<string, unknown>): Promise<{ id: string; url: string | null }>
  updatePage(pageId: string, body: { properties?: Record<string, unknown>; in_trash?: boolean }): Promise<void>
  appendChildren(blockId: string, children: NotionBlock[], position?: Position): Promise<AppendedBlock[]>
  listChildren(blockId: string): Promise<ChildBlock[]>
  updateBlock(blockId: string, body: Record<string, unknown>): Promise<void>
  deleteBlock(blockId: string): Promise<void>
  searchPages(query: string): Promise<{ id: string; title: string; url: string | null }[]>
}

type FetchLike = typeof fetch

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

export function plainText(richText: unknown): string {
  if (!Array.isArray(richText)) return ''
  return richText.map((t: { plain_text?: string; text?: { content?: string } }) => t.plain_text ?? t.text?.content ?? '').join('')
}

export function blockText(b: Record<string, unknown>): string {
  const body = b[b.type as string] as { rich_text?: unknown } | undefined
  return plainText(body?.rich_text)
}

export class HttpNotionApi implements NotionApi {
  readonly simulated = false
  private lastCall = 0

  constructor(private token: () => Promise<string>, private fetchImpl: FetchLike = fetch, private minIntervalMs = 350) {}

  private async req<T>(method: string, path: string, body?: unknown, opts: { idempotent?: boolean } = {}): Promise<T> {
    const idempotent = opts.idempotent ?? method === 'GET'
    for (let attempt = 0; ; attempt++) {
      // Client-side pacing below Notion's ~3 requests/second average limit.
      const wait = this.lastCall + this.minIntervalMs - Date.now()
      if (wait > 0) await sleep(wait)
      this.lastCall = Date.now()
      const res = await this.fetchImpl(`${NOTION_BASE}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${await this.token()}`,
          'Notion-Version': NOTION_VERSION,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      if (res.ok) return (res.status === 204 ? {} : await res.json()) as T
      const json = await res.json().catch(() => ({})) as { code?: string; message?: string }
      const code = json.code ?? 'unknown'
      const retryAfter = Number(res.headers.get('retry-after'))
      const retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null
      if (res.status === 401) throw new NotionAuthError('Notion authorization expired or was revoked', 401, code, false)
      // 429 means the request was not processed, so it is always safe to retry here.
      if (res.status === 429 && attempt < 3) { await sleep(retryAfterMs ?? 1000 * (attempt + 1)); continue }
      const transient = res.status === 429 || res.status === 409 || res.status >= 500
      // A 5xx on a write may still have been applied (Notion docs), so writes are NOT retried
      // blindly here; the sync layer re-reads the page and reconciles before writing again.
      if (transient && idempotent && attempt < 2) { await sleep(500 * 2 ** attempt); continue }
      throw new NotionError(`Notion ${method} ${path.split('?')[0]} failed: ${res.status} ${code} ${json.message ?? ''}`.trim(), res.status, code, transient, retryAfterMs)
    }
  }

  async createDatabase(parentPageId: string, title: string, properties: Record<string, unknown>) {
    const r = await this.req<{ id: string; url?: string; data_sources?: { id: string }[] }>('POST', '/databases', {
      parent: { type: 'page_id', page_id: parentPageId },
      title: [{ type: 'text', text: { content: title } }],
      initial_data_source: { properties },
    })
    let ds = r.data_sources?.[0]?.id
    if (!ds) {
      const full = await this.req<{ data_sources?: { id: string }[] }>('GET', `/databases/${r.id}`)
      ds = full.data_sources?.[0]?.id
    }
    if (!ds) throw new NotionError('Notion did not return a data source for the new database', 500, 'no_data_source', true)
    return { databaseId: r.id, dataSourceId: ds, url: r.url ?? null }
  }

  async queryDataSourceByKey(dataSourceId: string, keyProperty: string, key: string) {
    const r = await this.req<{ results: { id: string; url?: string; in_trash?: boolean }[] }>('POST', `/data_sources/${dataSourceId}/query`, {
      filter: { property: keyProperty, rich_text: { equals: key } }, page_size: 5,
    }, { idempotent: true })
    const hit = r.results.find(p => !p.in_trash)
    return hit ? { id: hit.id, url: hit.url ?? null } : null
  }

  async createPage(dataSourceId: string, properties: Record<string, unknown>) {
    const r = await this.req<{ id: string; url?: string }>('POST', '/pages', { parent: { type: 'data_source_id', data_source_id: dataSourceId }, properties })
    return { id: r.id, url: r.url ?? null }
  }

  async updatePage(pageId: string, body: { properties?: Record<string, unknown>; in_trash?: boolean }) {
    await this.req('PATCH', `/pages/${pageId}`, body, { idempotent: true })
  }

  async appendChildren(blockId: string, children: NotionBlock[], position?: Position) {
    const r = await this.req<{ results: { id: string; type: string }[] }>('PATCH', `/blocks/${blockId}/children`, { children, ...(position ? { position } : {}) })
    return r.results.map(b => ({ id: b.id, type: b.type }))
  }

  async listChildren(blockId: string) {
    const out: ChildBlock[] = []
    let cursor: string | undefined
    do {
      const r = await this.req<{ results: Record<string, unknown>[]; has_more: boolean; next_cursor: string | null }>(
        'GET', `/blocks/${blockId}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`)
      for (const b of r.results) out.push({ id: b.id as string, type: b.type as string, text: blockText(b), in_trash: b.in_trash as boolean | undefined })
      cursor = r.has_more && r.next_cursor ? r.next_cursor : undefined
    } while (cursor)
    return out
  }

  async updateBlock(blockId: string, body: Record<string, unknown>) {
    await this.req('PATCH', `/blocks/${blockId}`, body, { idempotent: true })
  }

  async deleteBlock(blockId: string) {
    try {
      await this.req('DELETE', `/blocks/${blockId}`, undefined, { idempotent: true })
    } catch (e) {
      if (e instanceof NotionError && e.status === 404) return // already gone
      throw e
    }
  }

  async searchPages(query: string) {
    const r = await this.req<{ results: Record<string, unknown>[] }>('POST', '/search', {
      query, filter: { property: 'object', value: 'page' }, page_size: 20,
    }, { idempotent: true })
    return r.results.map(p => {
      const props = (p.properties ?? {}) as Record<string, { type?: string; title?: unknown }>
      const titleProp = Object.values(props).find(v => v.type === 'title')
      return { id: p.id as string, title: plainText(titleProp?.title) || 'Untitled', url: (p.url as string) ?? null }
    })
  }
}

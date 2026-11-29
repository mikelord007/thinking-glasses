import { describe, expect, it } from 'vitest'
import { HttpNotionApi, NotionAuthError, NotionError, NOTION_VERSION } from '../../src/server/notion/api'

// Request-shape tests for the real Notion HTTP client using a recorded/mock fetch (no network).
function mockFetch(responses: { status: number; body?: unknown; headers?: Record<string, string> }[]) {
  const calls: { url: string; init: RequestInit }[] = []
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    const r = responses.shift() ?? { status: 200, body: {} }
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: r.headers })
  }) as unknown as typeof fetch
  return { f, calls }
}

describe('HttpNotionApi', () => {
  it('sends version, auth and the data-source model shapes', async () => {
    const { f, calls } = mockFetch([
      { status: 200, body: { id: 'db1', data_sources: [{ id: 'ds1' }], url: 'https://notion.so/db1' } },
      { status: 200, body: { id: 'p1' } },
      { status: 200, body: { results: [{ id: 'b1', type: 'heading_3' }] } },
    ])
    const api = new HttpNotionApi(async () => 'tok', f, 0)
    const db = await api.createDatabase('page1', 'Journal', { Name: { title: {} } })
    expect(db).toEqual({ databaseId: 'db1', dataSourceId: 'ds1', url: 'https://notion.so/db1' })
    await api.createPage('ds1', { Name: { title: [] } })
    await api.appendChildren('p1', [{ type: 'paragraph', paragraph: { rich_text: [] } }], { type: 'after_block', after_block: { id: 'x' } })
    const h = calls[0].init.headers as Record<string, string>
    expect(h['Notion-Version']).toBe(NOTION_VERSION)
    expect(h.Authorization).toBe('Bearer tok')
    expect(JSON.parse(calls[0].init.body as string).initial_data_source.properties.Name).toEqual({ title: {} })
    expect(JSON.parse(calls[1].init.body as string).parent).toEqual({ type: 'data_source_id', data_source_id: 'ds1' })
    expect(JSON.parse(calls[2].init.body as string).position).toEqual({ type: 'after_block', after_block: { id: 'x' } })
    expect(JSON.parse(calls[2].init.body as string).after).toBeUndefined()
  })

  it('retries 429 honouring Retry-After, but never blindly retries a failed write', async () => {
    const { f, calls } = mockFetch([
      { status: 429, body: { code: 'rate_limited' }, headers: { 'retry-after': '0' } },
      { status: 200, body: { results: [] } },
      { status: 503, body: { code: 'service_unavailable' } },
    ])
    const api = new HttpNotionApi(async () => 'tok', f, 0)
    await api.appendChildren('p', [])
    expect(calls).toHaveLength(2)
    await expect(api.appendChildren('p', [])).rejects.toBeInstanceOf(NotionError)
    expect(calls).toHaveLength(3) // the 503 write was not repeated by the client
  })

  it('maps 401 to an auth error (connection marked "reconnect needed")', async () => {
    const { f } = mockFetch([{ status: 401, body: { code: 'unauthorized' } }])
    await expect(new HttpNotionApi(async () => 't', f, 0).searchPages('')).rejects.toBeInstanceOf(NotionAuthError)
  })
})

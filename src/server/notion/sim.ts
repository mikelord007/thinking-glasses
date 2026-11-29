import { randomUUID } from 'node:crypto'
import type { Db } from '../db/db.js'
import { blockText, NotionError, type AppendedBlock, type ChildBlock, type NotionApi, type NotionBlock, type Position } from './api.js'

/**
 * In-database stand-in for the Notion API, used by demo mode and tests.
 * It mimics the subset of semantics the sync layer relies on (ids, ordering, positions,
 * nested children, trash). It is always labelled "simulated Notion" in the product.
 */
export interface SimFaults {
  /** Every call fails with 503 (Notion outage). */
  outage?: boolean
  /** The next N writes are applied but then reported as 503 (lost response). */
  lostResponses?: number
  /** The next N calls fail with 429. */
  rateLimited?: number
  /** All calls fail with 401. */
  unauthorized?: boolean
}

interface Row { id: string; object: string; parent_id: string | null; position: number; data: string; in_trash: number }

export class SimulatedNotionApi implements NotionApi {
  readonly simulated = true
  faults: SimFaults = {}
  calls = 0

  constructor(private db: Db, private userId: string) {}

  private gate(write: boolean) {
    this.calls++
    if (this.faults.unauthorized) throw new NotionError('Simulated 401', 401, 'unauthorized', false)
    if (this.faults.outage) throw new NotionError('Simulated Notion outage (503)', 503, 'service_unavailable', true)
    if (this.faults.rateLimited && this.faults.rateLimited > 0) {
      this.faults.rateLimited--
      throw new NotionError('Simulated rate limit', 429, 'rate_limited', true, 10)
    }
    return !!(write && this.faults.lostResponses && this.faults.lostResponses > 0)
  }
  private afterWrite(lose: boolean) {
    if (lose) { this.faults.lostResponses!--; throw new NotionError('Simulated 503 after write was applied', 503, 'service_unavailable', true) }
  }

  private insert(object: string, parentId: string | null, data: Record<string, unknown>, position: number): string {
    const id = randomUUID()
    this.db.run('INSERT INTO sim_notion_objects (id, user_id, object, parent_id, position, data, in_trash, created_at) VALUES (?,?,?,?,?,?,0,?)',
      [id, this.userId, object, parentId, position, JSON.stringify(data), new Date().toISOString()])
    return id
  }

  private children(parentId: string): Row[] {
    return this.db.all<Row>('SELECT * FROM sim_notion_objects WHERE parent_id = ? AND user_id = ? AND in_trash = 0 ORDER BY position', [parentId, this.userId])
  }

  private row(id: string): Row | undefined {
    return this.db.get<Row>('SELECT * FROM sim_notion_objects WHERE id = ? AND user_id = ?', [id, this.userId])
  }

  async createDatabase(parentPageId: string, title: string, properties: Record<string, unknown>) {
    const lose = this.gate(true)
    const dbId = this.insert('database', parentPageId, { title, properties }, Date.now())
    const dsId = this.insert('data_source', dbId, { properties }, 0)
    this.afterWrite(lose)
    return { databaseId: dbId, dataSourceId: dsId, url: `sim://notion/${dbId}` }
  }

  async queryDataSourceByKey(dataSourceId: string, keyProperty: string, key: string) {
    this.gate(false)
    const pages = this.children(dataSourceId).filter(r => r.object === 'page')
    for (const p of pages) {
      const props = JSON.parse(p.data).properties ?? {}
      const v = props[keyProperty]?.rich_text?.map((t: { text: { content: string } }) => t.text.content).join('')
      if (v === key) return { id: p.id, url: `sim://notion/${p.id}` }
    }
    return null
  }

  async createPage(dataSourceId: string, properties: Record<string, unknown>) {
    const lose = this.gate(true)
    const id = this.insert('page', dataSourceId, { properties }, Date.now())
    this.afterWrite(lose)
    return { id, url: `sim://notion/${id}` }
  }

  async updatePage(pageId: string, body: { properties?: Record<string, unknown>; in_trash?: boolean }) {
    const lose = this.gate(true)
    const r = this.row(pageId)
    if (!r) throw new NotionError('object_not_found', 404, 'object_not_found', false)
    const data = JSON.parse(r.data)
    data.properties = { ...data.properties, ...(body.properties ?? {}) }
    this.db.run('UPDATE sim_notion_objects SET data = ?, in_trash = ? WHERE id = ?', [JSON.stringify(data), body.in_trash ? 1 : r.in_trash, pageId])
    this.afterWrite(lose)
  }

  private insertTree(parentId: string, blocks: NotionBlock[], startPos: number): AppendedBlock[] {
    const out: AppendedBlock[] = []
    blocks.forEach((b, i) => {
      const body = { ...(b[b.type] as Record<string, unknown>) }
      const kids = (body.children as NotionBlock[] | undefined) ?? []
      delete body.children
      const id = this.insert('block', parentId, { type: b.type, [b.type]: body }, startPos + i)
      if (kids.length) this.insertTree(id, kids, 0)
      out.push({ id, type: b.type })
    })
    return out
  }

  async appendChildren(blockId: string, children: NotionBlock[], position?: Position) {
    const lose = this.gate(true)
    if (!this.row(blockId)) throw new NotionError('object_not_found', 404, 'object_not_found', false)
    if (children.length > 100) throw new NotionError('validation_error: too many children', 400, 'validation_error', false)
    const existing = this.children(blockId)
    let insertAt = existing.length
    if (position?.type === 'start') insertAt = 0
    if (position?.type === 'after_block') {
      const idx = existing.findIndex(r => r.id === position.after_block.id)
      if (idx < 0) throw new NotionError('validation_error: after_block not a child', 400, 'validation_error', false)
      insertAt = idx + 1
    }
    // Renumber positions to make room.
    const n = children.length
    existing.forEach((r, i) => {
      const pos = i < insertAt ? i : i + n
      this.db.run('UPDATE sim_notion_objects SET position = ? WHERE id = ?', [pos, r.id])
    })
    const out = this.insertTree(blockId, children, insertAt)
    this.afterWrite(lose)
    return out
  }

  async listChildren(blockId: string): Promise<ChildBlock[]> {
    this.gate(false)
    return this.children(blockId).map(r => {
      const d = JSON.parse(r.data)
      return { id: r.id, type: d.type ?? r.object, text: d.type ? blockText(d) : '' }
    })
  }

  async updateBlock(blockId: string, body: Record<string, unknown>) {
    const lose = this.gate(true)
    const r = this.row(blockId)
    if (!r) throw new NotionError('object_not_found', 404, 'object_not_found', false)
    const d = JSON.parse(r.data)
    for (const [k, v] of Object.entries(body)) if (k === d.type) d[k] = { ...d[k], ...(v as object) }
    this.db.run('UPDATE sim_notion_objects SET data = ? WHERE id = ?', [JSON.stringify(d), blockId])
    this.afterWrite(lose)
  }

  async deleteBlock(blockId: string) {
    const lose = this.gate(true)
    this.db.run('UPDATE sim_notion_objects SET in_trash = 1 WHERE id = ? AND user_id = ?', [blockId, this.userId])
    this.afterWrite(lose)
  }

  async searchPages(): Promise<{ id: string; title: string; url: string | null }[]> {
    this.gate(false)
    return [{ id: this.ensureRootPage(), title: 'Thinking Glasses (simulated workspace)', url: null }]
  }

  /** The simulated parent page under which demo databases are created. */
  ensureRootPage(): string {
    const r = this.db.get<{ id: string }>("SELECT id FROM sim_notion_objects WHERE user_id = ? AND object = 'root'", [this.userId])
    return r?.id ?? this.insert('root', null, { title: 'Simulated workspace' }, 0)
  }

  /** Test/demo helper: simulate the user typing their own block on a page. */
  async userWrites(parentId: string, text: string, afterId?: string): Promise<string> {
    const saved = this.faults; this.faults = {}
    try {
      const [b] = await this.appendChildren(parentId, [{ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: text } }] } }],
        afterId ? { type: 'after_block', after_block: { id: afterId } } : undefined)
      return b.id
    } finally { this.faults = saved }
  }

  /** Render a page tree for the companion's "simulated Notion" preview and for tests. */
  tree(id: string, depth = 0): { id: string; type: string; text: string; children: unknown[]; props?: Record<string, unknown> }[] {
    if (depth > 4) return []
    return this.children(id).map(r => {
      const d = JSON.parse(r.data)
      return { id: r.id, type: d.type ?? r.object, text: d.type ? blockText(d) : '', children: this.tree(r.id, depth + 1), props: d.properties }
    })
  }

  pagesOf(dataSourceId: string): { id: string; properties: Record<string, unknown> }[] {
    return this.children(dataSourceId).filter(r => r.object === 'page').map(r => ({ id: r.id, properties: JSON.parse(r.data).properties }))
  }
}

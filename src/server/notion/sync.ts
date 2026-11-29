import { formatLocalDateLong, formatLocalTime } from '../../shared/time.js'
import type { AppContext, NotionConnRow } from '../context.js'
import { nowIso, parseJsonArray } from '../db/db.js'
import { PermanentJobError } from '../jobs/queue.js'
import {
  type CaptureRow, type DecisionRow, type JournalDayRow, type QuestionRow, type ResearchRow, type SuggestionRow, type ThreadRow,
  getCapture, getThread,
} from '../repo.js'
import { sha256 } from '../security/crypto.js'
import type { NotionApi, NotionBlock } from './api.js'
import { NotionError } from './api.js'
import {
  bookmark, bullet, callout, captureHeading, dateProp, heading2, heading2Toggle, markerFor, numberProp, paragraph, paragraphs,
  rt, selectProp, textProp, titleProp, toggle,
} from './blocks.js'

export const KEY_PROP = 'Thinking Glasses ID'
const INTRO = 'Synced from Thinking Glasses. The app only updates the sections and capture entries it created; anything you write elsewhere on this page is left alone. Edits made in Notion are not synced back to the app.'

const SECTIONS = [
  { name: 'summary', title: 'Current understanding' },
  { name: 'decisions', title: 'Decisions' },
  { name: 'questions', title: 'Open questions' },
  { name: 'suggestions', title: 'AI suggestions' },
  { name: 'research', title: 'Research' },
] as const
type SectionName = typeof SECTIONS[number]['name']
const HISTORY_TITLE = 'Capture history'

const sectionMarker = (threadId: string, name: string) => `ref s-${threadId}-${name}`

export const JOURNAL_DB_PROPS = {
  Name: { title: {} },
  Date: { date: {} },
  Captures: { number: {} },
  [KEY_PROP]: { rich_text: {} },
}
export const IDEAS_DB_PROPS = {
  Name: { title: {} },
  Status: { select: { options: [{ name: 'Active', color: 'green' }, { name: 'Archived', color: 'gray' }] } },
  Captures: { number: {} },
  'Last capture': { date: {} },
  [KEY_PROP]: { rich_text: {} },
}

interface Mapping { notion_id: string; content_hash: string | null }

/**
 * One-way, idempotent sync from the app's durable records to Notion.
 * Ownership rule: the app edits/deletes only blocks whose ids it recorded in notion_mappings
 * (or that carry its own "ref" marker after a lost response). Everything else is user content.
 */
export class NotionSync {
  constructor(private ctx: AppContext) {}

  private get db() { return this.ctx.db }

  private getMap(kind: string, id: string, slot: string): Mapping | undefined {
    return this.db.get<Mapping>('SELECT notion_id, content_hash FROM notion_mappings WHERE entity_kind = ? AND entity_id = ? AND slot = ?', [kind, id, slot])
  }
  private setMap(userId: string, kind: string, id: string, slot: string, notionId: string, hash: string | null = null) {
    this.db.run(`INSERT INTO notion_mappings (user_id, entity_kind, entity_id, slot, notion_id, content_hash, updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(entity_kind, entity_id, slot) DO UPDATE SET notion_id = excluded.notion_id, content_hash = excluded.content_hash, updated_at = excluded.updated_at`,
    [userId, kind, id, slot, notionId, hash, nowIso()])
  }
  private delMap(kind: string, id: string, slot?: string) {
    if (slot) this.db.run('DELETE FROM notion_mappings WHERE entity_kind = ? AND entity_id = ? AND slot = ?', [kind, id, slot])
    else this.db.run('DELETE FROM notion_mappings WHERE entity_kind = ? AND entity_id = ?', [kind, id])
  }

  api(userId: string): NotionApi {
    const api = this.ctx.notion(userId)
    if (!api) throw new PermanentJobError('Notion is not connected')
    return api
  }

  async ensureDatabases(userId: string, api: NotionApi): Promise<NotionConnRow> {
    let conn = this.ctx.notionConn(userId)
    if (!conn) throw new PermanentJobError('Notion is not connected')
    let parent = conn.parent_page_id
    if (!parent && api.simulated) parent = this.ctx.simulatedNotion(userId).ensureRootPage()
    if (!parent) throw new PermanentJobError('Choose a Notion page for Thinking Glasses in Settings')
    if (!conn.journal_data_source_id) {
      const r = await api.createDatabase(parent, 'Thinking Glasses - Journal', JOURNAL_DB_PROPS)
      this.db.run('UPDATE notion_connections SET journal_database_id = ?, journal_data_source_id = ?, updated_at = ? WHERE user_id = ?', [r.databaseId, r.dataSourceId, nowIso(), userId])
    }
    conn = this.ctx.notionConn(userId)!
    if (!conn.ideas_data_source_id) {
      const r = await api.createDatabase(parent, 'Thinking Glasses - Ideas', IDEAS_DB_PROPS)
      this.db.run('UPDATE notion_connections SET ideas_database_id = ?, ideas_data_source_id = ?, updated_at = ? WHERE user_id = ?', [r.databaseId, r.dataSourceId, nowIso(), userId])
    }
    return this.ctx.notionConn(userId)!
  }

  /** Find-or-create a database page by stable key (safe to retry after a lost create response). */
  private async ensurePage(api: NotionApi, userId: string, kind: string, entityId: string, dsId: string, key: string, props: Record<string, unknown>): Promise<string> {
    const m = this.getMap(kind, entityId, 'page')
    if (m) return m.notion_id
    const found = await api.queryDataSourceByKey(dsId, KEY_PROP, key)
    const pageId = found?.id ?? (await api.createPage(dsId, { ...props, [KEY_PROP]: textProp(key) })).id
    this.setMap(userId, kind, entityId, 'page', pageId)
    return pageId
  }

  private async ensureIntro(api: NotionApi, userId: string, kind: string, entityId: string, pageId: string): Promise<string> {
    const m = this.getMap(kind, entityId, 'intro')
    if (m) return m.notion_id
    const kids = await api.listChildren(pageId)
    const hit = kids.find(k => k.type === 'callout' && k.text.startsWith('Synced from Thinking Glasses'))
    const id = hit?.id ?? (await api.appendChildren(pageId, [callout(INTRO)], { type: 'start' }))[0].id
    this.setMap(userId, kind, entityId, 'intro', id)
    return id
  }

  // ---------------- Journal ----------------

  async syncJournalCapture(userId: string, captureId: string) {
    const c = getCapture(this.db, userId, captureId)
    if (c.kind !== 'journal' || !c.journal_day_id) return
    const day = this.db.get<JournalDayRow>('SELECT * FROM journal_days WHERE id = ? AND user_id = ?', [c.journal_day_id, userId])!
    const api = this.api(userId)
    const conn = await this.ensureDatabases(userId, api)
    const pageId = await this.ensurePage(api, userId, 'journal_day', day.id, conn.journal_data_source_id!, `journal:${day.local_date}`, this.journalProps(day))
    const introId = await this.ensureIntro(api, userId, 'journal_day', day.id, pageId)
    await this.writeCaptureGroup(api, userId, c, pageId, introId, this.journalBlocks(c))
    await api.updatePage(pageId, { properties: this.journalProps(day) })
  }

  private journalProps(day: JournalDayRow) {
    const n = this.db.get<{ n: number }>("SELECT COUNT(*) n FROM captures WHERE journal_day_id = ? AND transcript_status = 'done'", [day.id])!.n
    const label = formatLocalDateLong(day.local_date)
    return { Name: titleProp(day.title ? `${label} - ${day.title}` : label), Date: dateProp(day.local_date), Captures: numberProp(n) }
  }

  private provenance(c: CaptureRow): string {
    const src = c.input_source === 'glasses' ? 'G2 glasses microphone' : c.input_source === 'phone' ? 'phone microphone (fallback)' : 'scripted demo line'
    return `Recorded ${formatLocalTime(c.recorded_at, c.time_zone)} (${c.time_zone}) via ${src}. Transcript by ${c.transcript_provider ?? 'unknown'}.`
  }

  journalBlocks(c: CaptureRow): NotionBlock[] {
    const time = formatLocalTime(c.recorded_at, c.time_zone)
    const head = captureHeading(`${time} - ${c.title ?? 'Entry'}`, markerFor(c.id))
    const prov = paragraph(this.provenance(c), { color: 'gray', italic: true })
    const body = c.cleaned_text && c.cleaned_status === 'done'
      ? paragraphs(c.cleaned_text)
      : [paragraph('Light cleaning was not available for this entry; the original transcript is below.', { color: 'gray' })]
    const transcript = paragraphs(c.transcript ?? '')
    return [head, prov, ...body.slice(0, 80), toggle('Original transcript (speech-to-text)', transcript)]
  }

  // ---------------- Ideas ----------------

  async syncIdeaCapture(userId: string, captureId: string) {
    const c = getCapture(this.db, userId, captureId)
    if (c.kind !== 'idea' || !c.thread_id) return
    const t = getThread(this.db, userId, c.thread_id)
    const api = this.api(userId)
    const { pageId, historyId } = await this.ensureThreadPage(api, userId, t)
    await this.writeCaptureGroup(api, userId, c, pageId, historyId, this.ideaCaptureBlocks(c))
    await api.updatePage(pageId, { properties: this.threadProps(t) })
  }

  ideaCaptureBlocks(c: CaptureRow): NotionBlock[] {
    const date = new Intl.DateTimeFormat('en-US', { timeZone: c.time_zone, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(c.recorded_at))
    const head = captureHeading(`${date}, ${formatLocalTime(c.recorded_at, c.time_zone)} - ${c.gist ?? 'Capture'}`, markerFor(c.id))
    const prov = paragraph(this.provenance(c) + (c.moved_from_thread_id ? ' Moved here from another thread.' : ''), { color: 'gray', italic: true })
    const paras = paragraphs(c.transcript ?? '')
    const long = paras.length > 3 || (c.transcript ?? '').length > 3000
    return long ? [head, prov, toggle('Transcript (speech-to-text)', paras)] : [head, prov, ...paras]
  }

  private threadProps(t: ThreadRow) {
    const s = this.db.get<{ n: number; last: string | null }>("SELECT COUNT(*) n, MAX(local_date) last FROM captures WHERE thread_id = ? AND transcript_status = 'done'", [t.id])!
    return {
      Name: titleProp(t.title), Status: selectProp(t.status === 'archived' ? 'Archived' : 'Active'), Captures: numberProp(s.n),
      ...(s.last ? { 'Last capture': dateProp(s.last) } : {}),
    }
  }

  private async ensureThreadPage(api: NotionApi, userId: string, t: ThreadRow): Promise<{ pageId: string; historyId: string; sectionIds: Record<SectionName, string> }> {
    const conn = await this.ensureDatabases(userId, api)
    const pageId = await this.ensurePage(api, userId, 'thread', t.id, conn.ideas_data_source_id!, `idea:${t.id}`, this.threadProps(t))
    const introId = await this.ensureIntro(api, userId, 'thread', t.id, pageId)
    const sectionIds = {} as Record<SectionName, string>
    const missing = SECTIONS.filter(s => !this.getMap('thread', t.id, `section:${s.name}`))
    const historyMissing = !this.getMap('thread', t.id, 'history')
    if (missing.length || historyMissing) {
      // Adopt sections that already exist (e.g. after a lost response) before creating new ones.
      const kids = await api.listChildren(pageId)
      for (const s of missing) {
        const hit = kids.find(k => k.type === 'heading_2' && k.text === s.title)
        if (hit) this.setMap(userId, 'thread', t.id, `section:${s.name}`, hit.id)
      }
      if (historyMissing) {
        const hit = kids.find(k => k.type === 'heading_2' && k.text === HISTORY_TITLE)
        if (hit) this.setMap(userId, 'thread', t.id, 'history', hit.id)
      }
      const stillMissing = SECTIONS.filter(s => !this.getMap('thread', t.id, `section:${s.name}`))
      const needHistory = !this.getMap('thread', t.id, 'history')
      const blocks: NotionBlock[] = [...stillMissing.map(s => heading2Toggle(s.title)), ...(needHistory ? [heading2(HISTORY_TITLE)] : [])]
      if (blocks.length) {
        const res = await api.appendChildren(pageId, blocks, { type: 'after_block', after_block: { id: introId } })
        stillMissing.forEach((s, i) => this.setMap(userId, 'thread', t.id, `section:${s.name}`, res[i].id))
        if (needHistory) this.setMap(userId, 'thread', t.id, 'history', res[res.length - 1].id)
      }
    }
    for (const s of SECTIONS) sectionIds[s.name] = this.getMap('thread', t.id, `section:${s.name}`)!.notion_id
    return { pageId, historyId: this.getMap('thread', t.id, 'history')!.notion_id, sectionIds }
  }

  /** Re-render app-managed sections of an idea page (summary, decisions, questions, suggestions, research). */
  async syncThreadState(userId: string, threadId: string) {
    const t = getThread(this.db, userId, threadId)
    const api = this.api(userId)
    let ensured = await this.ensureThreadPage(api, userId, t)
    await api.updatePage(ensured.pageId, { properties: this.threadProps(t) })
    const content = this.sectionContent(t)
    for (const s of SECTIONS) {
      try {
        await this.updateSection(api, userId, t.id, s.name, ensured.sectionIds[s.name], content[s.name])
      } catch (e) {
        // The user deleted our section heading in Notion: forget it, recreate it, and retry once.
        if (e instanceof NotionError && (e.status === 404 || e.code === 'validation_error')) {
          this.delMap('thread', t.id, `section:${s.name}`)
          this.delMap('thread', t.id, `section:${s.name}:content`)
          ensured = await this.ensureThreadPage(api, userId, t)
          await this.updateSection(api, userId, t.id, s.name, ensured.sectionIds[s.name], content[s.name])
        } else throw e
      }
    }
  }

  private async updateSection(api: NotionApi, userId: string, threadId: string, name: SectionName, sectionId: string, blocks: NotionBlock[]) {
    const hash = sha256(JSON.stringify(blocks))
    const slot = `section:${name}:content`
    const m = this.getMap('thread', threadId, slot)
    if (m && m.content_hash === hash) return
    const owned = new Set(m ? parseJsonArray(m.notion_id) : [])
    const marker = sectionMarker(threadId, name)
    const kids = await api.listChildren(sectionId)
    for (const k of kids) if (owned.has(k.id) || k.text.includes(marker)) await api.deleteBlock(k.id)
    const container: NotionBlock = {
      object: 'block', type: 'paragraph',
      paragraph: { rich_text: [...rt(`Updated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC by Thinking Glasses`, { color: 'gray', italic: true }), ...rt(`  ${marker}`, { color: 'gray' })], children: blocks.slice(0, 95) },
    }
    const res = await api.appendChildren(sectionId, [container], { type: 'start' })
    this.setMap(userId, 'thread', threadId, slot, JSON.stringify(res.map(r => r.id)), hash)
  }

  sectionContent(t: ThreadRow): Record<SectionName, NotionBlock[]> {
    const decisions = this.db.all<DecisionRow>('SELECT * FROM decisions WHERE thread_id = ? ORDER BY created_at', [t.id])
    const questions = this.db.all<QuestionRow>('SELECT * FROM open_questions WHERE thread_id = ? ORDER BY created_at', [t.id])
    const suggestions = this.db.all<SuggestionRow>("SELECT * FROM suggestions WHERE thread_id = ? AND status != 'dismissed' ORDER BY created_at", [t.id])
    const research = this.db.all<ResearchRow>("SELECT * FROM research WHERE thread_id = ? AND status = 'done' ORDER BY created_at", [t.id])
    const none = (s: string) => [paragraph(s, { color: 'gray' })]
    const label: Record<string, string> = { proposed: 'Proposed', candidate: 'Saved as candidate', rejected: 'Rejected', adopted: 'Adopted as decision by you' }
    return {
      summary: t.summary ? paragraphs(t.summary) : none('No summary yet.'),
      decisions: decisions.length ? decisions.map(d => bullet([
        ...rt(d.text, d.superseded_by_id ? { color: 'gray' } : {}),
        ...rt(d.superseded_by_id ? '  (superseded)' : d.origin === 'promoted-suggestion' ? '  (from an AI suggestion you adopted)' : '', { color: 'gray' }),
      ])) : none('No explicit decisions yet. Tentative ideas stay in the summary until you decide.'),
      questions: questions.length ? questions.map(q => bullet([...rt(q.text, q.status === 'resolved' ? { color: 'gray' } : {}), ...rt(q.status === 'resolved' ? '  (resolved)' : '', { color: 'gray' })])) : none('No open questions.'),
      suggestions: suggestions.length ? suggestions.map(s => bullet([
        ...rt(`[${label[s.status] ?? s.status}] `, { bold: true }), ...rt(`${s.action === 'challenge' ? 'Challenge' : 'Build on'}: ${s.text}`),
        ...rt(` - AI suggestion (${s.provider})`, { color: 'gray' }),
      ])) : none('No AI suggestions yet.'),
      research: research.length ? research.flatMap(r => {
        const findings = JSON.parse(r.findings) as { statement: string; kind: string }[]
        const sources = JSON.parse(r.sources) as { url: string }[]
        return [
          bullet([...rt(`${r.question} `, { bold: true }), ...rt(r.takeaway ?? '')]),
          ...findings.slice(0, 6).map(f => bullet(rt(`${f.kind === 'evidence' ? 'Evidence' : f.kind === 'inference' ? 'Inference' : 'Uncertain'}: ${f.statement}`))),
          ...sources.slice(0, 5).map(s => bookmark(s.url)),
        ]
      }) : none('No research yet.'),
    }
  }

  // ---------------- capture groups (shared) ----------------

  /**
   * Append (once) the blocks for one capture, in chronological position after earlier captures.
   * Retries are safe: an existing mapping short-circuits; a lost response is detected via the ref marker.
   */
  private async writeCaptureGroup(api: NotionApi, userId: string, c: CaptureRow, pageId: string, fallbackAnchorId: string, blocks: NotionBlock[]) {
    const pageMap = this.getMap('capture', c.id, 'page')
    const groupMap = this.getMap('capture', c.id, 'group')
    if (groupMap && pageMap?.notion_id === pageId) return
    if (groupMap && pageMap && pageMap.notion_id !== pageId) {
      // Capture was moved to another destination: remove only the blocks we wrote on the old page.
      for (const id of parseJsonArray(groupMap.notion_id)) await api.deleteBlock(id)
      this.delMap('capture', c.id)
    }
    const kids = await api.listChildren(pageId)
    const idx = kids.findIndex(k => k.text.includes(markerFor(c.id)))
    let ids: string[]
    if (idx >= 0) {
      ids = kids.slice(idx, idx + blocks.length).map(k => k.id)
    } else {
      const present = new Set(kids.map(k => k.id))
      const earlier = this.db.all<{ id: string }>(`SELECT c.id FROM captures c JOIN notion_mappings m ON m.entity_kind = 'capture' AND m.entity_id = c.id AND m.slot = 'page'
        WHERE m.notion_id = ? AND c.recorded_at <= ? AND c.id != ? ORDER BY c.recorded_at DESC`, [pageId, c.recorded_at, c.id])
      let anchor = fallbackAnchorId
      for (const e of earlier) {
        const g = this.getMap('capture', e.id, 'group')
        const last = g ? parseJsonArray(g.notion_id).at(-1) : undefined
        if (last && present.has(last)) { anchor = last; break }
      }
      if (!present.has(anchor)) anchor = fallbackAnchorId
      const res = await api.appendChildren(pageId, blocks, present.has(anchor) ? { type: 'after_block', after_block: { id: anchor } } : undefined)
      ids = res.map(r => r.id)
    }
    this.setMap(userId, 'capture', c.id, 'page', pageId)
    this.setMap(userId, 'capture', c.id, 'group', JSON.stringify(ids))
  }

  async archiveThread(userId: string, threadId: string) {
    const t = getThread(this.db, userId, threadId)
    const m = this.getMap('thread', t.id, 'page')
    if (!m) return
    await this.api(userId).updatePage(m.notion_id, { properties: this.threadProps(t) })
  }

  pageId(kind: 'thread' | 'journal_day', id: string): string | null {
    return this.getMap(kind, id, 'page')?.notion_id ?? null
  }

  pageUrl(userId: string, kind: 'thread' | 'journal_day', id: string): string | null {
    const pid = this.pageId(kind, id)
    if (!pid || this.ctx.notionTarget(userId) !== 'notion') return null
    return `https://www.notion.so/${pid.replace(/-/g, '')}`
  }
}

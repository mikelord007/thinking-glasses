import type { NotionBlock } from './api.js'

// Notion limits (developers.notion.com/reference/request-limits): 2000 chars per rich text
// content, 100 elements per rich text / children array, two nesting levels per append.
export const RICH_TEXT_MAX = 2000
export const CHILDREN_MAX = 100

type Annot = { color?: string; italic?: boolean; bold?: boolean; code?: boolean }

export function rt(text: string, annotations: Annot = {}, link?: string) {
  const parts: { type: 'text'; text: { content: string; link?: { url: string } | null }; annotations?: Annot }[] = []
  for (let i = 0; i < Math.max(1, text.length); i += RICH_TEXT_MAX) {
    parts.push({ type: 'text', text: { content: text.slice(i, i + RICH_TEXT_MAX), ...(link ? { link: { url: link } } : {}) }, ...(Object.keys(annotations).length ? { annotations } : {}) })
  }
  return parts.slice(0, 100)
}

/** Split long text into paragraph blocks, each under the rich-text limit, preferring paragraph/sentence boundaries. */
export function paragraphs(text: string, maxLen = 1900): NotionBlock[] {
  const chunks: string[] = []
  for (const para of text.split(/\n{2,}/)) {
    let rest = para.trim()
    while (rest.length > maxLen) {
      let cut = rest.lastIndexOf('. ', maxLen)
      if (cut < maxLen / 2) cut = rest.lastIndexOf(' ', maxLen)
      if (cut <= 0) cut = maxLen
      chunks.push(rest.slice(0, cut + 1).trim())
      rest = rest.slice(cut + 1).trim()
    }
    if (rest) chunks.push(rest)
  }
  return chunks.map(c => paragraph(c))
}

export const paragraph = (text: string, a: Annot = {}): NotionBlock => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: rt(text, a) } })
export const bullet = (richText: ReturnType<typeof rt>): NotionBlock => ({ object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: richText } })
export const divider = (): NotionBlock => ({ object: 'block', type: 'divider', divider: {} })
export const bookmark = (url: string): NotionBlock => ({ object: 'block', type: 'bookmark', bookmark: { url, caption: [] } })
export const callout = (text: string): NotionBlock => ({
  object: 'block', type: 'callout', callout: { rich_text: rt(text), icon: { type: 'emoji', emoji: '🔁' }, color: 'gray_background' },
})
export const heading2Toggle = (text: string, children: NotionBlock[] = []): NotionBlock => ({
  object: 'block', type: 'heading_2', heading_2: { rich_text: rt(text), is_toggleable: true, ...(children.length ? { children } : {}) },
})
export const heading2 = (text: string): NotionBlock => ({ object: 'block', type: 'heading_2', heading_2: { rich_text: rt(text) } })
export const toggle = (text: string, children: NotionBlock[]): NotionBlock => ({
  object: 'block', type: 'toggle', toggle: { rich_text: rt(text), children: children.slice(0, CHILDREN_MAX) },
})

/**
 * Capture group heading. The trailing gray "ref" marker lets the sync layer recognise a
 * group it already wrote if a previous request succeeded but its response was lost.
 */
export const captureHeading = (label: string, marker: string): NotionBlock => ({
  object: 'block', type: 'heading_3',
  heading_3: { rich_text: [...rt(label), ...rt(`  ${marker}`, { color: 'gray' })] },
})

export const markerFor = (captureId: string) => `ref ${captureId}`

// Property builders (data source schema defined in sync.ts)
export const titleProp = (s: string) => ({ title: rt(s.slice(0, 200)) })
export const textProp = (s: string) => ({ rich_text: rt(s.slice(0, 1900)) })
export const dateProp = (start: string) => ({ date: { start } })
export const numberProp = (n: number) => ({ number: n })
export const selectProp = (name: string) => ({ select: { name } })

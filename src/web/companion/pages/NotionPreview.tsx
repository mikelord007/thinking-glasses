import { useState } from 'preact/hooks'
import type { PreviewBlock } from '../../api'
import { api, useData } from '../ui'

/** Demo only: shows what the app wrote to the simulated Notion workspace. */
export function NotionPreview({ kind, id }: { kind: 'thread' | 'journal'; id: string }) {
  const [open, setOpen] = useState(false)
  const { data } = useData(() => open ? api().notionPreview(kind, id) : Promise.resolve(null), [open, kind, id], open ? 5000 : undefined)
  return (
    <section class="section notion-preview">
      <div class="section-head">
        <h2>Simulated Notion page</h2>
        <button class="btn btn-quiet" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
      </div>
      <p class="muted small">Demo mode writes to a simulated Notion workspace stored by this server. Nothing is sent to notion.so.</p>
      {open && (data?.page ? <div class="np-page">{data.page.blocks.map(b => <Block key={b.id} b={b} />)}</div> : <p class="muted">Not written yet.</p>)}
    </section>
  )
}

function Block({ b }: { b: PreviewBlock }) {
  const kids = b.children.length ? <div class="np-kids">{b.children.map(k => <Block key={k.id} b={k} />)}</div> : null
  const text = b.text.replace(/\s+ref (cap_|s-)\S+$/, '')
  switch (b.type) {
    case 'heading_2': return <div><h3 class="np-h2">{text}</h3>{kids}</div>
    case 'heading_3': return <div><h4 class="np-h3">{text}</h4>{kids}</div>
    case 'callout': return <div class="np-callout">{text}{kids}</div>
    case 'bulleted_list_item': return <div class="np-li">• {text}{kids}</div>
    case 'toggle': return <details class="np-toggle"><summary>{text}</summary>{kids}</details>
    case 'bookmark': return <div class="np-li">🔗 bookmark</div>
    default: return <div class="np-p">{text}{kids}</div>
  }
}

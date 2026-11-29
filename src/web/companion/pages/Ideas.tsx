import { useState } from 'preact/hooks'
import type { MeDTO, ResearchDTO, ResumeCard, SuggestionDTO, ThreadDetailDTO } from '../../../shared/types'
import { api, Button, Empty, ErrorNote, formatDate, Loading, Menu, Section, SyncBadge, useData, useToast } from '../ui'
import { CaptureItem } from './CaptureItem'
import { NotionPreview } from './NotionPreview'

export function ResumeCardView({ card }: { card: ResumeCard }) {
  return (
    <dl class="resume" aria-label="Where you left off">
      <div><dt>To do</dt><dd>{card.decided ?? <span class="muted">Nothing yet</span>}</dd></div>
      <div><dt>Open</dt><dd>{card.open ?? <span class="muted">No open question</span>}</dd></div>
      <div><dt>Latest</dt><dd>{card.latest ?? <span class="muted">No captures yet</span>}</dd></div>
      <p class="resume-meta">{card.meta}</p>
    </dl>
  )
}

export function IdeasPage({ me }: { me: MeDTO }) {
  const [showArchived, setShowArchived] = useState(false)
  const { data, error, reload } = useData(() => api().threads(showArchived), [showArchived], 10000)
  const [title, setTitle] = useState('')
  return (
    <div>
      <h1 class="page-title">Ideas</h1>
      <p class="lede">Each idea is one thread you keep adding to, across days.</p>
      <form class="row add-thread" onSubmit={async e => { e.preventDefault(); if (!title.trim()) return; await api().createThread(title); setTitle(''); reload() }}>
        <label for="new-thread" class="sr-only">New idea name</label>
        <input id="new-thread" class="input" placeholder="Start a new idea" value={title} onInput={e => setTitle((e.target as HTMLInputElement).value)} />
        {title.trim() && <Button type="submit" kind="primary">Create idea</Button>}
      </form>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {!data ? <Loading /> : data.length === 0 ? (
        <Empty title="No ideas yet">
          <p>Name one above, or on the glasses choose Ideas, then New idea, and start talking. It is named from what you say.</p>
        </Empty>
      ) : (
        <ul class="thread-list">
          {data.map(t => (
            <li key={t.id}>
              <a href={`#/thread/${t.id}`}>
                <span class="thread-title">{t.title}</span>
                <span class="muted">{t.captureCount} capture{t.captureCount === 1 ? '' : 's'}{t.lastCaptureAt ? `, last ${formatDate(t.lastCaptureAt, me.timeZone)}` : ''}{t.status === 'archived' ? ', archived' : ''}</span>
              </a>
              {t.sync.state !== 'synced' && t.captureCount > 0 && <SyncBadge sync={t.sync} compact />}
            </li>
          ))}
        </ul>
      )}
      <p class="list-foot"><button class="link" onClick={() => setShowArchived(!showArchived)}>{showArchived ? 'Hide archived ideas' : 'Show archived ideas'}</button></p>
    </div>
  )
}

export function ThreadPage({ id, me }: { id: string; me: MeDTO }) {
  const { data: t, error, reload } = useData(() => api().thread(id), [id], 6000)
  const { data: threads } = useData(() => api().threads(), [id])
  const { toast, node } = useToast()
  const [renaming, setRenaming] = useState<string | null>(null)
  const [decision, setDecision] = useState<string | null>(null)
  const [question, setQuestion] = useState('')
  const [partnerBusy, setPartnerBusy] = useState<string | null>(null)
  const [partnerError, setPartnerError] = useState<string | null>(null)
  if (error && !t) return <ErrorNote error={error} onRetry={reload} />
  if (!t) return <Loading />
  const proposed = t.suggestions.filter(s => s.status === 'proposed')
  const others = t.suggestions.filter(s => s.status !== 'proposed' && s.status !== 'dismissed')
  const canResearch = me.integrations.research.connected
  const archived = t.status === 'archived'

  async function runPartner(action: 'build' | 'challenge') {
    setPartnerBusy(action); setPartnerError(null)
    try { await api().partner(id, action); reload() } catch (e) { setPartnerError(e instanceof Error ? e.message : String(e)) } finally { setPartnerBusy(null) }
  }

  return (
    <div class="thread">
      <p class="crumb"><a href="#/ideas">‹ Ideas</a></p>
      <header class="thread-head">
        {renaming === null ? (
          <div>
            <h1 class="page-title">{t.title}{archived && <span class="pill">Archived</span>}</h1>
            <SyncBadge sync={t.sync} />
          </div>
        ) : (
          <form class="row" onSubmit={async e => { e.preventDefault(); if (renaming.trim()) await api().updateThread(id, { title: renaming }); setRenaming(null); reload() }}>
            <label for="rename" class="sr-only">Idea name</label>
            <input id="rename" class="input input-lg" value={renaming} autoFocus onInput={e => setRenaming((e.target as HTMLInputElement).value)}
              onKeyDown={e => { if (e.key === 'Escape') setRenaming(null) }} />
            <Button type="submit" kind="primary">Save name</Button>
          </form>
        )}
        {renaming === null && (
          <Menu label="Idea options" items={[
            { label: 'Rename', onSelect: () => setRenaming(t.title) },
            { label: archived ? 'Unarchive' : 'Archive', onSelect: async () => { await api().updateThread(id, { status: archived ? 'active' : 'archived' }); reload(); toast(archived ? 'Unarchived' : 'Archived') } },
          ]} />
        )}
      </header>

      {(
        <section aria-label="Where you left off">
          <ResumeCardView card={t.resume} />
          {t.summary && <p class="summary">{t.summary}</p>}
          {t.summaryStatus === 'updating' && <p class="muted small" role="status">Updating the summary…</p>}
          {t.summaryStatus === 'failed' && <p class="warn small">The summary update failed and will retry.</p>}
          {t.summary && (
            <details class="history fold">
              <summary>About this summary</summary>
              <p class="muted small" style="margin-top:.5rem">Written by {me.integrations.ai.label} from your captures. It may be imperfect; your original words are kept below.</p>
              {t.summaryHistory.length > 1 && (
                <ol>
                  {t.summaryHistory.slice(1).map(v => (
                    <li key={v.version}><span class="muted small">Version {v.version}, {formatDate(v.createdAt, me.timeZone)}, from {v.sourceCaptureIds.length} capture{v.sourceCaptureIds.length === 1 ? '' : 's'}</span><p>{v.summary}</p></li>
                  ))}
                </ol>
              )}
            </details>
          )}
        </section>
      )}

      {(
        <Section title="Actionable items" id="decisions" aside={decision === null ? <button class="link" onClick={() => setDecision('')}>Add</button> : null}>
          {t.decisions.length === 0 && decision === null && <p class="muted">Nothing to act on yet. Anything you say you could do shows up here.</p>}
          <ul class="items">
            {t.decisions.map(d => (
              <li key={d.id} class={d.supersededById ? 'superseded' : ''}>
                <span class="item-main">
                  <span class="item-text">{d.text}</span>
                  <span class="muted small">
                    {d.origin === 'user-capture' ? 'You said' : d.origin === 'promoted-suggestion' ? 'You adopted an AI suggestion' : 'You added this'}
                    {d.evidenceQuote ? `: “${d.evidenceQuote}”` : ''}{d.supersededById ? ' (superseded)' : ''}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {decision !== null && (
            <form class="row add-line" onSubmit={async e => { e.preventDefault(); if (decision.trim()) { await api().addDecision(id, decision); reload() } setDecision(null) }}>
              <label for="add-decision" class="sr-only">Actionable item</label>
              <input id="add-decision" class="input" placeholder="Something to do" value={decision} autoFocus onInput={e => setDecision((e.target as HTMLInputElement).value)}
                onKeyDown={e => { if (e.key === 'Escape') setDecision(null) }} />
              <Button type="submit" kind="primary">Add item</Button>
            </form>
          )}
        </Section>
      )}

      {t.openQuestions.length > 0 && (
        <Section title="Open questions" id="questions">
          <ul class="items">
            {t.openQuestions.map(q => (
              <li key={q.id} class={q.status === 'resolved' ? 'superseded' : ''}>
                <span class="item-main"><span class="item-text">{q.text}</span></span>
                <span class="item-actions">
                  {q.status === 'open' && canResearch && <button class="link" onClick={async () => { await api().research(id, q.text); reload(); toast('Research started') }}>Research</button>}
                  <button class="link" onClick={async () => { await api().setQuestion(q.id, q.status === 'open' ? 'resolved' : 'open'); reload() }}>{q.status === 'open' ? 'Resolve' : 'Reopen'}</button>
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {t.captures.length > 0 && (
        <Section title="Thinking partner" id="partner">
          <div class="row">
            <Button disabled={!!partnerBusy} onClick={() => runPartner('build')}>{partnerBusy === 'build' ? 'Thinking…' : 'Build on this'}</Button>
            <Button disabled={!!partnerBusy} onClick={() => runPartner('challenge')}>{partnerBusy === 'challenge' ? 'Thinking…' : 'Challenge this'}</Button>
          </div>
          {partnerError && <ErrorNote error={partnerError} />}
          {proposed.map(s => <Suggestion key={s.id} s={s} onChange={reload} toast={toast} />)}
          {others.length > 0 && (
            <details class="history fold" open={proposed.length === 0} style="margin-top:1rem">
              <summary>Earlier suggestions ({others.length})</summary>
              {others.map(s => <Suggestion key={s.id} s={s} onChange={reload} toast={toast} />)}
            </details>
          )}
        </Section>
      )}

      {(canResearch || t.research.length > 0) && (
        <Section title="Research" id="research">
          {canResearch && (
            <form class="row" onSubmit={async e => { e.preventDefault(); if (!question.trim()) return; await api().research(id, question); setQuestion(''); reload() }}>
              <label for="rq" class="sr-only">Question to research</label>
              <input id="rq" class="input" placeholder="Ask a question to research on the web" value={question} onInput={e => setQuestion((e.target as HTMLInputElement).value)} />
              {question.trim() && <Button type="submit" kind="primary">Research</Button>}
            </form>
          )}
          {t.research.map(r => <Research key={r.id} r={r} />)}
        </Section>
      )}

      <Section title="Everything you said" id="history">
        {t.captures.length === 0 && <p class="muted">No thoughts yet. On the glasses: Ideas, then {t.title}, then Add a thought.</p>}
        <div class="timeline">
          {t.captures.map(c => <CaptureItem key={c.id} c={c} threads={threads ?? undefined} onChange={reload} />)}
        </div>
      </Section>

      {t.sync.target === 'simulated-notion' && <NotionPreview kind="thread" id={t.id} />}
      {node}
    </div>
  )
}

const STATUS_LABEL: Record<SuggestionDTO['status'], string> = {
  proposed: '', candidate: 'saved as candidate', rejected: 'rejected', dismissed: 'dismissed', adopted: 'added to your items',
}

function Suggestion({ s, onChange, toast }: { s: SuggestionDTO; onChange: () => void; toast: (m: string) => void }) {
  const [confirm, setConfirm] = useState(false)
  const set = (status: 'candidate' | 'rejected') => async () => { await api().setSuggestion(s.id, status); onChange() }
  return (
    <article class={`suggestion s-${s.status}`}>
      <header>{s.action === 'challenge' ? 'Challenge' : 'Build on'} from {s.provider}{STATUS_LABEL[s.status] ? `, ${STATUS_LABEL[s.status]}` : ''}</header>
      <p class="suggestion-text">{s.text}</p>
      {s.detail && <p class="detail">{s.detail}</p>}
      {s.status !== 'adopted' && (confirm ? (
        <div class="row">
          <span class="small">Add this to your actionable items?</span>
          <Button kind="primary" onClick={async () => { await api().adoptSuggestion(s.id); setConfirm(false); onChange(); toast('Added to your actionable items') }}>Yes, add it</Button>
          <button class="link" onClick={() => setConfirm(false)}>Cancel</button>
        </div>
      ) : (
        <div class="row">
          {s.status === 'proposed' && <Button onClick={async () => { await set('candidate')(); toast('Saved as a candidate. It is still a suggestion.') }}>Save as candidate</Button>}
          {s.status === 'candidate' && <Button onClick={() => setConfirm(true)}>Add to my items</Button>}
          {s.status !== 'rejected' && <Button kind="quiet" onClick={set('rejected')}>Reject</Button>}
          {s.status === 'proposed' && <button class="link" onClick={() => setConfirm(true)}>Add to my items</button>}
          {s.status === 'rejected' && <button class="link" onClick={set('candidate')}>Keep as candidate after all</button>}
        </div>
      ))}
    </article>
  )
}

function Research({ r }: { r: ResearchDTO }) {
  return (
    <article class="research">
      <h3>{r.question}</h3>
      {(r.status === 'queued' || r.status === 'running') && <p class="muted" role="status">Researching…</p>}
      {r.status === 'unavailable' && <p class="warn">Research unavailable: {r.error}. No search was performed and no sources are shown.</p>}
      {r.status === 'failed' && <p class="warn">Research failed: {r.error}</p>}
      {r.status === 'done' && (
        <>
          <p class="takeaway">{r.takeaway}</p>
          <ul class="findings">
            {r.findings.map((f, i) => (
              <li key={i}><span class={`kind kind-${f.kind}`}>{f.kind === 'evidence' ? 'Evidence' : f.kind === 'inference' ? 'Inference' : 'Uncertain'}</span> {f.statement}
                {f.sourceUrls.length > 0 && <span class="small"> {f.sourceUrls.map((u, k) => <a key={u} href={u} target="_blank" rel="noopener noreferrer">[{k + 1}]</a>)}</span>}
              </li>
            ))}
          </ul>
          {r.sources.length > 0 && (
            <details class="fold"><summary>Sources ({r.sources.length})</summary>
              <ol class="sources">{r.sources.map(s => <li key={s.url}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title ?? s.url}</a></li>)}</ol>
            </details>
          )}
          <p class="muted small">Via {r.provider}. Findings link only to pages the search actually returned.</p>
        </>
      )}
    </article>
  )
}

export type { ThreadDetailDTO }

import { useState } from 'preact/hooks'
import type { MeDTO, ResearchDTO, ResumeCard, SuggestionDTO, ThreadDetailDTO } from '../../../shared/types'
import { api, Button, Empty, ErrorNote, formatDate, Loading, Section, SyncBadge, useData, useToast } from '../ui'
import { CaptureItem } from './CaptureItem'
import { NotionPreview } from './NotionPreview'

export function ResumeCardView({ card }: { card: ResumeCard }) {
  return (
    <dl class="resume" aria-label="Where you left off">
      <div><dt>Decided</dt><dd>{card.decided ?? <span class="muted">Nothing decided yet</span>}</dd></div>
      <div><dt>Open</dt><dd>{card.open ?? <span class="muted">No open question</span>}</dd></div>
      <div><dt>Latest</dt><dd>{card.latest ?? <span class="muted">No captures yet</span>}</dd></div>
      <p class="resume-meta muted">{card.meta}</p>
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
      <p class="lede">Each idea is a thread you keep adding to across days. New thoughts join the same thread instead of becoming separate notes.</p>
      <form class="row add-thread" onSubmit={async e => { e.preventDefault(); if (!title.trim()) return; await api().createThread(title); setTitle(''); reload() }}>
        <label for="new-thread" class="sr-only">New idea name</label>
        <input id="new-thread" class="input" placeholder="Name a new idea" value={title} onInput={e => setTitle((e.target as HTMLInputElement).value)} />
        <Button type="submit" kind="primary">Create</Button>
      </form>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {!data ? <Loading /> : data.length === 0 ? (
        <Empty title="No ideas yet.">
          <p>Create one here, or on the glasses choose <em>Ideas → New idea</em> and say its name.</p>
        </Empty>
      ) : (
        <ul class="thread-list">
          {data.map(t => (
            <li key={t.id} class={t.isInbox ? 'inbox' : ''}>
              <a href={`#/thread/${t.id}`}>
                <span class="thread-title">{t.title}</span>
                <span class="muted">{t.captureCount} capture{t.captureCount === 1 ? '' : 's'}{t.lastCaptureAt ? ` · last ${formatDate(t.lastCaptureAt, me.timeZone)}` : ''}{t.status === 'archived' ? ' · archived' : ''}</span>
              </a>
              <SyncBadge sync={t.sync} compact />
            </li>
          ))}
        </ul>
      )}
      <label class="check"><input type="checkbox" checked={showArchived} onChange={e => setShowArchived((e.target as HTMLInputElement).checked)} /> Show archived</label>
    </div>
  )
}

export function ThreadPage({ id, me }: { id: string; me: MeDTO }) {
  const { data: t, error, reload } = useData(() => api().thread(id), [id], 6000)
  const { data: threads } = useData(() => api().threads(), [id])
  const { toast, node } = useToast()
  const [renaming, setRenaming] = useState<string | null>(null)
  const [decision, setDecision] = useState('')
  const [question, setQuestion] = useState('')
  const [partnerBusy, setPartnerBusy] = useState<string | null>(null)
  const [partnerError, setPartnerError] = useState<string | null>(null)
  if (error && !t) return <ErrorNote error={error} onRetry={reload} />
  if (!t) return <Loading />
  const proposed = t.suggestions.filter(s => s.status === 'proposed')
  const others = t.suggestions.filter(s => s.status !== 'proposed' && s.status !== 'dismissed')

  async function runPartner(action: 'build' | 'challenge') {
    setPartnerBusy(action); setPartnerError(null)
    try { await api().partner(id, action); reload() } catch (e) { setPartnerError(e instanceof Error ? e.message : String(e)) } finally { setPartnerBusy(null) }
  }

  return (
    <div class="thread">
      <p class="crumb"><a href="#/ideas">← Ideas</a></p>
      <header class="thread-head">
        {renaming === null ? (
          <h1 class="page-title">{t.title}{t.status === 'archived' && <span class="pill">Archived</span>}</h1>
        ) : (
          <form class="row" onSubmit={async e => { e.preventDefault(); await api().updateThread(id, { title: renaming }); setRenaming(null); reload() }}>
            <label for="rename" class="sr-only">Idea name</label>
            <input id="rename" class="input input-lg" value={renaming} onInput={e => setRenaming((e.target as HTMLInputElement).value)} />
            <Button type="submit" kind="primary">Save</Button>
            <button type="button" class="link" onClick={() => setRenaming(null)}>Cancel</button>
          </form>
        )}
        <div class="row head-actions">
          <SyncBadge sync={t.sync} />
          {!t.isInbox && renaming === null && <button class="link" onClick={() => setRenaming(t.title)}>Rename</button>}
          {!t.isInbox && <button class="link" onClick={async () => { await api().updateThread(id, { status: t.status === 'archived' ? 'active' : 'archived' }); reload(); toast(t.status === 'archived' ? 'Unarchived' : 'Archived') }}>{t.status === 'archived' ? 'Unarchive' : 'Archive'}</button>}
        </div>
      </header>

      {!t.isInbox && (
        <Section title="Where you left off" id="resume">
          <ResumeCardView card={t.resume} />
        </Section>
      )}

      {!t.isInbox && (
        <Section title="Current understanding" id="summary" aside={t.summaryStatus === 'updating' ? <span class="muted" role="status">Updating…</span> : t.summaryStatus === 'failed' ? <span class="warn">Update failed; will retry</span> : null}>
          {t.summary ? <p class="summary">{t.summary}</p> : <p class="muted">Appears after the first thought is processed.</p>}
          {t.summaryHistory.length > 1 && (
            <details class="history">
              <summary>Earlier understanding ({t.summaryHistory.length - 1} earlier version{t.summaryHistory.length > 2 ? 's' : ''})</summary>
              <ol>
                {t.summaryHistory.slice(1).map(v => (
                  <li key={v.version}><span class="muted small">v{v.version} · {formatDate(v.createdAt, me.timeZone)} · {v.provider} · from {v.sourceCaptureIds.length} capture(s)</span><p>{v.summary}</p></li>
                ))}
              </ol>
            </details>
          )}
          <p class="muted small">Summaries are generated by {me.integrations.ai.label} from your captures and may be imperfect. Your original words are always kept below.</p>
        </Section>
      )}

      {!t.isInbox && (
        <div class="two-col">
          <Section title="Decisions" id="decisions">
            {t.decisions.length === 0 && <p class="muted">Nothing decided yet. Tentative ideas (“maybe…”) stay in the summary until you commit.</p>}
            <ul class="items">
              {t.decisions.map(d => (
                <li key={d.id} class={d.supersededById ? 'superseded' : ''}>
                  <span>{d.text}</span>
                  <span class="muted small">
                    {d.origin === 'user-capture' ? 'You said' : d.origin === 'promoted-suggestion' ? 'Adopted from an AI suggestion by you' : 'Added by you'}
                    {d.evidenceQuote ? `: “${d.evidenceQuote}”` : ''}{d.supersededById ? ' · superseded' : ''}
                  </span>
                </li>
              ))}
            </ul>
            <form class="row" onSubmit={async e => { e.preventDefault(); if (!decision.trim()) return; await api().addDecision(id, decision); setDecision(''); reload() }}>
              <label for="add-decision" class="sr-only">Record a decision</label>
              <input id="add-decision" class="input" placeholder="Record a decision yourself" value={decision} onInput={e => setDecision((e.target as HTMLInputElement).value)} />
              <Button type="submit">Add</Button>
            </form>
          </Section>
          <Section title="Open questions" id="questions">
            {t.openQuestions.length === 0 && <p class="muted">No open questions. Questions you ask out loud are collected here.</p>}
            <ul class="items">
              {t.openQuestions.map(q => (
                <li key={q.id} class={q.status === 'resolved' ? 'superseded' : ''}>
                  <span>{q.text}</span>
                  <span class="row small">
                    <button class="link" onClick={async () => { await api().setQuestion(q.id, q.status === 'open' ? 'resolved' : 'open'); reload() }}>{q.status === 'open' ? 'Mark resolved' : 'Reopen'}</button>
                    {q.status === 'open' && <button class="link" onClick={async () => { await api().research(id, q.text); reload(); toast('Research started') }}>Research this</button>}
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        </div>
      )}

      {!t.isInbox && (
        <Section title="Thinking partner" id="partner">
          <p class="muted">Ask for one grounded extension or one challenge. Suggestions stay suggestions until you decide.</p>
          <div class="row">
            <Button disabled={!!partnerBusy || t.captures.length === 0} onClick={() => runPartner('build')}>{partnerBusy === 'build' ? 'Thinking…' : 'Build on this'}</Button>
            <Button disabled={!!partnerBusy || t.captures.length === 0} onClick={() => runPartner('challenge')}>{partnerBusy === 'challenge' ? 'Thinking…' : 'Challenge this'}</Button>
          </div>
          {partnerError && <ErrorNote error={partnerError} />}
          {proposed.map(s => <Suggestion key={s.id} s={s} onChange={reload} toast={toast} />)}
          {others.length > 0 && (
            <details class="history" open={proposed.length === 0}>
              <summary>Earlier suggestions ({others.length})</summary>
              {others.map(s => <Suggestion key={s.id} s={s} onChange={reload} toast={toast} />)}
            </details>
          )}
        </Section>
      )}

      {!t.isInbox && (
        <Section title="Research" id="research" aside={<span class="muted small">{me.integrations.research.label}</span>}>
          {!me.integrations.research.connected && <p class="muted">{me.integrations.research.detail}</p>}
          <form class="row" onSubmit={async e => { e.preventDefault(); if (!question.trim()) return; await api().research(id, question); setQuestion(''); reload() }}>
            <label for="rq" class="sr-only">Question to research</label>
            <input id="rq" class="input" placeholder="Ask a question to research" value={question} onInput={e => setQuestion((e.target as HTMLInputElement).value)} />
            <Button type="submit">Research</Button>
          </form>
          {t.research.map(r => <Research key={r.id} r={r} />)}
        </Section>
      )}

      <Section title="Capture history" id="history" aside={<span class="muted small">{t.captures.length} capture{t.captures.length === 1 ? '' : 's'}, oldest first</span>}>
        {t.captures.length === 0 && <Empty title="No thoughts yet."><p>On the glasses: <em>Ideas → {t.title} → Add a thought</em>.</p></Empty>}
        <div class="timeline">
          {t.captures.map(c => <CaptureItem key={c.id} c={c} threads={threads ?? undefined} onChange={reload} />)}
        </div>
      </Section>

      {t.sync.target === 'simulated-notion' && <NotionPreview kind="thread" id={t.id} />}
      {node}
    </div>
  )
}

function Suggestion({ s, onChange, toast }: { s: SuggestionDTO; onChange: () => void; toast: (m: string) => void }) {
  const [confirm, setConfirm] = useState(false)
  const label = { proposed: 'Proposed', candidate: 'Saved as candidate', rejected: 'Rejected', dismissed: 'Dismissed', adopted: 'Adopted as your decision' }[s.status]
  return (
    <article class={`suggestion s-${s.status}`}>
      <header class="row"><span class="pill">{s.action === 'challenge' ? 'Challenge' : 'Build on'}</span><span class="muted small">AI suggestion · {s.provider} · {label}</span></header>
      <p class="suggestion-text">{s.text}</p>
      {s.detail && <p class="muted">{s.detail}</p>}
      {s.status !== 'adopted' && (
        <div class="row">
          {s.status !== 'candidate' && <Button onClick={async () => { await api().setSuggestion(s.id, 'candidate'); onChange(); toast('Saved as a candidate. It is still a suggestion.') }}>Save as candidate</Button>}
          {s.status !== 'rejected' && <Button kind="quiet" onClick={async () => { await api().setSuggestion(s.id, 'rejected'); onChange() }}>Reject</Button>}
          {s.status === 'proposed' && <Button kind="quiet" onClick={async () => { await api().setSuggestion(s.id, 'dismissed'); onChange() }}>Dismiss</Button>}
          {!confirm ? <button class="link" onClick={() => setConfirm(true)}>Make it a decision…</button> : (
            <span class="confirm row">
              <span>Record this as <strong>your decision</strong>?</span>
              <Button kind="primary" onClick={async () => { await api().adoptSuggestion(s.id); setConfirm(false); onChange(); toast('Recorded as your decision.') }}>Yes, it's my decision</Button>
              <button class="link" onClick={() => setConfirm(false)}>No</button>
            </span>
          )}
        </div>
      )}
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
            <details><summary>Sources ({r.sources.length})</summary>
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

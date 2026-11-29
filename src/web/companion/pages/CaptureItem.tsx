import { useState } from 'preact/hooks'
import type { CaptureDTO, ThreadDTO } from '../../../shared/types'
import { formatDuration } from '../../../shared/time'
import { api, Button, formatDate, SyncBadge, Time } from '../ui'

// The glasses microphone is the normal case and needs no label; anything else is worth saying.
const SOURCE: Record<CaptureDTO['inputSource'], string | null> = {
  glasses: null, phone: 'Phone mic', 'scripted-demo': 'Scripted demo line',
}

/** One capture in a chronology. The user's words are shown as their own; machine output is labelled. */
export function CaptureItem({ c, threads, onChange, showDest, journal }: {
  c: CaptureDTO; threads?: ThreadDTO[]; onChange?: () => void; showDest?: boolean; journal?: boolean
}) {
  const [manual, setManual] = useState('')
  const pending = c.transcriptStatus === 'pending'
  const others = c.kind === 'idea' ? (threads ?? []).filter(t => t.id !== c.threadId) : []
  return (
    <article class="capture" aria-label={`Capture at ${new Date(c.recordedAt).toLocaleString()}`}>
      <header class="capture-meta">
        <span class="capture-when" title={`${formatDuration(c.durationMs)} recording`}>{formatDate(c.recordedAt, c.timeZone)}, <Time iso={c.recordedAt} tz={c.timeZone} /></span>
        {showDest && <a class="capture-dest" href={c.kind === 'journal' ? `#/day/${c.localDate}` : `#/thread/${c.threadId}`}>{c.kind === 'journal' ? 'Journal' : c.threadTitle}</a>}
        {SOURCE[c.inputSource] && <span>{SOURCE[c.inputSource]}</span>}
        <span class="end">
          {others.length > 0 && (
            <>
              <label class="sr-only" for={`mv-${c.id}`}>Move this capture to another idea</label>
              <select id={`mv-${c.id}`} class="quiet" value="" onChange={async e => {
                const v = (e.target as HTMLSelectElement).value
                if (v) { await api().moveCapture(c.id, v); onChange?.() }
              }}>
                <option value="">Move to…</option>
                {others.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
              </select>
            </>
          )}
          <SyncBadge sync={c.sync} compact />
        </span>
      </header>
      {journal && c.title && <h3 class="capture-title">{c.title}</h3>}
      {pending && <p class="muted" role="status">Saved. Transcribing…</p>}
      {c.transcriptStatus === 'failed' && (
        <div class="warn-box">
          <p>Transcription failed{c.transcriptError ? `: ${c.transcriptError}` : '.'} {c.audioRetained ? 'The audio is kept, so nothing is lost.' : ''}</p>
          <form class="row" onSubmit={async e => { e.preventDefault(); if (!manual.trim()) return; await api().manualTranscript(c.id, manual); onChange?.() }}>
            <label class="sr-only" for={`man-${c.id}`}>Type what you said</label>
            <input id={`man-${c.id}`} class="input" placeholder="Type what you said instead" value={manual} onInput={e => setManual((e.target as HTMLInputElement).value)} />
            {manual.trim()
              ? <Button type="submit" kind="primary">Save text</Button>
              : c.audioRetained && <Button onClick={async () => { await api().retryTranscription(c.id); onChange?.() }}>Try again</Button>}
          </form>
        </div>
      )}
      {journal && c.transcript && (
        c.cleanedText
          ? <div class="entry-text">{c.cleanedText.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}</div>
          : c.cleanedStatus === 'pending' ? <p class="muted">Tidying the entry…</p> : <p class="muted">Light cleaning wasn't available; showing the original transcript.</p>
      )}
      {c.transcript && (journal
        ? <details class="transcript fold"><summary>Original transcript ({c.transcriptProvider})</summary><blockquote>{c.transcript}</blockquote></details>
        : <blockquote class="said" title={`Transcript: ${c.transcriptProvider}`}>{c.transcript}</blockquote>
      )}
      {c.movedFromThreadId && <p class="muted small">Moved here from another idea.</p>}
      {c.sync.state === 'failed' && (
        <p class="warn small">Notion sync failed: {c.sync.lastError} <button class="link" onClick={async () => { await api().resyncCapture(c.id); onChange?.() }}>Retry</button></p>
      )}
    </article>
  )
}

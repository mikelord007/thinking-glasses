import { useState } from 'preact/hooks'
import type { CaptureDTO, ThreadDTO } from '../../../shared/types'
import { formatDuration } from '../../../shared/time'
import { api, Button, formatDate, SyncBadge, Time } from '../ui'

const SOURCE: Record<CaptureDTO['inputSource'], string> = {
  glasses: 'Glasses mic', phone: 'Phone mic (fallback)', 'scripted-demo': 'Scripted demo line',
}

/** One capture in a chronology. The user's words are shown as their own; machine output is labelled. */
export function CaptureItem({ c, threads, onChange, showDest, journal }: {
  c: CaptureDTO; threads?: ThreadDTO[]; onChange?: () => void; showDest?: boolean; journal?: boolean
}) {
  const [moving, setMoving] = useState(false)
  const [manual, setManual] = useState('')
  const pending = c.transcriptStatus === 'pending'
  return (
    <article class="capture" aria-label={`Capture at ${new Date(c.recordedAt).toLocaleString()}`}>
      <div class="capture-rail" aria-hidden="true"><span class="rail-dot" /></div>
      <div class="capture-body">
        <header class="capture-meta">
          <span class="capture-when">{formatDate(c.recordedAt, c.timeZone)} · <Time iso={c.recordedAt} tz={c.timeZone} /></span>
          {showDest && <a class="capture-dest" href={c.kind === 'journal' ? `#/day/${c.localDate}` : `#/thread/${c.threadId}`}>{c.kind === 'journal' ? 'Journal' : c.threadTitle}</a>}
          <span class="muted">{formatDuration(c.durationMs)} · {SOURCE[c.inputSource]}</span>
          <SyncBadge sync={c.sync} compact />
        </header>
        {journal && c.title && <h3 class="capture-title">{c.title}</h3>}
        {pending && <p class="muted" role="status">Saved. Transcribing…</p>}
        {c.transcriptStatus === 'failed' && (
          <div class="warn-box">
            <p>Transcription failed{c.transcriptError ? `: ${c.transcriptError}` : ''}. {c.audioRetained ? 'The audio is kept so nothing is lost.' : ''}</p>
            <div class="row">
              {c.audioRetained && <Button onClick={async () => { await api().retryTranscription(c.id); onChange?.() }}>Retry transcription</Button>}
              <label class="sr-only" for={`man-${c.id}`}>Type what you said</label>
              <input id={`man-${c.id}`} class="input" placeholder="Or type what you said" value={manual} onInput={e => setManual((e.target as HTMLInputElement).value)} />
              <Button disabled={!manual.trim()} onClick={async () => { await api().manualTranscript(c.id, manual); onChange?.() }}>Save typed text</Button>
            </div>
          </div>
        )}
        {journal && c.transcript && (
          c.cleanedText
            ? <div class="entry-text">{c.cleanedText.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}</div>
            : c.cleanedStatus === 'pending' ? <p class="muted">Tidying the entry…</p> : <p class="muted">Light cleaning wasn't available; showing the original transcript.</p>
        )}
        {c.transcript && (journal
          ? <details class="transcript"><summary>Original transcript <span class="muted">(speech-to-text · {c.transcriptProvider})</span></summary><blockquote>{c.transcript}</blockquote></details>
          : <blockquote class="said">{c.transcript}<footer class="muted">Transcript · {c.transcriptProvider}</footer></blockquote>
        )}
        {c.movedFromThreadId && <p class="muted small">Moved here from another thread.</p>}
        {c.sync.state === 'failed' && (
          <p class="warn small">Notion sync failed: {c.sync.lastError} <Button kind="quiet" onClick={async () => { await api().resyncCapture(c.id); onChange?.() }}>Retry now</Button></p>
        )}
        {threads && c.kind === 'idea' && (
          <div class="capture-actions">
            {!moving ? <button class="link" onClick={() => setMoving(true)}>Filed in the wrong place? Move…</button> : (
              <span class="row">
                <label for={`mv-${c.id}`}>Move to</label>
                <select id={`mv-${c.id}`} class="input" onChange={async e => {
                  const v = (e.target as HTMLSelectElement).value
                  if (v) { await api().moveCapture(c.id, v); setMoving(false); onChange?.() }
                }}>
                  <option value="">Choose a thread…</option>
                  {threads.filter(t => t.id !== c.threadId).map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
                </select>
                <button class="link" onClick={() => setMoving(false)}>Cancel</button>
              </span>
            )}
          </div>
        )}
      </div>
    </article>
  )
}

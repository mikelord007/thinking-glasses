import type { MeDTO } from '../../../shared/types'
import { api, Button, Empty, ErrorNote, Loading, useData } from '../ui'

export function SyncPage({ me }: { me: MeDTO }) {
  const { data, error, reload } = useData(() => api().jobs(), [], 4000)
  const notion = me.integrations.notion
  return (
    <div>
      <p class="crumb"><a href="#/settings">‹ Settings</a></p>
      <h1 class="page-title">Sync</h1>
      <p class="lede">Every capture is saved on the server first. Transcription, summaries and Notion follow, and retry on their own.</p>
      <div class="status-line">
        <span><strong>Notion</strong> {notion.label}</span>
        <span><strong>{me.pendingSync}</strong> waiting</span>
        <span><strong>{me.failedSync}</strong> failed</span>
        {(me.pendingSync > 0 || me.failedSync > 0) && <Button onClick={async () => { await api().syncAll(); reload() }}>Sync now</Button>}
      </div>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {!data ? <Loading /> : data.length === 0 ? <Empty title="All caught up">Nothing is waiting.</Empty> : (
        <ul class="jobs" aria-label="Background work">
          {data.map(j => (
            <li key={j.id}>
              <span class="job-main">
                <span>{j.label}</span>
                <span class="muted small">
                  {j.status === 'queued' && new Date(j.runAfter) > new Date() ? `Retrying at ${new Date(j.runAfter).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : j.status}
                  {j.attempts > 1 ? `, ${j.attempts} attempts` : ''}
                </span>
                {j.lastError && <span class="err">{j.lastError}</span>}
              </span>
              {(j.status === 'failed' || j.status === 'queued') && <Button kind="quiet" onClick={async () => { await api().retryJob(j.id); reload() }}>Retry</Button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

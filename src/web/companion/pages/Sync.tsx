import type { MeDTO } from '../../../shared/types'
import { api, Button, Empty, ErrorNote, Loading, useData } from '../ui'

export function SyncPage({ me }: { me: MeDTO }) {
  const { data, error, reload } = useData(() => api().jobs(), [], 4000)
  const notion = me.integrations.notion
  return (
    <div>
      <h1 class="page-title">Sync</h1>
      <p class="lede">Every capture is saved on the Thinking Glasses server before anything else happens. Transcription, AI and Notion run afterwards and retry on their own.</p>
      <div class="status-line">
        <span><strong>Notion:</strong> {notion.label}</span>
        <span><strong>Waiting:</strong> {me.pendingSync}</span>
        <span><strong>Failed:</strong> {me.failedSync}</span>
        <Button onClick={async () => { await api().syncAll(); reload() }}>Sync everything now</Button>
      </div>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {!data ? <Loading /> : data.length === 0 ? <Empty title="All caught up.">Nothing is waiting.</Empty> : (
        <table class="jobs">
          <caption class="sr-only">Background work</caption>
          <thead><tr><th scope="col">Task</th><th scope="col">Status</th><th scope="col">Attempts</th><th scope="col">Last error</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {data.map(j => (
              <tr key={j.id}>
                <td>{j.label}</td>
                <td>{j.status === 'queued' && new Date(j.runAfter) > new Date() ? `Retrying ${new Date(j.runAfter).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : j.status}</td>
                <td>{j.attempts}</td>
                <td class="err">{j.lastError ?? ''}</td>
                <td>{(j.status === 'failed' || j.status === 'queued') && <Button kind="quiet" onClick={async () => { await api().retryJob(j.id); reload() }}>Retry now</Button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

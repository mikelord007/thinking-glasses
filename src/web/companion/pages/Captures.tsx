import type { MeDTO } from '../../../shared/types'
import { api, Empty, ErrorNote, Loading, useData } from '../ui'
import { CaptureItem } from './CaptureItem'

export function CapturesPage(_: { me: MeDTO }) {
  const { data, error, reload } = useData(() => api().captures(), [], 8000)
  const { data: threads } = useData(() => api().threads(), [])
  return (
    <div>
      <h1 class="page-title">All captures</h1>
      <p class="lede">Everything you've recorded, newest first, wherever it was filed.</p>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {!data ? <Loading /> : data.length === 0 ? <Empty title="Nothing recorded yet." /> : (
        <div class="timeline">{data.map(c => <CaptureItem key={c.id} c={c} showDest journal={c.kind === 'journal'} threads={threads ?? undefined} onChange={reload} />)}</div>
      )}
    </div>
  )
}

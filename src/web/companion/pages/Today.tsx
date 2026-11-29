import type { CaptureDTO, MeDTO, ThreadDetailDTO, ThreadDTO } from '../../../shared/types'
import { localDateOf } from '../../../shared/time'
import { api, Empty, ErrorNote, Loading, Section, useData } from '../ui'
import { CaptureItem } from './CaptureItem'
import { ResumeCardView } from './Ideas'

export function TodayPage({ me }: { me: MeDTO }) {
  const { data, error, reload } = useData(async () => {
    const [captures, threads] = await Promise.all([api().captures(), api().threads()])
    const active = threads.find(t => !t.isInbox && t.captureCount > 0) as ThreadDTO | undefined
    const detail: ThreadDetailDTO | null = active ? await api().thread(active.id) : null
    return { captures, detail }
  }, [], 8000)
  if (error && !data) return <ErrorNote error={error} onRetry={reload} />
  if (!data) return <Loading />
  const latest: CaptureDTO | undefined = data.captures[0]
  const today = localDateOf(me.simulatedNow ?? new Date(), me.timeZone)
  const d = data.detail
  return (
    <div class="today">
      <h1 class="page-title">Today</h1>
      {!latest && (
        <Empty title="Nothing captured yet.">
          <p>On the glasses, open <strong>Thinking Glasses</strong> and choose <em>Journal</em> or <em>Ideas</em>. Tap to stop and save. Your words appear here, and in Notion once it's connected.</p>
        </Empty>
      )}
      {latest && (
        <Section title="Latest thought" id="latest">
          <CaptureItem c={latest} showDest journal={latest.kind === 'journal'} onChange={reload} />
        </Section>
      )}
      {d && (
        <Section title="Current understanding" id="understanding" aside={<a href={`#/thread/${d.id}`}>Open “{d.title}” →</a>}>
          <ResumeCardView card={d.resume} />
          {d.summary ? <p class="summary">{d.summary}</p> : <p class="muted">The summary appears after the first thought is processed.</p>}
        </Section>
      )}
      {data.captures.some(c => c.kind === 'journal' && c.localDate === today) && (
        <p><a href={`#/day/${today}`}>Today's journal →</a></p>
      )}
    </div>
  )
}

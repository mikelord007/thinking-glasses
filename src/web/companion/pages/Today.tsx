import type { CaptureDTO, MeDTO, ThreadDetailDTO, ThreadDTO } from '../../../shared/types'
import { api, Empty, ErrorNote, Loading, Section, useData } from '../ui'
import { CaptureItem } from './CaptureItem'
import { ResumeCardView } from './Ideas'

export function TodayPage({ me }: { me: MeDTO }) {
  const { data, error, reload } = useData(async () => {
    const [captures, threads] = await Promise.all([api().captures(), api().threads()])
    const active = threads.find(t => t.captureCount > 0) as ThreadDTO | undefined
    const detail: ThreadDetailDTO | null = active ? await api().thread(active.id) : null
    return { captures, detail }
  }, [], 8000)
  if (error && !data) return <ErrorNote error={error} onRetry={reload} />
  if (!data) return <Loading />
  const latest: CaptureDTO | undefined = data.captures[0]
  const d = data.detail
  const date = new Intl.DateTimeFormat('en-US', { timeZone: me.timeZone, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(me.simulatedNow ?? Date.now()))
  return (
    <div class="today">
      <h1 class="page-title">{date}</h1>
      {!latest && (
        <Empty title="Nothing captured yet">
          <p>On the glasses, open Thinking Glasses and choose Journal or Ideas. Speak, then tap to save. Your words appear here.</p>
        </Empty>
      )}
      {d && (
        <Section title={d.title} id="left-off" aside={<a href={`#/thread/${d.id}`}>Open idea</a>}>
          <ResumeCardView card={d.resume} />
        </Section>
      )}
      {latest && (
        <Section title="Latest capture" id="latest" aside={data.captures.length > 1 ? <a href="#/captures">All captures</a> : null}>
          <div class="timeline"><CaptureItem c={latest} showDest journal={latest.kind === 'journal'} onChange={reload} /></div>
        </Section>
      )}
    </div>
  )
}

import type { MeDTO } from '../../../shared/types'
import { formatLocalDateLong, localDateOf } from '../../../shared/time'
import { api, Empty, ErrorNote, Loading, Section, SyncBadge, useData } from '../ui'
import { CaptureItem } from './CaptureItem'
import { NotionPreview } from './NotionPreview'

export function JournalPage({ me }: { me: MeDTO }) {
  const { data, error, reload } = useData(() => api().journalDays(), [], 10000)
  const today = localDateOf(me.simulatedNow ?? new Date(), me.timeZone)
  const { data: prompts } = useData(() => api().prompts(me.timeZone, today), [today])
  return (
    <div>
      <h1 class="page-title">Journal</h1>
      <p class="lede">Speak about your day on the glasses. Entries are saved as you said them, lightly tidied, and each day collects all of its entries.</p>
      {prompts && (
        <aside class="prompts" aria-label="Today's prompts">
          <h2 class="small-caps">Today's prompts {prompts.status === 'simulated' && <span class="pill">Simulated calendar</span>}</h2>
          <ul>{prompts.prompts.map((p, i) => <li key={i}>{p.text}</li>)}</ul>
          {prompts.message && <p class="muted small">{prompts.message}</p>}
          {prompts.status === 'not-connected' && <p class="muted small">Optional: <a href="#/settings">connect a calendar</a> for memory prompts. Calendar entries are scheduled events, not a record of what happened.</p>}
        </aside>
      )}
      {error && <ErrorNote error={error} onRetry={reload} />}
      {!data ? <Loading /> : data.length === 0 ? (
        <Empty title="No journal entries yet."><p>On the glasses choose <em>Journal → Just listen</em>, speak, then tap to stop.</p></Empty>
      ) : (
        <ul class="day-list">
          {data.map(d => (
            <li key={d.localDate}>
              <a href={`#/day/${d.localDate}`}>
                <span class="day-date">{formatLocalDateLong(d.localDate)}</span>
                <span class="day-title">{d.title ?? ''}</span>
                <span class="muted">{d.captureCount} entr{d.captureCount === 1 ? 'y' : 'ies'}</span>
              </a>
              <SyncBadge sync={d.sync} compact />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function JournalDayPage({ date }: { date: string; me: MeDTO }) {
  const { data, error, reload } = useData(() => api().journalDay(date), [date], 6000)
  if (error && !data) return <><p class="crumb"><a href="#/journal">← Journal</a></p><ErrorNote error={error} onRetry={reload} /></>
  if (!data) return <Loading />
  return (
    <div class="journal-day">
      <p class="crumb"><a href="#/journal">← Journal</a></p>
      <h1 class="page-title">{formatLocalDateLong(data.localDate)}{data.title && <span class="subtitle"> — {data.title}</span>}</h1>
      <p class="muted">{data.captureCount} entr{data.captureCount === 1 ? 'y' : 'ies'} · {data.timeZone} · <SyncBadge sync={data.sync} /></p>
      <Section title="Entries" id="entries">
        <div class="timeline">
          {data.captures.map(c => (
            <div key={c.id}>
              <CaptureItem c={c} journal onChange={reload} />
              {data.reflectionQuestions.find(q => q.captureId === c.id) && (
                <p class="reflect-q"><span class="pill">Reflection prompt</span> {data.reflectionQuestions.find(q => q.captureId === c.id)!.question}</p>
              )}
            </div>
          ))}
        </div>
      </Section>
      {data.sync.target === 'simulated-notion' && <NotionPreview kind="journal" id={data.localDate} />}
    </div>
  )
}

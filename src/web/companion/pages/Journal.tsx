import type { MeDTO } from '../../../shared/types'
import { formatLocalDateLong, localDateOf } from '../../../shared/time'
import { api, Empty, ErrorNote, Loading, SyncBadge, useData } from '../ui'
import { CaptureItem } from './CaptureItem'
import { NotionPreview } from './NotionPreview'

export function JournalPage({ me }: { me: MeDTO }) {
  const { data, error, reload } = useData(() => api().journalDays(), [], 10000)
  const today = localDateOf(me.simulatedNow ?? new Date(), me.timeZone)
  const { data: prompts } = useData(() => api().prompts(me.timeZone, today), [today])
  return (
    <div>
      <h1 class="page-title">Journal</h1>
      <p class="lede">Talk about your day on the glasses. Entries are kept as you said them, lightly tidied.</p>
      {prompts && prompts.prompts.length > 0 && (
        <aside class="prompts" aria-label="Today's prompts">
          <h2>Something to start from{prompts.status === 'simulated' && <span class="pill">Simulated calendar</span>}</h2>
          <ul>{prompts.prompts.map((p, i) => <li key={i}>{p.text}</li>)}</ul>
          {prompts.message && <p class="muted small">{prompts.message}</p>}
        </aside>
      )}
      {error && <ErrorNote error={error} onRetry={reload} />}
      {!data ? <Loading /> : data.length === 0 ? (
        <Empty title="No entries yet"><p>On the glasses choose Journal, then Just listen. Speak, then tap to save.</p></Empty>
      ) : (
        <ul class="day-list">
          {data.map(d => (
            <li key={d.localDate}>
              <a href={`#/day/${d.localDate}`}>
                <span class="day-date">{formatLocalDateLong(d.localDate)}</span>
                {d.title && <span class="day-title">{d.title}</span>}
                <span class="muted">{d.captureCount} entr{d.captureCount === 1 ? 'y' : 'ies'}</span>
              </a>
              {d.sync.state !== 'synced' && <SyncBadge sync={d.sync} compact />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function JournalDayPage({ date }: { date: string; me: MeDTO }) {
  const { data, error, reload } = useData(() => api().journalDay(date), [date], 6000)
  if (error && !data) return <><p class="crumb"><a href="#/journal">‹ Journal</a></p><ErrorNote error={error} onRetry={reload} /></>
  if (!data) return <Loading />
  return (
    <div class="journal-day">
      <p class="crumb"><a href="#/journal">‹ Journal</a></p>
      <header class="thread-head">
        <div>
          <h1 class="page-title">{formatLocalDateLong(data.localDate)}</h1>
          {data.title && <p class="lede" style="margin-bottom:.4rem">{data.title}</p>}
          <SyncBadge sync={data.sync} />
        </div>
      </header>
      <div class="timeline">
        {data.captures.map(c => {
          const q = data.reflectionQuestions.find(r => r.captureId === c.id)
          return (
            <div key={c.id}>
              <CaptureItem c={c} journal onChange={reload} />
              {q && <p class="reflect-q"><span class="pill">Reflection prompt</span>{q.question}</p>}
            </div>
          )
        })}
      </div>
      {data.sync.target === 'simulated-notion' && <NotionPreview kind="journal" id={data.localDate} />}
    </div>
  )
}

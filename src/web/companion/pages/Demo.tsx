import { useState } from 'preact/hooks'
import type { MeDTO } from '../../../shared/types'
import { api, Button, go, Section, useData } from '../ui'

const STEPS = [
  { step: 'morning', title: 'Morning — start an idea', text: 'Creates “Workshop assistant” and records the initial problem (09:05, simulated).' },
  { step: 'afternoon', title: 'Afternoon — add to it', text: 'Adds a thought about grouping repeated student questions (14:10).' },
  { step: 'evening', title: 'Evening — where did I leave off?', text: 'Moves the clock to 20:30 and opens the recap.' },
  { step: 'challenge', title: 'Challenge the interruption policy', text: 'Asks the (rule-based demo) thinking partner for a challenge.' },
  { step: 'journal', title: 'Night — journal about the day', text: 'Records a journal entry with simulated calendar prompts (21:15).' },
]

export function DemoPage({ me, onChange }: { me: MeDTO; onChange: () => void }) {
  const [log, setLog] = useState<string[]>([])
  const state = useData(() => api().demoState(), [])
  const add = (s: string) => setLog(l => [s, ...l].slice(0, 8))
  return (
    <div>
      <h1 class="page-title">Demo controls</h1>
      <p class="lede">Everything here is fictional and simulated: the clock, Notion, the calendar, the transcripts and the “AI” (a rule-based stand-in). You can drive the same story from the glasses (or the <a href="#/glasses">glasses preview</a>); these buttons just run the steps for you.</p>
      <Section title="Story" id="story">
        <ol class="demo-steps">
          {STEPS.map(s => (
            <li key={s.step}>
              <div><strong>{s.title}</strong><p class="muted">{s.text}</p></div>
              <Button onClick={async () => {
                try {
                  const r = await api().demoStep(s.step)
                  add(`${s.title}: done`)
                  onChange()
                  if (r.threadId && s.step !== 'challenge') go(`thread/${r.threadId}`)
                  if (s.step === 'challenge' && r.threadId) go(`thread/${r.threadId}`)
                  if (s.step === 'journal') go('journal')
                } catch (e) { add(`${s.title}: ${e instanceof Error ? e.message : e}`) }
              }}>Run</Button>
            </li>
          ))}
        </ol>
        <p class="muted small">After the challenge, open the idea and choose <em>Save as candidate</em> — it stays a suggestion, not a decision.</p>
      </Section>
      <Section title="Simulated clock" id="clock">
        <p>Now: {me.simulatedNow ? new Date(me.simulatedNow).toLocaleString([], { timeZone: me.timeZone }) : 'real time'} ({me.timeZone})</p>
        <div class="row">
          {(['morning', 'afternoon', 'evening', 'night'] as const).map(w => <Button key={w} kind="quiet" onClick={async () => { await api().demoTime(w); onChange() }}>{w}</Button>)}
        </div>
      </Section>
      <Section title="Failure drills" id="drills">
        <label class="check">
          <input type="checkbox" checked={!!state.data?.notionOutage} onChange={async e => { await api().demoOutage((e.target as HTMLInputElement).checked); await state.reload(); onChange() }} />
          Simulate a Notion outage
        </label>
        <p class="muted small">While on, new captures are saved and shown as “sync failed, retry available”. Turn it off to watch them catch up with exactly one copy each.</p>
      </Section>
      {log.length > 0 && <ul class="log" aria-live="polite">{log.map((l, i) => <li key={i}>{l}</li>)}</ul>}
    </div>
  )
}

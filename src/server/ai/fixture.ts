import { COMMITMENT } from './guards.js'
import type { AiProvider, JournalCleanResult, PartnerInput, PartnerOutput, ThreadUpdateInput, ThreadUpdateOutput, OpenerEvent } from './types.js'

/**
 * Deterministic, rule-based stand-in for a language model. Used in CI and in demo mode.
 * It is NOT an LLM and is always labelled "Demo AI (rule-based)" in the product.
 */

// Only pure fillers are removed. Hedges such as "kind of" or "I think" carry meaning and stay.
const FILLERS = /,?\s*\b(?:um+|uh+|erm+|hmm+)\b\s*,?/gi
const PHRASE_FILLERS = /,?\s*\b(?:you know|i mean),/gi

export function splitSentences(s: string): string[] {
  return s.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+/).map(x => x.trim()).filter(Boolean)
}

export function lightClean(transcript: string): string {
  let t = transcript.replace(FILLERS, ' ').replace(PHRASE_FILLERS, ' ').replace(/\s+/g, ' ').trim().replace(/^[,;]\s*/, '')
  t = t.replace(/\b(\w+)( \1\b)+/gi, '$1') // "I I think" -> "I think"
  t = t.replace(/\s+([,.!?])/g, '$1').replace(/,\s*([.!?])/g, '$1')
  const sentences = splitSentences(t).map(s => {
    const c = s.charAt(0).toUpperCase() + s.slice(1)
    return /[.!?]$/.test(c) ? c : c + '.'
  })
  return sentences.join(' ').replace(/\bi\b/g, 'I')
}

const QUESTION_START = /^(should|when|how|what|which|who|why|do|does|is|can|will)\b/i

function words(s: string, n: number) {
  const w = s.replace(/[.!?]+$/, '').split(/\s+/)
  return w.length <= n ? w.join(' ') : w.slice(0, n).join(' ') + '...'
}

const contentSet = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9']+/).filter(w => w.length > 3))

const TENTATIVE_ACTION = /^(maybe|perhaps)\b|\b(i|we) (could|should|need to|want to|might)\b/i

/** Rule-based short label: the part before a colon, or the first three words, without brackets. */
export function ruleShortLabel(title: string): string {
  const plain = title.replace(/\([^)]*\)?/g, ' ').replace(/\.\.\.$/, '').replace(/\s+/g, ' ').trim()
  const head = plain.includes(':') && plain.split(':')[0].trim().split(' ').length <= 2 ? plain.split(':')[0].trim() : plain
  const short = head.split(' ').slice(0, 3).join(' ').replace(/[:,;-]+$/, '').trim()
  return (short || plain || title).slice(0, 28)
}

export class FixtureAi implements AiProvider {
  readonly name = 'Demo AI (rule-based, not a language model)'
  readonly live = false

  async cleanJournal(transcript: string): Promise<JournalCleanResult> {
    return { cleaned: lightClean(transcript), title: null }
  }

  async updateThread(input: ThreadUpdateInput): Promise<ThreadUpdateOutput> {
    const out: ThreadUpdateOutput = {
      summary: '', summarySourceCaptureIds: [], gists: [], newDecisions: [], newOpenQuestions: [], resolvedQuestionIds: [],
    }
    const latestBits: string[] = []
    for (const c of input.newCaptures) {
      const sentences = splitSentences(lightClean(c.text))
      if (sentences[0]) out.gists.push({ captureId: c.id, gist: words(sentences[0], 9) })
      for (const s of sentences) {
        // Rule-based stand-in for the model: a sentence is actionable if it commits to something or floats doing it.
        if ((COMMITMENT.test(s) || TENTATIVE_ACTION.test(s)) && !s.endsWith('?') && !/instruction/i.test(s)) {
          const dt = s.replace(/[.!]$/, '').replace(/^(okay,?\s*)?(i'?ve |we'?ve )?(decided (to )?|let'?s go with )/i, '').replace(/^(maybe|perhaps)\s+(i |we )?(could |should |can )?/i, '').replace(/^(i|we) (could|should|need to|want to|might) /i, '')
          out.newDecisions.push({ text: dt.charAt(0).toUpperCase() + dt.slice(1), evidenceQuote: s, sourceCaptureId: c.id, supersedesDecisionId: null })
        } else if (s.endsWith('?') || (QUESTION_START.test(s) && s.endsWith('?'))) {
          out.newOpenQuestions.push({ text: s, sourceCaptureId: c.id })
        }
      }
      if (sentences[0]) latestBits.push(sentences[0])
      for (const d of out.newDecisions.filter(x => x.sourceCaptureId === c.id)) if (d.evidenceQuote !== sentences[0]) latestBits.push(d.evidenceQuote)
      out.summarySourceCaptureIds.push(c.id)
    }
    for (const q of input.openQuestions) {
      const qs = contentSet(q.text)
      if (out.newDecisions.some(d => [...contentSet(d.text)].filter(w => qs.has(w)).length >= 2)) out.resolvedQuestionIds.push(q.id)
    }
    const origin = input.previousSummary
      ? input.previousSummary.split(' Latest: ')[0]
      : `Starting point: ${latestBits[0] ?? input.title}`
    out.summary = `${origin} Latest: ${latestBits.join(' ')}`.trim()
    if (input.previousSummary) out.summarySourceCaptureIds.push(...input.earlierCaptures.slice(0, 1).map(c => c.id))
    return out
  }

  async partner(input: PartnerInput): Promise<PartnerOutput> {
    const latest = [...input.recentCaptures].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))
    const focusText = input.focus ?? latest.map(c => c.text).join(' ')
    const grounded = latest.slice(0, 2).map(c => c.id)
    if (input.action === 'challenge') {
      if (/\b(every time|each time|always|whenever)\b/i.test(focusText)) {
        return {
          text: 'Repeated messages may cause alert overload. Consider grouping similar reports.',
          detail: 'Triggering on every single occurrence assumes each one is new information. When several people report the same thing, a per-message alert repeats itself. Grouping similar reports, or a cooldown, keeps alerts meaningful.',
          groundedInCaptureIds: grounded,
        }
      }
      return {
        text: 'Who is this for first, and what would make them ignore it?',
        detail: 'The thread does not yet name a first user or a failure condition. Naming one concrete user and one way it could be ignored makes the idea testable.',
        groundedInCaptureIds: grounded,
      }
    }
    const decided = input.decisions[0]
    return {
      text: decided ? `Build on "${words(decided, 7)}": add a short end-of-session recap.` : 'Try the smallest version with one real session and note what gets ignored.',
      detail: decided
        ? 'An extension grounded in your latest decision: once items are grouped, a brief recap at the end gives a record of what came up without interrupting.'
        : 'A small real trial will show which parts matter before adding more.',
      groundedInCaptureIds: grounded,
    }
  }

  async reflect(transcript: string): Promise<string | null> {
    return transcript.trim().split(/\s+/).length < 6 ? null : 'Which moment from today would you like to say a little more about?'
  }

  /** No model here: the name is simply the first few words that were said. */
  async nameIdea(transcript: string): Promise<string> {
    return transcript.replace(/[^\p{L}\p{N}' -]+/gu, ' ').trim().split(/\s+/).slice(0, 4).join(' ')
  }

  /** No model here: a fixed question about the first event. */
  async reflectOpener(events: OpenerEvent[]): Promise<string | null> {
    return events[0] ? `What would you do differently about ${ruleShortLabel(events[0].title).toLowerCase()} today?` : null
  }

  async shortLabels(titles: string[]): Promise<string[]> {
    return titles.map(ruleShortLabel)
  }
}

import { z } from 'zod'

export interface CaptureForAi { id: string; recordedAt: string; text: string }

export const JournalCleanSchema = z.object({
  cleaned: z.string().describe('The lightly cleaned first-person entry. Same meaning, tone and uncertainty as the transcript.'),
  title: z.string().nullable().describe('A short neutral title (max 6 words) or null if nothing neutral fits.'),
})
export type JournalCleanResult = z.infer<typeof JournalCleanSchema>

export const ThreadUpdateSchema = z.object({
  summary: z.string().describe('Current understanding of the idea, 2-5 short sentences, in the user\'s framing.'),
  summarySourceCaptureIds: z.array(z.string()).describe('Ids of captures the summary draws on.'),
  gists: z.array(z.object({ captureId: z.string(), gist: z.string().describe('<= 9 words, what this capture added') })),
  newDecisions: z.array(z.object({
    text: z.string().describe('The actionable item as a short instruction starting with a verb'),
    evidenceQuote: z.string().describe('Exact words from the capture transcript where the user mentions it'),
    sourceCaptureId: z.string(),
    supersedesDecisionId: z.string().nullable(),
  })),
  newOpenQuestions: z.array(z.object({ text: z.string(), sourceCaptureId: z.string() })),
  resolvedQuestionIds: z.array(z.string()),
})
export type ThreadUpdateOutput = z.infer<typeof ThreadUpdateSchema>

export interface ThreadUpdateInput {
  title: string
  previousSummary: string | null
  decisions: { id: string; text: string }[]
  openQuestions: { id: string; text: string }[]
  candidateSuggestions: { id: string; text: string }[]
  newCaptures: CaptureForAi[]
  earlierCaptures: CaptureForAi[]
}

export const PartnerSchema = z.object({
  text: z.string().describe('One glanceable sentence or two, max 160 characters.'),
  detail: z.string().describe('2-4 sentences of explanation for the companion app.'),
  groundedInCaptureIds: z.array(z.string()),
})
export type PartnerOutput = z.infer<typeof PartnerSchema>

export interface PartnerInput {
  action: 'build' | 'challenge'
  title: string
  summary: string | null
  decisions: string[]
  openQuestions: string[]
  recentCaptures: CaptureForAi[]
  focus: string | null
}

export interface OpenerEvent { title: string; time: string; description: string | null }

export const NameIdeaSchema = z.object({
  title: z.string().describe('Two to four words, no quotes, no trailing punctuation.'),
})

export const ShortLabelsSchema = z.object({
  labels: z.array(z.string()).describe('One label per input title, in the same order. One to three words each.'),
})

export const ReflectSchema = z.object({
  question: z.string().nullable().describe('At most one short, open, non-leading follow-up question, or null.'),
})

export const ResearchSynthesisSchema = z.object({
  takeaway: z.string().describe('One sentence, max 140 characters.'),
  findings: z.array(z.object({
    statement: z.string(),
    kind: z.enum(['evidence', 'inference', 'uncertainty']),
    sourceUrls: z.array(z.string()),
  })),
})
export type ResearchSynthesis = z.infer<typeof ResearchSynthesisSchema>

export interface AiProvider {
  readonly name: string
  /** true when backed by a real language model */
  readonly live: boolean
  cleanJournal(transcript: string): Promise<JournalCleanResult>
  updateThread(input: ThreadUpdateInput): Promise<ThreadUpdateOutput>
  partner(input: PartnerInput): Promise<PartnerOutput>
  reflect(transcript: string): Promise<string | null>
  /** A two-to-four word name for a new idea, from its first spoken thought. */
  nameIdea(transcript: string): Promise<string>
  /** One specific question to open a reflective journal entry, drawn from today's calendar, or null. */
  reflectOpener(events: OpenerEvent[]): Promise<string | null>
  /** One-to-three word labels for calendar event titles, same order and count. */
  shortLabels(titles: string[]): Promise<string[]>
}

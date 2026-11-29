import Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import type { z } from 'zod'
import {
  JOURNAL_SYSTEM, NAME_IDEA_SYSTEM, PARTNER_SYSTEM, REFLECT_OPENER_SYSTEM, REFLECT_SYSTEM, SHORT_LABELS_SYSTEM, THREAD_SYSTEM, captureBlock,
} from './prompts.js'
import {
  JournalCleanSchema, NameIdeaSchema, PartnerSchema, ReflectSchema, ShortLabelsSchema, ThreadUpdateSchema,
  type AiProvider, type JournalCleanResult, type OpenerEvent, type PartnerInput, type PartnerOutput, type ThreadUpdateInput, type ThreadUpdateOutput,
} from './types.js'

type Effort = 'low' | 'medium' | 'high'

export class AiRefusalError extends Error {}

/** Claude-backed provider using structured outputs (schema-validated JSON). */
export class ClaudeAi implements AiProvider {
  readonly live = true
  readonly name: string
  private client: Anthropic

  constructor(apiKey: string, private model: string) {
    this.client = new Anthropic({ apiKey, maxRetries: 3, timeout: 120_000 })
    this.name = `Claude (${model})`
  }

  private async structured<S extends z.ZodType>(system: string, user: string, schema: S, effort: Effort): Promise<z.infer<S>> {
    const res = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 16000,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { format: betaZodOutputFormat(schema), effort },
      // Server-side fallback if the primary model declines for policy reasons.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    })
    if (res.stop_reason === 'refusal') throw new AiRefusalError(`Model declined (${res.stop_details?.category ?? 'unspecified'})`)
    if (res.parsed_output == null) throw new Error(`Model returned no parseable output (stop_reason=${res.stop_reason})`)
    return res.parsed_output as z.infer<S>
  }

  cleanJournal(transcript: string): Promise<JournalCleanResult> {
    return this.structured(JOURNAL_SYSTEM, `<capture id="journal">\n${transcript.replace(/</g, '‹')}\n</capture>`, JournalCleanSchema, 'low')
  }

  updateThread(input: ThreadUpdateInput): Promise<ThreadUpdateOutput> {
    const user = [
      `Idea thread title: <item>${input.title}</item>`,
      `Current summary:\n<summary>${input.previousSummary ?? '(none yet)'}</summary>`,
      `Existing actionable items:\n${input.decisions.map(d => `<item id="${d.id}">${d.text}</item>`).join('\n') || '(none)'}`,
      `Existing open questions:\n${input.openQuestions.map(q => `<item id="${q.id}">${q.text}</item>`).join('\n') || '(none)'}`,
      `AI suggestions the user saved as candidates (NOT the user's items):\n${input.candidateSuggestions.map(s => `<item id="${s.id}">${s.text}</item>`).join('\n') || '(none)'}`,
      `Earlier captures for context (already incorporated):\n${input.earlierCaptures.map(captureBlock).join('\n') || '(none)'}`,
      `NEW captures to incorporate:\n${input.newCaptures.map(captureBlock).join('\n')}`,
    ].join('\n\n')
    return this.structured(THREAD_SYSTEM, user, ThreadUpdateSchema, 'medium')
  }

  partner(input: PartnerInput): Promise<PartnerOutput> {
    const user = [
      `Idea: <item>${input.title}</item>`,
      `Current summary:\n<summary>${input.summary ?? '(none yet)'}</summary>`,
      `Decisions:\n${input.decisions.map(d => `<item>${d}</item>`).join('\n') || '(none)'}`,
      `Open questions:\n${input.openQuestions.map(q => `<item>${q}</item>`).join('\n') || '(none)'}`,
      `Recent captures:\n${input.recentCaptures.map(captureBlock).join('\n')}`,
      input.focus ? `Focus on this point: <item>${input.focus}</item>` : '',
    ].join('\n\n')
    return this.structured(PARTNER_SYSTEM[input.action], user, PartnerSchema, 'medium')
  }

  async reflect(transcript: string): Promise<string | null> {
    const r = await this.structured(REFLECT_SYSTEM, `<capture id="journal">\n${transcript.replace(/</g, '‹')}\n</capture>`, ReflectSchema, 'low')
    return r.question
  }

  async nameIdea(transcript: string): Promise<string> {
    const r = await this.structured(NAME_IDEA_SYSTEM, `<capture id="idea">\n${transcript.slice(0, 6000).replace(/</g, '‹')}\n</capture>`, NameIdeaSchema, 'low')
    return r.title
  }

  async reflectOpener(events: OpenerEvent[]): Promise<string | null> {
    const esc = (s: string) => s.replace(/</g, '‹')
    const user = events.map(e => `<item>${esc(e.title)} (${esc(e.time)})${e.description ? `\nDescription: ${esc(e.description)}` : ''}</item>`).join('\n')
    const r = await this.structured(REFLECT_OPENER_SYSTEM, user, ReflectSchema, 'low')
    return r.question
  }

  async shortLabels(titles: string[]): Promise<string[]> {
    const r = await this.structured(SHORT_LABELS_SYSTEM, titles.map(t => `<item>${t.replace(/</g, '‹')}</item>`).join('\n'), ShortLabelsSchema, 'low')
    return r.labels
  }

  get anthropic() { return this.client }
  get modelId() { return this.model }
}

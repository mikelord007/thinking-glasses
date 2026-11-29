import type Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import type { ResearchFinding, ResearchSource } from '../../shared/types.js'
import { RESEARCH_SYNTH_SYSTEM, RESEARCH_SYSTEM } from '../ai/prompts.js'
import { ResearchSynthesisSchema, type ResearchSynthesis } from '../ai/types.js'

export interface ResearchResult { takeaway: string; findings: ResearchFinding[]; sources: ResearchSource[] }

export interface ResearchProvider {
  readonly name: string
  readonly available: boolean
  readonly unavailableReason: string | null
  /** Only the question and the idea title are ever sent; journal content never is. */
  research(question: string, ctx: { threadTitle: string }): Promise<ResearchResult>
}

export class ResearchUnavailableError extends Error {}

export class UnavailableResearch implements ResearchProvider {
  readonly name = 'none'
  readonly available = false
  constructor(readonly unavailableReason: string) {}
  async research(): Promise<ResearchResult> { throw new ResearchUnavailableError(this.unavailableReason) }
}

/** Keep only urls that were actually returned by the search tool; evidence without a source becomes inference. */
export function guardResearch(s: ResearchSynthesis, sources: ResearchSource[]): ResearchResult {
  const allowed = new Set(sources.map(x => x.url))
  const findings: ResearchFinding[] = s.findings.map(f => {
    const urls = f.sourceUrls.filter(u => allowed.has(u))
    const kind = f.kind === 'evidence' && urls.length === 0 ? 'inference' : f.kind
    return { statement: f.statement.slice(0, 500), kind, sourceUrls: urls }
  }).slice(0, 8)
  const used = new Set(findings.flatMap(f => f.sourceUrls))
  return {
    takeaway: s.takeaway.slice(0, 160),
    findings,
    sources: sources.filter(x => used.has(x.url)).concat(sources.filter(x => !used.has(x.url))).slice(0, 10),
  }
}

/** Real web research using Claude's server-side web search tool (results carry real URLs). */
export class ClaudeWebResearch implements ResearchProvider {
  readonly available = true
  readonly unavailableReason = null
  readonly name: string
  constructor(private client: Anthropic, private model: string) { this.name = `Claude web search (${model})` }

  async research(question: string, ctx: { threadTitle: string }): Promise<ResearchResult> {
    const messages: Anthropic.Beta.BetaMessageParam[] = [{
      role: 'user',
      content: `Idea being developed: <item>${ctx.threadTitle}</item>\nQuestion to research: <item>${question.replace(/</g, '‹')}</item>`,
    }]
    const sources = new Map<string, ResearchSource>()
    let answer = ''
    for (let i = 0; i < 4; i++) {
      const res = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: 16000,
        system: RESEARCH_SYSTEM,
        messages,
        tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 4 }],
        output_config: { effort: 'medium' },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      })
      if (res.stop_reason === 'refusal') throw new Error('Research request was declined by the model')
      for (const block of res.content) {
        if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
          for (const r of block.content) if (r.type === 'web_search_result') sources.set(r.url, { url: r.url, title: r.title ?? null })
        }
        if (block.type === 'text') {
          answer += block.text
          for (const c of block.citations ?? []) {
            if (c.type === 'web_search_result_location') sources.set(c.url, { url: c.url, title: c.title ?? null })
          }
        }
      }
      if (res.stop_reason !== 'pause_turn') break
      messages.push({ role: 'assistant', content: res.content as Anthropic.Beta.BetaContentBlockParam[] })
    }
    if (sources.size === 0) {
      return {
        takeaway: 'No web sources were found for this question.',
        findings: [{ statement: 'The search returned no usable sources, so nothing here is verified.', kind: 'uncertainty', sourceUrls: [] }],
        sources: [],
      }
    }
    const srcList = [...sources.values()]
    const synth = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 8000,
      system: RESEARCH_SYNTH_SYSTEM,
      messages: [{
        role: 'user',
        content: `Question: <item>${question.replace(/</g, '‹')}</item>\n\nResearched answer:\n<summary>${answer.replace(/</g, '‹')}</summary>\n\nSources:\n${srcList.map(s => `<source url="${s.url}">${(s.title ?? '').replace(/</g, '‹')}</source>`).join('\n')}`,
      }],
      output_config: { format: betaZodOutputFormat(ResearchSynthesisSchema), effort: 'low' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    })
    if (!synth.parsed_output) throw new Error('Research synthesis returned no structured output')
    return guardResearch(synth.parsed_output, srcList)
  }
}

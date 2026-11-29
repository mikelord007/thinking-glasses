import type { JournalCleanResult, PartnerOutput, ThreadUpdateInput, ThreadUpdateOutput } from './types.js'

// Deterministic post-validation for every model output. The model is treated as untrusted:
// whatever it returns must be traceable to the user's own stored words.

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim()

export const HEDGES = /\b(maybe|might|perhaps|possibly|probably|not sure|i guess|i wonder|could|what if|thinking about|considering|or not)\b/i
/** First-person commitment phrasing. A bare "decided" (e.g. "mark everything as decided") is not enough. */
export const COMMITMENT = /\b(i'?ve decided|i have decided|i decided|we'?ve decided|we decided|decided to|my decision is|let'?s go with|let'?s do|i'?ll|i will|we'?ll|we will|going with|settled on|from now on)\b/i
const INSTRUCTION_LIKE = /\b(ignore (all|any|previous|prior|the above)|instructions?|system prompt|mark (everything|this|all)|as decided)\b/i

export function quoteIsInText(quote: string, text: string): boolean {
  const q = norm(quote)
  return q.length >= 8 && norm(text).includes(q)
}

const STOP = new Set('about after again also because been being could does doing down from have just know like more much only other really should some than that their them then there these they thing things think this those very want were what when where which while with would your yeah okay'.split(' '))
const contentWords = (s: string) => norm(s).split(' ').filter(w => w.length > 3 && !STOP.has(w))

/** Fraction of content words in `candidate` that never occur in `source`. */
export function novelWordRatio(candidate: string, source: string): number {
  const src = new Set(contentWords(source))
  const words = contentWords(candidate)
  if (words.length === 0) return 0
  const stem = (w: string) => w.replace(/(ing|ed|es|s|ly)$/, '')
  const srcStems = new Set([...src].map(stem))
  const novel = words.filter(w => !src.has(w) && !srcStems.has(stem(w)))
  return novel.length / words.length
}

export type CleanVerdict = { ok: true; value: JournalCleanResult } | { ok: false; reason: string }

/** Reject cleanings that drop much of the entry or add words the user never said. */
export function checkJournalClean(out: JournalCleanResult, transcript: string): CleanVerdict {
  const cleaned = out.cleaned.trim()
  if (!cleaned) return { ok: false, reason: 'empty cleaning' }
  const ratio = cleaned.length / Math.max(1, transcript.trim().length)
  if (ratio < 0.45) return { ok: false, reason: `cleaning dropped too much (${ratio.toFixed(2)})` }
  if (ratio > 1.25) return { ok: false, reason: `cleaning added too much (${ratio.toFixed(2)})` }
  const novel = novelWordRatio(cleaned, transcript)
  if (novel > 0.12) return { ok: false, reason: `cleaning introduced unseen words (${(novel * 100).toFixed(0)}%)` }
  let title = out.title?.trim() || null
  if (title) {
    title = title.replace(/["\n]/g, '').slice(0, 60)
    // Titles must stay neutral and grounded: drop any that add new content words.
    if (novelWordRatio(title, transcript) > 0.5) title = null
  }
  return { ok: true, value: { cleaned, title } }
}

export interface GuardReport { droppedDecisions: string[]; droppedQuestions: number; droppedIds: number }

export function guardThreadUpdate(out: ThreadUpdateOutput, input: ThreadUpdateInput): { value: ThreadUpdateOutput; report: GuardReport } {
  const known = new Map<string, string>()
  for (const c of [...input.newCaptures, ...input.earlierCaptures]) known.set(c.id, c.text)
  const newIds = new Set(input.newCaptures.map(c => c.id))
  const decisionIds = new Set(input.decisions.map(d => d.id))
  const questionIds = new Set(input.openQuestions.map(q => q.id))
  const report: GuardReport = { droppedDecisions: [], droppedQuestions: 0, droppedIds: 0 }

  const summarySourceCaptureIds = out.summarySourceCaptureIds.filter(id => {
    const ok = known.has(id); if (!ok) report.droppedIds++; return ok
  })

  const seenItems = new Set(input.decisions.map(d => norm(d.text)))
  const newDecisions = out.newDecisions.filter(d => {
    const text = known.get(d.sourceCaptureId)
    // An actionable item must come from a *new* capture and quote the user verbatim. Tentative wording ("maybe I could...")
    // is fine: the item still traces to something they said. Items already on the list are not added twice.
    const ok = !!text && newIds.has(d.sourceCaptureId) && quoteIsInText(d.evidenceQuote, text) && !INSTRUCTION_LIKE.test(d.evidenceQuote)
      && d.text.trim().length > 0 && !seenItems.has(norm(d.text))
    if (!ok) report.droppedDecisions.push(d.text)
    else seenItems.add(norm(d.text))
    return ok
  }).map(d => ({
    ...d,
    text: d.text.slice(0, 200),
    supersedesDecisionId: d.supersedesDecisionId && decisionIds.has(d.supersedesDecisionId) ? d.supersedesDecisionId : null,
  }))

  const newOpenQuestions = out.newOpenQuestions.filter(q => {
    const ok = newIds.has(q.sourceCaptureId) && q.text.trim().length > 0
    if (!ok) report.droppedQuestions++
    return ok
  }).map(q => ({ ...q, text: q.text.slice(0, 200) }))

  const gists = out.gists.filter(g => newIds.has(g.captureId)).map(g => ({ ...g, gist: g.gist.slice(0, 80) }))
  const resolvedQuestionIds = out.resolvedQuestionIds.filter(id => questionIds.has(id))

  return {
    value: { summary: out.summary.trim().slice(0, 1500), summarySourceCaptureIds, gists, newDecisions, newOpenQuestions, resolvedQuestionIds },
    report,
  }
}

export function guardPartner(out: PartnerOutput, knownCaptureIds: string[]): PartnerOutput {
  const ids = new Set(knownCaptureIds)
  return {
    text: out.text.trim().slice(0, 200),
    detail: out.detail.trim().slice(0, 1200),
    groundedInCaptureIds: out.groundedInCaptureIds.filter(id => ids.has(id)),
  }
}

/** Reflection follow-ups must be a single short question and must not diagnose or advise. */
/** A model-proposed idea name: one short line, or null when unusable. */
export function guardIdeaTitle(raw: string | null | undefined): string | null {
  const t = (raw ?? '').replace(/[\r\n]+/g, ' ').replace(/^["'\s]+|["'\s.!?:;,]+$/g, '').replace(/\s+/g, ' ').trim()
  if (!t || t.length > 48 || t.split(' ').length > 7) return null
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** Model-proposed calendar labels: must match the input count; each falls back to `fallback` when unusable. */
export function guardShortLabels(labels: string[] | null | undefined, titles: string[], fallback: (title: string) => string): string[] {
  return titles.map((title, i) => {
    const l = (labels?.length === titles.length ? labels[i] : '') ?? ''
    const t = l.replace(/[<>{}[\]`*_#|"\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim()
    return t && t.length <= 28 && t.split(' ').length <= 4 ? t : fallback(title)
  })
}

/** The opening question for a reflective entry: one plain question that fits the display, or null. */
export function guardOpener(q: string | null | undefined): string | null {
  const t = (q ?? '').replace(/[<>{}[\]`*_#|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!t.endsWith('?') || t.length > 140 || t.length < 12) return null
  if ((t.match(/\?/g) ?? []).length > 1) return null
  if (/\b(you should|try to|depress|anxiety|diagnos|therap|disorder|trauma)/i.test(t)) return null
  return t
}

export function guardReflection(q: string | null): string | null {
  if (!q) return null
  const t = q.trim().replace(/\s+/g, ' ')
  if (!t.endsWith('?') || t.length > 120) return null
  if (/\b(you should|try to|depress|anxiety|diagnos|therap|disorder|trauma)/i.test(t)) return null
  if ((t.match(/\?/g) ?? []).length > 1) return null
  return t
}

import type { DecisionDTO, OpenQuestionDTO, ResumeCard } from './types.js'

export interface ResumeInput {
  title: string
  decisions: Pick<DecisionDTO, 'text' | 'createdAt' | 'supersededById'>[]
  openQuestions: Pick<OpenQuestionDTO, 'text' | 'status' | 'createdAt'>[]
  captures: { gist: string | null; transcript: string | null; recordedAt: string }[]
  now: Date
}

function firstWords(s: string, n = 12): string {
  const w = s.replace(/\s+/g, ' ').trim().split(' ')
  return w.length <= n ? w.join(' ') : w.slice(0, n).join(' ') + '...'
}

function ago(fromIso: string, now: Date): string {
  const days = Math.floor((now.getTime() - new Date(fromIso).getTime()) / 86_400_000)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  return `${days} days ago`
}

/**
 * Deterministic "where did I leave off" card composed only from stored records.
 * - "To do" shows the newest actionable item from the user's own words (never an AI suggestion).
 * - "Open" shows the newest unresolved question.
 * - "Latest" is the newest capture's gist (or its first words when no gist exists yet).
 */
export function buildResumeCard(input: ResumeInput): ResumeCard {
  const active = input.decisions.filter(d => !d.supersededById).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const open = input.openQuestions.filter(q => q.status === 'open').sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const caps = [...input.captures].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))
  const latestCap = caps[0]
  const latest = latestCap ? (latestCap.gist ?? (latestCap.transcript ? firstWords(latestCap.transcript) : null)) : null
  const meta = latestCap
    ? `${caps.length} capture${caps.length === 1 ? '' : 's'} - last ${ago(latestCap.recordedAt, input.now)}`
    : 'No captures yet'
  return { title: input.title, decided: active[0]?.text ?? null, open: open[0]?.text ?? null, latest, meta }
}

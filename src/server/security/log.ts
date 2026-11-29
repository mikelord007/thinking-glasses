// Structured logger with redaction. Transcripts and journal text are never logged; only ids.
const SECRET_PATTERNS: RegExp[] = [
  /\b(sk-ant-[A-Za-z0-9_-]{8,})/g,
  /\b(sk-[A-Za-z0-9_-]{16,})/g,
  /\b(ntn_[A-Za-z0-9]{8,})/g,
  /\b(secret_[A-Za-z0-9]{8,})/g,
  /\b(ya29\.[A-Za-z0-9._-]{8,})/g,
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  /([?&](code|state|token|access_token|refresh_token)=)[^&\s]+/gi,
]

export function redact(s: string): string {
  let out = s
  for (const p of SECRET_PATTERNS) {
    out = out.replace(p, (_m, g1: string) => (g1 && /[=\s]$/.test(g1) ? `${g1}[redacted]` : '[redacted]'))
  }
  return out
}

type Level = 'debug' | 'info' | 'warn' | 'error'
const levels: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const minLevel = levels[(process.env.LOG_LEVEL as Level) ?? 'info'] ?? 20
const silent = process.env.VITEST === 'true' && !process.env.LOG_IN_TESTS

function emit(level: Level, msg: string, fields?: Record<string, unknown>) {
  if (silent || levels[level] < minLevel) return
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields })
  const safe = redact(line)
  if (level === 'error' || level === 'warn') console.error(safe)
  else console.log(safe)
}

export const log = {
  debug: (m: string, f?: Record<string, unknown>) => emit('debug', m, f),
  info: (m: string, f?: Record<string, unknown>) => emit('info', m, f),
  warn: (m: string, f?: Record<string, unknown>) => emit('warn', m, f),
  error: (m: string, f?: Record<string, unknown>) => emit('error', m, f),
}

export function errMsg(e: unknown): string {
  return redact(e instanceof Error ? e.message : String(e)).slice(0, 500)
}

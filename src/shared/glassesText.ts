// Text helpers for the G2 display. Limits verified against Even Hub docs (see docs/PLATFORM.md):
// text container content <= 999 bytes is the safe limit, list items <= 63 bytes,
// contextual menu names <= 31 bytes (docs disagree between 31/32; we use the stricter).

export const TEXT_SAFE_BYTES = 990
export const LIST_ITEM_BYTES = 63
export const MENU_NAME_BYTES = 31
export const LIST_MAX_ITEMS = 20

const enc = new TextEncoder()
export const byteLen = (s: string) => enc.encode(s).length

/** Truncate to a UTF-8 byte budget without splitting a code point; adds "..." when cut. */
export function clipBytes(s: string, max: number): string {
  if (byteLen(s) <= max) return s
  const ell = '...'
  let out = ''
  for (const ch of s) {
    if (byteLen(out + ch) + ell.length > max) break
    out += ch
  }
  return out.trimEnd() + ell
}

/**
 * Replace characters the single firmware font may not have with ASCII equivalents.
 * The firmware silently drops unsupported glyphs, so we stay in printable ASCII.
 */
export function glassesSafe(s: string): string {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/·/g, '-')
    .replace(/[^\x20-\x7e\n\u2605]/g, '') // the star is one of the glyphs Even documents as rendering reliably
}

/** Word-wrap to a column width (approximate; the firmware font is proportional). */
export function wrap(s: string, width = 44): string[] {
  const lines: string[] = []
  for (const para of s.split('\n')) {
    let line = ''
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if ((line + ' ' + word).trim().length > width) {
        if (line) lines.push(line)
        line = word
      } else line = (line + ' ' + word).trim()
    }
    lines.push(line)
  }
  return lines
}

/** Keep a glanceable card: at most `maxLines` wrapped lines. */
export function glance(s: string, maxLines = 3, width = 44): string {
  const lines = wrap(glassesSafe(s), width)
  if (lines.length <= maxLines) return lines.join('\n')
  const kept = lines.slice(0, maxLines)
  kept[maxLines - 1] = kept[maxLines - 1].replace(/\s*\S*$/, '') + '...'
  return kept.join('\n')
}

export function listItem(s: string): string {
  return clipBytes(glassesSafe(s).replace(/\n/g, ' '), LIST_ITEM_BYTES)
}

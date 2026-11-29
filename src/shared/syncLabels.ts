import type { SyncInfo } from './types.js'

/** The only place sync wording is defined, so "Saved to Notion" can never appear early. */
export function syncLabel(s: SyncInfo): string {
  const where = s.target === 'simulated-notion' ? 'simulated Notion (demo)' : 'Notion'
  switch (s.state) {
    case 'local': return s.target === 'none' ? 'Saved (Notion not connected)' : 'Saved locally'
    case 'queued': return `Saved locally - queued for ${where}`
    case 'syncing': return `Saved locally - syncing to ${where}`
    case 'synced': return `Saved to ${where}`
    case 'failed': return `Saved locally - ${where} sync failed, retry available`
  }
}

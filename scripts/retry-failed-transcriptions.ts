// Re-queue every capture whose transcription failed but whose audio is still kept.
// The running server's worker picks the jobs up. Usage: npx tsx scripts/retry-failed-transcriptions.ts
import path from 'node:path'
import { loadConfig } from '../src/server/config.js'
import { AppContext } from '../src/server/context.js'
import { Db } from '../src/server/db/db.js'
import { Services } from '../src/server/services.js'

try { process.loadEnvFile('.env') } catch { /* no .env */ }
const cfg = loadConfig()
const db = new Db(path.join(cfg.dataDir, 'thinking-glasses.sqlite'))
const svc = new Services(new AppContext(db, cfg))
const rows = db.all<{ id: string; user_id: string }>("SELECT id, user_id FROM captures WHERE transcript_status = 'failed' AND audio_path IS NOT NULL AND audio_deleted_at IS NULL")
for (const r of rows) {
  try { svc.retryTranscription(r.user_id, r.id); console.log('queued', r.id) } catch (e) { console.log('skipped', r.id, e instanceof Error ? e.message : e) }
}
console.log(`${rows.length} capture(s) checked`)

// Re-read the captures of ideas that have no actionable items yet, so items are extracted with the current rules.
// Each idea gets a new summary version (earlier versions are kept). The running server's worker does the work.
// Demo accounts are skipped. Usage: npx tsx scripts/reextract-items.ts
import path from 'node:path'
import { loadConfig } from '../src/server/config.js'
import { AppContext } from '../src/server/context.js'
import { Db } from '../src/server/db/db.js'

try { process.loadEnvFile('.env') } catch { /* no .env */ }
const cfg = loadConfig()
const db = new Db(path.join(cfg.dataDir, 'thinking-glasses.sqlite'))
const ctx = new AppContext(db, cfg)
const threads = db.all<{ id: string; user_id: string; title: string }>(`
  SELECT t.id, t.user_id, t.title FROM threads t JOIN users u ON u.id = t.user_id
  WHERE u.mode != 'demo' AND t.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.thread_id = t.id AND d.superseded_by_id IS NULL)
    AND EXISTS (SELECT 1 FROM captures c WHERE c.thread_id = t.id AND c.transcript_status = 'done')`)
for (const t of threads) {
  db.run("UPDATE captures SET incorporated_version = NULL WHERE thread_id = ? AND transcript_status = 'done'", [t.id])
  ctx.queue.enqueue(t.user_id, 'thread.update', { threadId: t.id }, `thread.update:${t.id}`, { serialKey: `thread:${t.id}`, replaceDone: true })
  console.log('queued', t.title)
}
console.log(`${threads.length} idea(s) queued`)
process.exit(0)

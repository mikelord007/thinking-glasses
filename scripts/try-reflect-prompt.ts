// Ask the live services for today's "Help me reflect" opening question, for each account with Google Calendar connected.
// Prints the question only (no event details). Usage: npx tsx scripts/try-reflect-prompt.ts
import path from 'node:path'
import { loadConfig } from '../src/server/config.js'
import { AppContext } from '../src/server/context.js'
import { Db } from '../src/server/db/db.js'
import { Services } from '../src/server/services.js'
import { localDateOf } from '../src/shared/time.js'

try { process.loadEnvFile('.env') } catch { /* no .env */ }
const cfg = loadConfig()
const db = new Db(path.join(cfg.dataDir, 'thinking-glasses.sqlite'))
const svc = new Services(new AppContext(db, cfg))
const rows = db.all<{ user_id: string; time_zone: string }>('SELECT g.user_id, u.time_zone FROM google_connections g JOIN users u ON u.id = g.user_id')
for (const r of rows) {
  const started = Date.now()
  const out = await svc.reflectPrompt(r.user_id, localDateOf(new Date(), r.time_zone), r.time_zone)
  console.log(`${out.source} (${Date.now() - started} ms): ${out.question}`)
}
console.log(`${rows.length} connected account(s)`)
process.exit(0)

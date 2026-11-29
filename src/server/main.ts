import fs from 'node:fs'
import path from 'node:path'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { loadConfig } from './config.js'
import { AppContext } from './context.js'
import { Db } from './db/db.js'
import { createApp } from './app.js'
import { Services } from './services.js'
import { Worker } from './jobs/queue.js'
import { log } from './security/log.js'

export function buildServer(cfg = loadConfig()) {
  const db = new Db(path.join(cfg.dataDir, 'thinking-glasses.sqlite'))
  const ctx = new AppContext(db, cfg)
  const svc = new Services(ctx)
  const app = createApp(ctx, svc)
  const worker = new Worker(ctx.queue, {
    'capture.transcribe': (j, p) => svc.jobTranscribe(j, p),
    'journal.process': (j, p) => svc.jobJournal(j, p),
    'thread.update': (j, p) => svc.jobThreadUpdate(j, p),
    'notion.capture': (j, p) => svc.jobNotion(j, p),
    'notion.thread': (j, p) => svc.jobNotion(j, p),
    'research.run': (j, p) => svc.jobResearch(j, p),
  })
  if (cfg.staticDir && fs.existsSync(path.join(cfg.staticDir, 'index.html'))) {
    const root = path.relative(process.cwd(), cfg.staticDir) || '.'
    app.use('/*', serveStatic({ root }))
    app.get('*', serveStatic({ path: path.join(root, 'index.html') }))
  }
  return { app, ctx, svc, worker, db, cfg }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).replace(/\.ts$/, '.js') === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).replace(/\.ts$/, '.js')

if (isMain) {
  const { app, worker, cfg, ctx, svc } = buildServer()
  if (!cfg.encryptionKey) log.warn('APP_ENCRYPTION_KEY is not set: live Notion/Google connections are disabled until it is configured')
  if (cfg.workerEnabled) {
    worker.start()
    setInterval(() => { void svc.recoverStaleRecordings() }, 60_000).unref()
  }
  serve({ fetch: app.fetch, port: cfg.port }, info => {
    log.info('Thinking Glasses server listening', {
      port: info.port, publicBaseUrl: cfg.publicBaseUrl,
      ai: ctx.providers({ mode: 'real' } as never).ai.name,
      transcription: ctx.providers({ mode: 'real' } as never).transcriber.name,
    })
  })
  const shutdown = () => { worker.stop(); process.exit(0) }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

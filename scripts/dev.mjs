// Runs the API server (tsx watch) and the Vite dev server together.
import { spawn } from 'node:child_process'
const opts = { stdio: 'inherit', shell: true }
const procs = [spawn('npx tsx watch src/server/main.ts', opts), spawn('npx vite', opts)]
const stop = () => { for (const p of procs) p.kill(); process.exit(0) }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
for (const p of procs) p.on('exit', code => { if (code) { console.error('dev process exited', code); stop() } })

// Helpers for driving the official Even Hub simulator's automation API (npx evenhub-simulator --automation-port 9898 <url>).
// Usage: node scripts/sim.mjs <action|shot:name|console|wait:ms> ...
import fs from 'node:fs'
import { PNG } from 'pngjs'
const BASE = process.env.SIM_URL ?? 'http://127.0.0.1:9898'
const OUT = process.env.SIM_OUT ?? 'artifacts/simulator'
fs.mkdirSync(OUT, { recursive: true })
for (const step of process.argv.slice(2)) {
  if (step.startsWith('shot:')) {
    const buf = Buffer.from(await (await fetch(`${BASE}/api/screenshot/glasses`)).arrayBuffer())
    const png = PNG.sync.read(buf)
    // Lit pixels carry brightness in alpha: render as green on black for human viewing.
    for (let i = 0; i < png.data.length; i += 4) { const a = png.data[i + 3]; png.data[i] = 0; png.data[i + 1] = a; png.data[i + 2] = Math.round(a * 0.45); png.data[i + 3] = 255 }
    fs.writeFileSync(`${OUT}/${step.slice(5)}.png`, PNG.sync.write(png))
    console.log('saved', step.slice(5))
  } else if (step === 'console') {
    const j = await (await fetch(`${BASE}/api/console`)).json()
    await fetch(`${BASE}/api/console`, { method: 'DELETE' })
    for (const e of j.entries) if (!/ShadowTimers|audioPcm|EvenHub event|Flutter Bridge intercepted|\[vite\]/.test(e.message)) console.log(e.level, e.message.slice(0, 300))
  } else if (step.startsWith('wait:')) {
    await new Promise(r => setTimeout(r, Number(step.slice(5))))
  } else {
    const r = await fetch(`${BASE}/api/input`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: step }) })
    console.log(step, r.status)
    await new Promise(r => setTimeout(r, 700))
  }
}

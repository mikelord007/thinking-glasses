// One-off responsive check at a very narrow width: pages the main screenshot run does not visit,
// a very long idea name, and a list row that carries a sync status.
// Usage: node scripts/shot-narrow.mjs [baseUrl] [outDir]
import { chromium } from 'playwright'
const base = process.argv[2] ?? 'http://localhost:5173'
const out = process.argv[3] ?? 'artifacts/screenshots'
const browser = await chromium.launch()
const problems = []
for (const width of [280, 360]) {
  const ctx = await browser.newContext({ viewport: { width, height: 700 }, reducedMotion: 'reduce', timezoneId: 'Asia/Kolkata' })
  const page = await ctx.newPage()
  const check = async label => {
    const wide = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth
      return [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > vw + 1 || r.left < -1) && !e.closest('.sr-only, .skip') })
        .slice(0, 4).map(e => `${e.tagName.toLowerCase()}.${e.className} right=${Math.round(e.getBoundingClientRect().right)}`)
    })
    if (wide.length) problems.push(`${width}px ${label}: ${wide.join(' | ')}`)
  }
  await page.goto(base + '/#/connected/notion')
  await page.waitForSelector('.welcome'); await check('connected')
  await page.goto(base + '/'); await page.reload()
  await page.getByRole('button', { name: /Try the demo/ }).click()
  await page.waitForSelector('.demo-banner')
  const token = await page.evaluate(() => localStorage.getItem('tg.token'))
  const post = (p, body) => page.evaluate(async ([p, body, token]) => (await fetch(p, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json(), [p, body, token])
  await post('/api/demo/step', { step: 'morning' })
  await post('/api/threads', { title: 'Brainstorming - G2 Hackathon supercalifragilisticexpialidocious-unbroken-word-test' })
  await page.waitForTimeout(1500)
  await page.goto(base + '/#/ideas')
  await page.waitForSelector('.thread-list li')
  // A row with a sync status, as shown when Notion is not connected.
  await page.evaluate(() => {
    const li = document.querySelector('.thread-list li')
    const b = document.createElement('span'); b.className = 'badge badge-muted'
    b.innerHTML = '<span class="dot"></span>Saved (Notion not connected)'; li.appendChild(b)
  })
  await check('ideas'); await page.screenshot({ path: `${out}/narrow-${width}-ideas.png`, fullPage: true })
  await page.goto(base + '/#/today'); await page.waitForSelector('.resume'); await check('today')
  await page.screenshot({ path: `${out}/narrow-${width}-today.png`, fullPage: true })
  for (const r of ['captures', 'demo', 'sync', 'settings', 'journal']) {
    await page.goto(`${base}/#/${r}`); await page.waitForTimeout(700); await check(r)
  }
  await ctx.close()
}
await browser.close()
if (problems.length) { console.error(problems.join('\n')); process.exit(1) }
console.log('ok')

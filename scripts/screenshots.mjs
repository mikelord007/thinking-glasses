// Visual check of the companion on desktop and phone sizes, driving the demo story.
// Usage: node scripts/screenshots.mjs [baseUrl] [outDir]
import { chromium } from 'playwright'
import fs from 'node:fs'

const base = process.argv[2] ?? 'http://localhost:8787'
const out = process.argv[3] ?? 'artifacts/screenshots'
fs.mkdirSync(out, { recursive: true })

const browser = await chromium.launch()
const errors = []
async function run(name, viewport, colorScheme = 'light') {
  const ctx = await browser.newContext({ viewport, colorScheme, timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce' })
  const page = await ctx.newPage()
  // Every full-page screenshot also checks that nothing is wider than the screen.
  const shot = page.screenshot.bind(page)
  page.screenshot = async opts => {
    const wide = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth
      const bad = [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > vw + 1 || r.left < -1) && !e.closest('.sr-only, .skip') })
      return bad.slice(0, 4).map(e => `${e.tagName.toLowerCase()}.${e.className} right=${Math.round(e.getBoundingClientRect().right)} vw=${vw}`)
    })
    if (wide.length) errors.push(`${name} ${opts.path}: wider than the screen: ${wide.join(' | ')}`)
    return shot(opts)
  }
  page.on('console', m => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`) })
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`))
  await page.goto(base + '/')
  await page.waitForSelector('.welcome')
  await page.screenshot({ path: `${out}/${name}-01-welcome.png`, fullPage: true })
  await page.getByRole('button', { name: /Try the demo/ }).click()
  await page.waitForSelector('.demo-banner')
  await page.screenshot({ path: `${out}/${name}-02-today-empty.png`, fullPage: true })
  const token = await page.evaluate(() => localStorage.getItem('tg.token'))
  const call = (p, body) => page.evaluate(async ([p, body, token]) => {
    const r = await fetch(p, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return r.json()
  }, [p, body, token])
  const m = await call('/api/demo/step', { step: 'morning' })
  await page.waitForTimeout(1500)
  await call('/api/demo/step', { step: 'afternoon' })
  await page.waitForTimeout(1500)
  await call('/api/demo/step', { step: 'evening' })
  const s = await call('/api/demo/step', { step: 'challenge' })
  await page.evaluate(async ([id, token]) => fetch(`/api/suggestions/${id}`, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'candidate' }) }), [s.suggestionId, token])
  await call('/api/demo/step', { step: 'journal' })
  await page.waitForTimeout(2500)
  await page.goto(`${base}/#/today`)
  await page.waitForSelector('.resume')
  await page.screenshot({ path: `${out}/${name}-03-today.png`, fullPage: true })
  await page.goto(`${base}/#/thread/${m.threadId}`)
  await page.waitForSelector('.timeline .capture')
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${out}/${name}-04-thread.png`, fullPage: true })
  await page.locator('.notion-preview summary').click()
  await page.waitForTimeout(1200)
  await page.locator('.notion-preview').screenshot({ path: `${out}/${name}-05-sim-notion.png` })
  await page.goto(`${base}/#/journal`)
  await page.waitForSelector('.day-list li')
  await page.screenshot({ path: `${out}/${name}-06-journal.png`, fullPage: true })
  await page.locator('.day-list a').first().click()
  await page.waitForSelector('.journal-day .capture')
  await page.screenshot({ path: `${out}/${name}-07-journal-day.png`, fullPage: true })
  await page.goto(`${base}/#/settings`)
  await page.waitForSelector('.settings')
  await page.screenshot({ path: `${out}/${name}-08-settings.png`, fullPage: true })
  await page.goto(`${base}/#/sync`)
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${out}/${name}-09-sync.png`, fullPage: true })
  await page.goto(`${base}/#/glasses`)
  await page.waitForSelector('.lens-list li')
  await page.screenshot({ path: `${out}/${name}-10-glasses-home.png`, fullPage: true })
  // Drive the glasses preview: Ideas -> Workshop assistant -> Where did I leave off?
  await page.locator('.glasses-preview').focus()
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter')
  await page.waitForTimeout(600)
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter')
  await page.waitForTimeout(400)
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter')
  await page.waitForTimeout(800)
  await page.locator('.glasses-preview').screenshot({ path: `${out}/${name}-11-glasses-resume.png` })
  await ctx.close()
}

await run('desktop', { width: 1280, height: 900 })
await run('phone', { width: 390, height: 844 })
await run('narrow', { width: 280, height: 700 })
await browser.close()
if (errors.length) { console.error('Console errors:\n' + errors.join('\n')); process.exit(1) }
console.log('ok')

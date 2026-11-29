// Builds the Even Hub package (.ehpk).
// Usage: PUBLIC_BASE_URL=https://your-server.example node scripts/pack-glasses.mjs
// The backend origin is baked into the web build and added to the network whitelist in the packed manifest.
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const base = (process.argv[2] ?? process.env.PUBLIC_BASE_URL ?? 'http://localhost:8787').replace(/\/$/, '')
const origin = new URL(base).origin
if (origin.startsWith('http://') && !/^http:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(origin)) {
  console.error('Use HTTPS for a non-LAN backend (Even Hub networking rules).'); process.exit(1)
}
console.log(`Building glasses app for backend ${origin}`)
execSync('npx vite build', { stdio: 'inherit', env: { ...process.env, VITE_API_BASE: origin } })
const manifest = JSON.parse(fs.readFileSync('app.json', 'utf8'))
manifest.permissions = manifest.permissions.map(p => p.name === 'network' ? { ...p, whitelist: [origin] } : p)
fs.mkdirSync('build', { recursive: true })
fs.writeFileSync('build/app.json', JSON.stringify(manifest, null, 2))
const out = `build/thinking-glasses-${manifest.version}.ehpk`
execSync(`npx evenhub pack build/app.json dist -o ${out}`, { stdio: 'inherit' })
console.log(`Packed ${out} (${(fs.statSync(out).size / 1024).toFixed(0)} KB) for ${origin}`)
console.log(path.resolve(out))

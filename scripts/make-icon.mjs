// Generates the 24x24 store icon: pixels are transparent or #F4F4F4, in complete 2x2 blocks (Even Hub rule).
import fs from 'node:fs'
import { PNG } from 'pngjs'
const png = new PNG({ width: 24, height: 24 })
for (let by = 0; by < 12; by++) for (let bx = 0; bx < 12; bx++) {
  // 12x12 grid of 2x2 blocks: a ring with the left half filled (the ◐ mark).
  const dx = bx - 5.5, dy = by - 5.5, r = Math.sqrt(dx * dx + dy * dy)
  const on = (r <= 5.6 && r >= 4.2) || (r < 4.2 && dx < 0)
  for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
    const i = ((by * 2 + y) * 24 + (bx * 2 + x)) * 4
    png.data[i] = 0xf4; png.data[i + 1] = 0xf4; png.data[i + 2] = 0xf4; png.data[i + 3] = on ? 255 : 0
  }
}
fs.mkdirSync('assets', { recursive: true })
fs.writeFileSync('assets/icon.png', PNG.sync.write(png))
console.log('assets/icon.png written')

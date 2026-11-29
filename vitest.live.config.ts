import { defineConfig } from 'vitest/config'
// Opt-in live provider smoke tests. They call real paid APIs and require credentials in .env.
export default defineConfig({
  test: { include: ['tests/live/**/*.live.test.ts'], environment: 'node', testTimeout: 180000 },
})

import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'

export default defineConfig({
  plugins: [preact()],
  // Relative base so the same build works inside an .ehpk package and when served by the backend.
  base: './',
  server: {
    host: true,
    port: 5173,
    proxy: { '/api': 'http://localhost:8787', '/oauth': 'http://localhost:8787' },
  },
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
})

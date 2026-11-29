import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'

export default defineConfig({
  plugins: [preact()],
  // Relative base so the same build works inside an .ehpk package and when served by the backend.
  base: './',
  server: {
    host: true,
    port: 5173,
    // API_PORT lets the backend run elsewhere when 8787 is taken (set PORT to the same value).
    proxy: {
      '/api': `http://localhost:${process.env.API_PORT ?? 8787}`,
      '/oauth': `http://localhost:${process.env.API_PORT ?? 8787}`,
    },
  },
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
})

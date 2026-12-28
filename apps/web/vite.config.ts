import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  // The front page with its demo, and the app itself
  build: { rolldownOptions: { input: ['index.html', 'app/index.html'] } },
  test: { include: ['test/**/*.test.ts'] },
})

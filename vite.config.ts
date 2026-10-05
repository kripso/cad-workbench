import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5175,
    strictPort: true,
    allowedHosts: ['rolands-mac-mini.bee-justice.ts.net'],
  },
  preview: {
    host: '0.0.0.0',
    port: 4175,
    strictPort: true,
    allowedHosts: ['rolands-mac-mini.bee-justice.ts.net'],
  },
})

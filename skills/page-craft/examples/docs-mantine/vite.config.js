import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: '/mantine-docs/',
  server: { host: '127.0.0.1', port: 5182, strictPort: true },
})

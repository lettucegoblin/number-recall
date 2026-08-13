import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: '/numberrecall/',
  server: {
    port: 5173,
    proxy: {
      '/numberrecall/socket.io': {
        target: 'http://localhost:3001',
        ws: true
      }
    }
  }
})

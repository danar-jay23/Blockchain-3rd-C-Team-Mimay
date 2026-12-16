import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    minify: false,
    cssMinify: false,
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        configure(proxy) {
          proxy.on('proxyReq', (proxyRequest, request) => {
            if (request.socket.remoteAddress) {
              proxyRequest.setHeader('X-Forwarded-For', request.socket.remoteAddress)
            } else {
              proxyRequest.removeHeader('X-Forwarded-For')
            }
          })
        },
      },
    },
  },
})

import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { IncomingMessage } from 'node:http'

const proxyTarget = process.env.VITE_PA_PROXY_TARGET ?? 'http://127.0.0.1:8787'

function attachForwardedHost(proxy: {
  on: (event: 'proxyReq', listener: (proxyReq: { setHeader: (k: string, v: string) => void }, req: IncomingMessage) => void) => void
}) {
  proxy.on('proxyReq', (proxyReq, req) => {
    if (req.headers.host) {
      proxyReq.setHeader('X-Forwarded-Host', req.headers.host)
    }
  })
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api/v1': {
        target: proxyTarget,
        changeOrigin: true,
        configure: attachForwardedHost,
      },
      '/v1': {
        target: proxyTarget,
        changeOrigin: true,
        configure: attachForwardedHost,
      },
      '/ws': {
        target: proxyTarget,
        ws: true,
        changeOrigin: true,
        configure: attachForwardedHost,
      },
      '/healthz': {
        target: proxyTarget,
        changeOrigin: true,
        configure: attachForwardedHost,
      },
    },
  },
  build: {
    target: 'es2023',
    sourcemap: true,
  },
})

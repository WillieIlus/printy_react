import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiTarget = process.env.API_URL ?? 'http://127.0.0.1:4000';

export default defineConfig({
  plugins: [react()],
  server: {
    // Bind to all interfaces so the sandbox preview can reach it, and let any host through:
    // the preview is served from a proxied hostname, not localhost.
    host: '0.0.0.0',
    port: Number(process.env.WEB_PORT ?? 5173),
    strictPort: true,
    allowedHosts: true,
    // The browser talks to the API through this proxy on the same origin, so session
    // cookies work and no CORS exemption is needed.
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false, xfwd: false },
    },
  },
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 400,
  },
});

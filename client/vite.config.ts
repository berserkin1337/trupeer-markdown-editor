import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Phase 1: the client runs entirely against the in-browser mock in src/mockApi.ts, so by default
// no dev proxy is registered (the /api proxy is effectively a no-op). When the real backend is
// ready, start the client with `USE_REAL_API=1 npm run dev`: that single flag enables the proxy
// below AND switches src/api.ts over to the fetch-backed implementation.
const useRealApi = process.env.USE_REAL_API === '1';

export default defineConfig({
  plugins: [react()],
  define: {
    __USE_REAL_API__: JSON.stringify(useRealApi),
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: useRealApi
      ? {
          '/api': {
            target: 'http://localhost:4000',
            changeOrigin: true,
          },
        }
      : undefined,
  },
  preview: {
    port: 4173,
  },
});

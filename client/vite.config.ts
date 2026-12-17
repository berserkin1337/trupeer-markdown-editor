import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: Number(process.env.FOLIO_CLIENT_PORT ?? 5173),
    strictPort: true,
    proxy: { '/api': { target: `http://localhost:${process.env.PORT ?? 4000}`, changeOrigin: true } },
  },
  preview: {
    port: 4173,
  },
});

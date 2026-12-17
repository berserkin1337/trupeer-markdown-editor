import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  // The root scripts use the API. Running the client by itself still supports the browser mock.
  const useRealApi = process.env.USE_REAL_API === undefined
    ? mode === 'server'
    : process.env.USE_REAL_API === '1';

  return {
    plugins: [react()],
    define: {
      __USE_REAL_API__: JSON.stringify(useRealApi),
    },
    server: {
      port: Number(process.env.FOLIO_CLIENT_PORT ?? 5173),
      strictPort: true,
      proxy: useRealApi ? { '/api': { target: `http://localhost:${process.env.PORT ?? 4000}`, changeOrigin: true } } : undefined,
    },
    preview: {
      port: 4173,
    },
  };
});

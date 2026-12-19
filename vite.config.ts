import { defineConfig } from 'vite';

const apiPort = Number(process.env.API_PORT ?? 8787);

export default defineConfig({
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: `http://localhost:${apiPort}`, changeOrigin: false },
      '/auth': { target: `http://localhost:${apiPort}`, changeOrigin: false },
    },
  },
  build: { outDir: 'dist', chunkSizeWarningLimit: 1200 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
} as any);

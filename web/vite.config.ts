import { defineConfig } from 'vite';

const apiTarget = process.env.AR_API_URL || 'http://127.0.0.1:8080';

export default defineConfig({
  base: '/',
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
        ws: true,
      },
      '/LLM.md': {
        target: apiTarget,
        changeOrigin: true,
      },
      '/llms.txt': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) {
            return 'three-vendor';
          }
          return undefined;
        },
      },
    },
  },
});

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';

// The port is WEB_PORT in the repository's .env (default 5173), the same setting the API uses to know
// which address the screens come from, so the two cannot disagree.
const env = loadEnv('', fileURLToPath(new URL('../..', import.meta.url)), 'WEB_PORT');
const port = Number(env.WEB_PORT ?? 5173);

// The screens are static files; Nginx serves them and sends /api to the API (system-design §1).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { conditions: ['@eirs/source'] },
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:3000', changeOrigin: false },
      // The client API's description, linked from the API keys page.
      '/v1': { target: 'http://127.0.0.1:3000', changeOrigin: false },
    },
  },
  build: { outDir: 'dist/app', emptyOutDir: true, sourcemap: false },
});

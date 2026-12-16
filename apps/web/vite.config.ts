import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The screens are static files; Nginx serves them and sends /api to the API (system-design §1).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { conditions: ['@eirs/source'] },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:3000', changeOrigin: false } },
  },
  build: { outDir: 'dist/app', emptyOutDir: true, sourcemap: false },
});

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: true, // bind every interface — WSL2 localhost-forwarding is not guaranteed (see README)
    port: 8786,
    strictPort: true,
    proxy: {
      // Server runs on 8765 (already allowlisted in Muse's approval policy).
      '/api': 'http://127.0.0.1:8765',
    },
  },
});

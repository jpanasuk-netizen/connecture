import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      // Server runs on 8765 (already allowlisted in Muse's approval policy).
      '/api': 'http://127.0.0.1:8765',
    },
  },
});

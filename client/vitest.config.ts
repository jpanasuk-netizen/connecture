import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/**
 * Tests for the client.
 *
 * Kept separate from `vite.config.ts` because the tailwind plugin has nothing to
 * do with rendering a component in jsdom, and a test that has to build CSS is a
 * test that fails for a reason unrelated to the code under it.
 *
 * The panels are the logic worth covering: the traffic view's cursor rule, the
 * filter rules that must match the server's, the roster's disabled states, the
 * token panel's validation. All of that lives in component state, so jsdom plus
 * a mocked `api` is the honest way to reach it.
 */
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    setupFiles: ['./src/test/setup.ts'],
    // A leaked mock between tests is how a passing suite hides a broken panel.
    restoreMocks: true,
    clearMocks: true,
  },
});

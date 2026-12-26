import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Bound simultaneous SQLite and HTTP fixtures on busy WSL desktops.
    maxWorkers: 2,
    // `scripts/` is included because the operational scripts have logic worth
    // testing too — the hermes hook decides who may wake an agent, which is a
    // rule that should fail loudly rather than in production.
    include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs'],
    // Points CONNECTURE_HOME at a throwaway dir before any module loads, so a
    // test can never read or write the real ~/.connecture/state.json.
    setupFiles: ['./test/setup.ts'],
  },
});

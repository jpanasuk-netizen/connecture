import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Points CONNECTURE_HOME at a throwaway dir before any module loads, so a
    // test can never read or write the real ~/.connecture/state.json.
    setupFiles: ['./test/setup.ts'],
  },
});

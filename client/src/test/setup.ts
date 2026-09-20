import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

/**
 * Unmount anything a test rendered.
 *
 * Testing Library normally registers this itself, but only when it can detect a
 * global `afterEach` — which needs `globals: true`. This suite imports its
 * helpers explicitly instead, so the teardown is explicit too. Without it, a
 * panel left mounted keeps polling and leaks into the next test's assertions.
 */
afterEach(() => {
  cleanup();
});

// jsdom has no clipboard, and two panels offer a copy button. A stub that
// records the write is enough to assert the button copies what it claims to.
if (!navigator.clipboard) {
  const writes: string[] = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        writes.push(text);
      },
      __writes: writes,
    },
  });
}

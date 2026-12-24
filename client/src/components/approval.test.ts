import { expect, it, vi } from 'vitest';
import { reviewTargets } from './approval';
it('keeps local work free and asks before mixed remote delivery', () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  try {
    expect(reviewTargets(['local:one'], 'prompt', '')).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(reviewTargets(['local:one', 'api:openai', 'kiro'], 'prompt', 'context')).toBe(false);
    expect(confirm.mock.calls[0][0]).toMatch(/2 remote attempts/);
  } finally {
    confirm.mockRestore();
  }
});

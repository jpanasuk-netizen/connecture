import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { Data } from './Headquarters';
import type { View } from './MissionControl';
import { Command } from './Command';
const view = { missions: [], agents: [] } as unknown as View;
const h = {
  reviews: [],
  tickets: [],
  events: [],
  command: { debates: [], drills: [], claims: [], polls: [], links: [], replay: [] },
} as unknown as Data;
it('opens every command page without a model call or telemetry request', () => {
  const run = vi.fn();
  render(<Command {...{ view, h, run, name: String, show: vi.fn() }} />);
  for (const name of ['Discussion', 'Academy', 'Evidence', 'Replay', 'Approvals', 'Live'])
    fireEvent.click(screen.getByRole('button', { name }));
  expect(run).not.toHaveBeenCalled();
});
it('keeps emergency pause available during pending calls', () => {
  const run = vi.fn();
  render(<Command busy {...{ view, h, run, name: String, show: vi.fn() }} />);
  fireEvent.click(screen.getByText('Pause all missions'));
  expect(run).toHaveBeenCalledWith('pause');
});

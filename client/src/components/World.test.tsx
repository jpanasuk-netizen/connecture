import { render, fireEvent } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { World } from './World';
it('opens desks, tools and the Watercooler without dispatching', () => {
  const run = vi.fn(),
    show = vi.fn();
  const ui = render(
    <World
      view={{ agents: [{ id: 'leo', name: 'Leo' }], missions: [] } as any}
      h={
        {
          world: { flows: [], versions: [], checks: [], research: [] },
          desk: { sessions: [], profiles: [] },
          org: [],
          projects: [],
          missions: [],
          traffic: [],
          posts: [],
          studio: {},
        } as any
      }
      project=""
      choose={vi.fn()}
      show={show}
      name={String}
      run={run}
    />,
  );
  fireEvent.click(ui.getByText(/Watercooler/));
  expect(show).toHaveBeenCalledWith('Watercooler');
  fireEvent.click(ui.getByText('Leo'));
  expect((ui.getByLabelText('Recipient') as HTMLSelectElement).value).toBe('leo');
  for (const name of ['Assembly', 'Library', 'Research', 'Lab', 'Bridge'])
    fireEvent.click(ui.getByRole('button', { name }));
  expect(run).not.toHaveBeenCalled();
});

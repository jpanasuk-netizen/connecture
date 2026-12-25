import { it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Continuity } from './Continuity';
import type { Data } from './Headquarters';
import type { View } from './MissionControl';
function mount() {
  const h = {
    studio: { rooms: [], history: [] },
    projects: [{ id: 'p', title: 'Work', notes: 'Private' }],
    missions: [],
    docs: [],
    desk: {
      units: [],
      entries: [],
      sessions: [{ id: 's', title: 'Hidden', project: 'q', at: 1, text: 'Outside project' }],
      ratings: [],
      templates: [],
      profiles: [],
      rounds: [],
    },
  } as unknown as Data;
  const view = {
    local: [],
    agents: [
      { name: 'Alice', id: 'a' },
      { name: 'Bob', id: 'b' },
    ],
    missions: [],
    research: [],
  } as unknown as View;
  const run = vi.fn();
  render(<Continuity {...{ h, view, run, name: String, project: 'p', choose: vi.fn(), show: vi.fn() }} />);
  return run;
}
it('opens every Desk panel without dispatching, checking services or reading private notes', () => {
  const run = mount();
  for (const page of [
    'Sessions',
    'Brain',
    'Factory',
    'Arena',
    'Studio',
    'Dock',
    'Specialists',
    'Company',
    'Timeline',
  ]) {
    fireEvent.click(screen.getByRole('button', { name: page }));
    expect(screen.queryByText('Outside project')).toBeNull();
  }
  expect(run).not.toHaveBeenCalled();
});
it('keeps Factory instructions out of Arena, then requests just the chosen matchup', () => {
  const run = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Factory' }));
  fireEvent.change(screen.getByPlaceholderText('Mission goal'), { target: { value: 'secret' } });
  fireEvent.click(screen.getByRole('button', { name: 'Arena' }));
  const challenge = screen.getByPlaceholderText('Same challenge for both seats');
  expect(challenge).toHaveValue('');
  fireEvent.change(challenge, { target: { value: 'test' } });
  fireEvent.change(screen.getByLabelText('Seat 1'), { target: { value: 'a' } });
  fireEvent.change(screen.getByLabelText('Seat 2'), { target: { value: 'b' } });
  fireEvent.click(screen.getByText('Run one matchup'));
  expect(run).toHaveBeenCalledWith('studio', {
    desk: true,
    project: 'p',
    op: 'arena',
    team: ['a', 'b'],
    text: 'test',
    title: 'Research',
  });
});

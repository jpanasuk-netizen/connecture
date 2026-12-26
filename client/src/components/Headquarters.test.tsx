import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Headquarters from './Headquarters';
import type { View } from './MissionControl';

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

it('keeps one controls row and one usage panel across workspace switches and refreshes', async () => {
  const view = { agents: [], local: [], missions: [] } as unknown as View;
  const data = {
    missions: [], tickets: [], projects: [], events: [], revenue: [], radar: [], reviews: [],
    studio: { offline: false },
  };
  const fetch = vi.fn(async () => Response.json(data));
  vi.stubGlobal('fetch', fetch);
  history.replaceState(null, '', '#missions/Forge');
  const { container } = render(<Headquarters view={view} refresh={vi.fn()} />);
  await screen.findByText('Workspace controls');
  for (const tab of ['Research', 'Forge', 'Research', '', 'Forge', 'Research', 'Forge', '']) {
    await act(async () => {
      history.replaceState(null, '', '#missions/' + tab);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getAllByText(/Search & navigate/)).toHaveLength(1);
    expect(screen.getAllByText(tab ? 'Workspace controls' : 'All workspaces & settings')).toHaveLength(1);
    expect(container.querySelectorAll('.mc-meter')).toHaveLength(1);
  }
  expect(fetch.mock.calls.length).toBeGreaterThan(1);
});

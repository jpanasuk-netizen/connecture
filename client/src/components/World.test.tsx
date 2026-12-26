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
  expect(show).toHaveBeenCalledWith('#watercooler');
  fireEvent.click(ui.getByText('Leo'));
  expect((ui.getByLabelText('Recipient') as HTMLSelectElement).value).toBe('leo');
  for (const name of [
    'Assembly',
    'Library',
    'Research',
    'Lab',
    'Bridge',
    'Chief of staff',
    'Strategy',
    'Replay',
    'Universe',
    'Foundry',
    'Resources',
    'Packages',
  ])
    fireEvent.click(ui.getByRole('button', { name }));
  expect(run).not.toHaveBeenCalled();
});

import { staticMarkup } from './Intelligence';
it('allows basic formatting while escaping active document content', () => {
  const html = staticMarkup(
    '<h1>Report</h1><script>alert(1)</script><meta http-equiv="refresh"><img src="https://example.org/"><p onclick="bad()">click</p>',
  );
  expect(html).toContain('<h1>Report</h1>');
  expect(html).not.toMatch(/<(script|img|meta|p )/);
});

import { render, screen, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { StudioPanel, studioTabs, Social } from './StudioPanel';
import type { Data } from './Headquarters';
import type { View } from './MissionControl';
import { emptyStudio } from '../../../server/src/services/studio-data';
const view = { agents: [{ id: 'leo', name: 'Leo' }], missions: [] } as unknown as View;
const h = {
  org: [],
  traffic: [],
  studio: emptyStudio(),
  projects: [{ id: 'p', title: 'Test' }],
  docs: [],
  posts: [{ id: '1', handle: 'leo', text: 'Hello #test' }],
} as unknown as Data;
it.each(studioTabs)('opens %s without dispatch', (tab) => {
  const run = vi.fn();
  const { container } = render(
    <StudioPanel {...{ view, h, run, name: String, project: 'p', choose: vi.fn(), tab, show: vi.fn() }} />,
  );
  expect(container.textContent).toBeTruthy();
  expect(run).not.toHaveBeenCalled();
});
it('shows actual posts, searches locally and only asks Loyal on click', () => {
  const run = vi.fn();
  render(<Social {...{ h, view, run }} />);
  expect(screen.getByText('Hello #test')).toBeTruthy();
  fireEvent.click(screen.getByText('#test · 1'));
  expect(run).not.toHaveBeenCalled();
});

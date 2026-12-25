import { it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Operations, operationTabs } from './Operations';
import type { Data } from './Headquarters';
import type { View } from './MissionControl';
const h = { bench: { board: [], receipts: [], snapshots: [] }, projects: [], ratings: [] } as unknown as Data;
const view = {
  agents: [],
  missions: [{ id: 'x', state: 'review', goal: 'Review', agents: ['leo'], outputs: ['Example'] }],
} as unknown as View;
it.each(operationTabs)('opens %s without dispatch', (tab) => {
  const run = vi.fn(),
    show = vi.fn();
  render(<Operations {...{ tab, view, h, run, show, name: String, project: '', choose: vi.fn() }} />);
  if (tab === 'Workbench') {
    fireEvent.change(screen.getByLabelText('Mission replay'), { target: { value: 'x' } });
    fireEvent.click(screen.getByText(/Prepare handoff/));
    expect(show).toHaveBeenCalledWith('Council');
  }
  expect(run).not.toHaveBeenCalled();
});

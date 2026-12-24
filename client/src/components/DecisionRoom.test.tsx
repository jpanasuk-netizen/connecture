import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Spending, DecisionRoom } from './DecisionRoom';
import type { View } from './MissionControl';
import { emptyHQ } from '../../../server/src/services/hq-data';

it('does not run evidence checks when opening the room', () => {
  const run = vi.fn();
  const view = {
    local: ['Loyal 6GB (llama-server 8095)'],
    agents: [],
    missions: [{ id: 'a', state: 'review', goal: 'Check the lab', agents: ['leo'], outputs: ['reply'] }],
  } as unknown as View;
  render(<DecisionRoom view={view} run={run} paused={false} />);
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(/Run evidence check/));
  expect(run).toHaveBeenCalledWith('auditDecision', { id: 'a' });
});
it('offers a manual remote stop without pausing local work', () => {
  const run = vi.fn();
  const h = {
    ...emptyHQ(),
    meter: {
      day: '2026-12-24',
      calls: 4,
      localCalls: 2,
      tokens: 50,
      localTokens: 500,
      missing: 1,
      cost: 0,
      unpriced: 1,
    },
  };
  render(<Spending h={h} run={run} name={(s) => s} />);
  expect(screen.getByText('500 reported tokens')).toBeTruthy();
  fireEvent.click(screen.getByText('Local calls only'));
  expect(run).toHaveBeenCalledWith('dailyRemote', { limit: 0 });
});

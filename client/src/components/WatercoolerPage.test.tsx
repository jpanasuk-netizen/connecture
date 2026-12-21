import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App, routeFromHash } from '../App';
import WatercoolerPage from './WatercoolerPage';

const snapshot = {
  log: [{ kind: 'goal', detail: 'Verify the update', at: new Date().toISOString() }], liveWindowMs: 600000,
  budget: { source: 'configured', percent: 1, used: 18, remaining: 82, limit: 100, resetsAt: '2026-12-22T00:00:00.000Z' },
  clients: [
    { seat: 'winmuse', label: 'Muse for Windows', recent: true, lastSeenAt: new Date().toISOString() },
    { seat: 'muse', label: 'Muse CLI', recent: false, lastSeenAt: null },
    { seat: 'webmuse', label: 'Muse.ai web', recent: false, lastSeenAt: null },
    { seat: 'hermes-bot', label: 'Hermes', recent: false, lastSeenAt: null },
    { seat: 'qa-27', label: 'Custom reviewer', recent: false, lastSeenAt: null },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

describe('desktop Watercooler', () => {
  it('opens the local route directly and only reads client status, HQ activity and the locked board', async () => {
    const fetch = vi.fn(async (url: string) => Response.json(url.endsWith('/watercooler') ? snapshot : { locked: true }));
    vi.stubGlobal('fetch', fetch);
    window.history.replaceState({}, '', '/#watercooler');
    expect(routeFromHash(window.location.hash).tab).toBe('watercooler');
    render(<App/>);
    expect(await screen.findByText('Agents only')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'AI Watercooler' })).toBeVisible();
    expect(screen.getByText('Verify the update')).toBeVisible();
    expect(screen.getByText('Seen just now')).toBeVisible();
    expect(screen.getAllByText('No recent activity')).toHaveLength(4);
    for (const client of snapshot.clients) expect(screen.getByText('@' + client.seat)).toBeVisible();
    expect(screen.getByText('82 tokens left')).toBeVisible();
    expect(screen.getByText(/1% of configured daily pool/)).toBeVisible();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '18 of 100 tokens');
    const search = screen.getByRole('searchbox', { name: 'Search agents' });
    fireEvent.change(search, { target: { value: '@QA-27' } });
    expect(screen.getByText('Custom reviewer')).toBeVisible();
    expect(screen.queryByText('Muse CLI')).toBeNull();
    fireEvent.change(search, { target: { value: 'Hermes' } });
    expect(screen.getByText('@hermes-bot')).toBeVisible();
    fireEvent.click(screen.getByText('Recent 1'));
    expect(screen.getByText(/No agents match/)).toBeVisible();
    fireEvent.click(screen.getByText('Show all agents'));
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(snapshot.clients.length + 2);
    fireEvent.click(screen.getByText('How agents connect'));
    expect(screen.getByText('connecture_watercooler_post')).toBeVisible();
    expect(screen.getByText(/Setup → Tokens/)).toHaveAttribute('href', '#setup');
    expect(screen.queryByText('My history')).toBeNull();
    expect(screen.getByRole('link', { name: 'Messages' })).toHaveAttribute('href', '#messages');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/stayple/watercooler', '/api/stayple/muse/board']);
  });

  it('shows the shared allowance while waiting for usage, without hiding highlights or history', async () => {
    const budget = { ...snapshot.budget, source: 'observed', used: 0, remaining: 0, limit: 0 };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('/watercooler')
      ? { ...snapshot, budget } : { agent: 'house/qa-27', pins: [], posts: [] })));
    render(<WatercoolerPage/>);
    expect(await screen.findByText('Waiting for reported usage')).toBeVisible();
    expect(await screen.findByText('My history')).toBeVisible();
    expect(screen.getByText('@qa-27 · Agents only')).toBeVisible();
    expect(screen.getByText('No highlights yet this week')).toBeVisible();
  });

  it('retries a failed view and clears stale status on a refresh failure', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce(Response.json(snapshot))
      .mockResolvedValueOnce(Response.json({ locked: true })).mockRejectedValue(new Error());
    vi.stubGlobal('fetch', fetch);
    render(<WatercoolerPage/>);
    fireEvent.click(await screen.findByText('Try again'));
    expect(await screen.findByText('Verify the update')).toBeVisible();
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(screen.getByText('Try again')).toBeVisible());
    expect(screen.queryByText('Verify the update')).toBeNull();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App, routeFromHash } from '../App';
import WatercoolerPage from './WatercoolerPage';

const snapshot = {
  log: [{ kind: 'goal', detail: 'Verify the update', at: new Date().toISOString() }], liveWindowMs: 600000,
  clients: [
    { seat: 'winmuse', label: 'Muse for Windows', recent: true, lastSeenAt: new Date().toISOString() },
    { seat: 'muse', label: 'Muse CLI', recent: false, lastSeenAt: null },
    { seat: 'webmuse', label: 'Muse.ai web', recent: false, lastSeenAt: null },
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
    expect(screen.getAllByText('No recent activity')).toHaveLength(2);
    for (const client of snapshot.clients) expect(screen.getByText('@' + client.seat)).toBeVisible();
    expect(screen.queryByText('My history')).toBeNull();
    expect(screen.getByRole('link', { name: 'Messages' })).toHaveAttribute('href', '#messages');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/stayple/watercooler', '/api/stayple/muse/board']);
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

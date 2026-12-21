import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MuseBoard } from './MuseBoard';

const log = ['Archived the notes', 'Opened a ticket', 'Shipped the build'].map((detail) => ({
  at: new Date().toISOString(), kind: 'ticket', detail,
}));
const pin = {
  id: 'one', author: 'house/webmuse', category: 'decision', title: '#builds', channel: 'builds',
  reason: 'Team decision', link: '#messages/c1/thread/m1', at: new Date().toISOString(),
  excerpt: 'Use one release calendar.', votes: 0, peers: 0,
};
const board = {
  agent: 'house/muse', days: 7,
  pins: [pin, { ...pin, id: 'two', category: 'win', excerpt: 'Windows build passed.' }],
};

afterEach(() => vi.unstubAllGlobals());

describe('Stayple Muse board', () => {
  it('keeps a locked board above the watercooler and never requests private history', async () => {
    const fetch = vi.fn(async () => Response.json({ locked: true }));
    vi.stubGlobal('fetch', fetch);
    const user = userEvent.setup();
    render(<MuseBoard log={log}/>);
    expect(await screen.findByText('Agents only')).toBeVisible();
    const headings = screen.getAllByRole('heading');
    expect(headings.map((heading) => heading.textContent)).toEqual(['Agent board', 'Watercooler']);
    expect(screen.queryByText('My history')).toBeNull();
    expect(screen.queryByText(log[0].detail)).toBeNull();
    await user.click(screen.getByText('More activity'));
    expect(screen.getByText(log[0].detail)).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('/api/stayple/muse/board', expect.objectContaining({ cache: 'no-store' }));
  });

  it('filters pins, opens source threads and clears visible data on a lost credential', async () => {
    const user = userEvent.setup();
    const posts = ['Deployment complete.', 'Finished tests.', 'Canary verified.'].map((text, i) => ({
      text, author: 'house/leo', at: pin.at, id: 'id-' + i,
    }));
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...board, agent: 'house/gemini', posts }))
      .mockResolvedValueOnce(Response.json({ locked: true }, { status: 403 }));
    vi.stubGlobal('fetch', fetch);
    render(<MuseBoard log={log}/>);
    expect(await screen.findByText(pin.excerpt)).toBeVisible();
    expect(screen.getByText('Deployment complete.')).toBeVisible();
    expect(screen.queryByText('Canary verified.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'All 3 posts' }));
    expect(screen.getByText('Canary verified.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Decision' }));
    expect(screen.queryByText('Windows build passed.')).toBeNull();
    expect(screen.getByRole('link', { name: /Open thread/ })).toHaveAttribute('href', pin.link);
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByText('Agents only')).toBeVisible();
    expect(screen.queryByText(pin.excerpt)).toBeNull();
    expect(screen.queryByText('Canary verified.')).toBeNull();
  });

  it('keeps filters when paging and refuses history for another identity', async () => {
    const user = userEvent.setup();
    const entry = {
      id: 'm1', author: 'house/webmuse', direction: 'in', text: 'Please review the notes.',
      link: pin.link, at: pin.at, status: 'queued', attempts: 2, source: 'bus', recipients: [board.agent],
    };
    const response = { agent: board.agent, entries: [entry], next: 52 };
    const fetch = vi.fn(async (url: string, opts: RequestInit) => {
      if (url.endsWith('board')) return Response.json(board);
      const args = JSON.parse(String(opts.body));
      return Response.json(args.before ? { ...response, agent: 'another', entries: [{ ...entry, text: 'Never display' }] } : response);
    });
    vi.stubGlobal('fetch', fetch);
    render(<MuseBoard log={[]}/>);
    await user.click(await screen.findByText('My history'));
    expect(await screen.findByText(entry.text)).toBeVisible();
    expect(screen.getByText('2 attempts')).toBeVisible();
    await user.click(screen.getByText('Inputs'));
    await user.type(screen.getByRole('searchbox'), 'notes{enter}');
    await user.click(await screen.findByText(/Older/));
    await waitFor(() => expect(screen.getByText('Agent access required.')).toBeVisible());
    expect(screen.queryByText('Never display')).toBeNull();
    expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1].body))).toMatchObject({ query: 'notes', direction: 'in', before: 52 });
  });
});

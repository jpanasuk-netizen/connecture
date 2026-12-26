import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DirectChat, recent } from './DirectChat';
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});
const props = { view: { local: ['test'], oracle: true }, held: '', refresh: vi.fn(async () => {}) };
it('starts with Go, keeps replies on refresh, and sends conversation context on Enter', async () => {
  const fetch = vi.fn(
    async () =>
      new Response(
        '{"status":"Working"}\n{"result":{"answer":"Hello Jeremy","model":"test","contributors":[]}}\n',
      ),
  );
  vi.stubGlobal('fetch', fetch);
  const ui = render(<DirectChat {...props} />);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hello' } });
  fireEvent.click(screen.getByRole('button', { name: 'Go' }));
  expect(await screen.findByText('Hello Jeremy')).toBeVisible();
  ui.unmount();
  render(<DirectChat {...props} />);
  expect(screen.getByText('Hello Jeremy')).toBeVisible();
  const box = screen.getByLabelText('Message');
  fireEvent.change(box, { target: { value: 'and then?' } });
  fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(fetch).toHaveBeenLastCalledWith(
    '/api/missions',
    expect.objectContaining({ body: expect.stringContaining('"role":"assistant","content":"Hello Jeremy"') }),
  );
  await screen.findAllByText('and then?');
});
it('restores a failed prompt for retry and respects the local switch', async () => {
  const fetch = vi.fn(async () => new Response('{"error":"Please restart Loyal."}\n'));
  vi.stubGlobal('fetch', fetch);
  render(<DirectChat {...props} />);
  fireEvent.change(screen.getByLabelText('Chat model'), { target: { value: 'local' } });
  const box = screen.getByLabelText('Message');
  fireEvent.change(box, { target: { value: 'Check this' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(await screen.findByRole('alert')).toHaveTextContent('restart Loyal');
  expect(box).toHaveValue('Check this');
  expect(fetch).toHaveBeenCalledWith(
    '/api/missions',
    expect.objectContaining({ body: expect.stringContaining('"mode":"local"') }),
  );
});

it('retains the time window for re-asking after a large team report', () => {
  const question = 'Ask the bots what they did in the last 10 days';
  const history = recent([
    { question, answer: 'x'.repeat(15000), model: 'Leo + Connecture · bot reports', sources: [] },
  ]);
  expect(history[0]).toEqual({ role: 'user', content: question });
  expect(history[1].content.length).toBeLessThan(12000);
});

it('offers a team report and an addressed discussion without sending until Go', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  render(<DirectChat {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Team work report' }));
  expect(screen.getByLabelText('Message')).toHaveValue(
    'Ask the connected bots what they did over the last 10 days',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Start a discussion' }));
  expect(screen.getByLabelText('Message')).toHaveValue(
    'Ask the team: Ask the connected bots what they did over the last 10 days',
  );
  expect(fetch).not.toHaveBeenCalled();
});

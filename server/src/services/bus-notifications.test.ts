import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BusMessage } from './aibus.js';
import { busRead, busReadSince } from './aibus.js';
import { busNotifications, type BusNotice } from './bus-notifications.js';
import { delivery } from './delivery.js';

vi.mock('./aibus.js', () => ({ busRead: vi.fn(), busReadSince: vi.fn() }));
const stop: Array<() => void> = [];
const watch = (name: string) => {
  const notices: BusNotice[] = [];
  stop.push(busNotifications.watch(name, (n) => notices.push(n)));
  return notices;
};

afterEach(() => {
  for (const close of stop.splice(0)) close();
  for (const sub of delivery.list()) delivery.unsubscribe(sub.agent);
  vi.resetAllMocks();
});

function page(messages: BusMessage[]) {
  return { messages, lastId: messages.at(-1)?.id ?? null, cursorSupported: true };
}

describe('live bus notifications', () => {
  it('shares one reader, skips history, and alerts the addressed seat once without leaking content', async () => {
    delivery.subscribe({ agent: 'Muse', aliases: ['Muse CLI'] });
    vi.mocked(busRead).mockResolvedValue([{ id: 10, to: 'Muse', ts: 1 }]);
    vi.mocked(busReadSince)
      .mockResolvedValueOnce(page([
        { id: 11, from: 'leo', to: '*' },
        { id: 12, from: 'leo', to: 'BROADCAST' },
        { id: 13, from: 'leo', to: 'muse', type: 'register' },
        { id: 14, from: 'Muse CLI', to: 'Muse' },
        { id: 15, from: 'leo', to: 'Muse', queued: true, mid: 'abc' },
        { id: 16, from: 'leo', to: ' MUSE cli ', mid: 'abc', topic: 'work', text: 'private', payload: { secret: true } },
        { id: 17, from: 'leo', to: 'Muse', mid: 'abc' },
        { id: 18, from: 'leo', to: 'other' },
      ]))
      .mockResolvedValueOnce(page([{ id: 18, to: 'muse' }, { id: 19, from: 'Muse', to: 'Leo' }]))
      .mockResolvedValue(page([]));
    const muse = watch('muse');
    const leo = watch('Leo');
    await vi.waitFor(() => expect(leo).toHaveLength(1));
    expect(muse).toEqual([{ busId: 16, from: 'leo', to: 'MUSE cli', topic: 'work' }]);
    expect(leo).toEqual([{ busId: 19, from: 'Muse', to: 'Leo', topic: null }]);
    expect(busRead).toHaveBeenCalledTimes(1);
    expect(vi.mocked(busReadSince).mock.calls.map(([since]) => since)).toEqual([10, 18, 19]);
    expect(delivery.inbox('Muse')).toEqual([]);
    expect(delivery.get('leo')).toBeNull();
    const signal = vi.mocked(busReadSince).mock.calls[0][3];
    stop[0]();
    expect(signal?.aborted).toBe(false);
    stop[1]();
    expect(signal?.aborted).toBe(true);
  });

  it('resumes at the same id after an outage and respects an exact name over an alias', async () => {
    delivery.subscribe({ agent: 'Buffy', aliases: ['freebuff'] });
    delivery.subscribe({ agent: 'Freebuff' });
    vi.mocked(busRead).mockResolvedValue([]);
    vi.mocked(busReadSince)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(page([{ id: 1, to: 'FREEBUFF', from: 'desk' }]))
      .mockResolvedValue(page([]));
    const alias = watch('Buffy');
    const primary = watch('Freebuff');
    await vi.waitFor(() => expect(primary).toHaveLength(1), { timeout: 3_000 });
    expect(alias).toEqual([]);
    expect(primary.map((n) => n.busId)).toEqual([1]);
    expect(vi.mocked(busReadSince).mock.calls.map(([since]) => since)).toEqual([0, 0, 1]);
  });

  it('alerts the right Muse across all three clients even when the bus clock runs behind', async () => {
    vi.mocked(busRead).mockResolvedValue([{ id: 10, to: 'webmuse', ts: 1 }]);
    vi.mocked(busReadSince).mockResolvedValueOnce(page([
      { id: 11, from: 'Muse.ai', to: 'Muse', ts: 2 },
      { id: 12, from: 'Muse CLI', to: 'Muse for Windows', ts: 3 },
      { id: 13, from: 'winmuse', to: 'Muse.ai web', ts: 4 },
      { id: 14, from: 'Muse Windows app', to: 'WinMuse', ts: 5 },
    ])).mockResolvedValue(page([]));
    const cli = watch('muse');
    const windows = watch('winmuse');
    const web = watch('webmuse');
    await vi.waitFor(() => expect(web).toHaveLength(1));
    expect(cli.map((n) => n.busId)).toEqual([11]);
    expect(windows.map((n) => n.busId)).toEqual([12]);
    expect(web.map((n) => n.busId)).toEqual([13]);
  });
});

import { describe, expect, it } from 'vitest';
import type { BusMessage } from './aibus.js';
import { classifySeats } from './stayple-wire.js';

/**
 * Liveness is the wire, not a timer and not "we subscribed them".
 * A listening inbox with no recent frame stays silent.
 */

const NOW = 1_700_000_000_000;

function frame(from: string, ageMs: number): BusMessage {
  return { from, text: 'on the wire', ts: (NOW - ageMs) / 1000, id: 1 };
}

describe('classifySeats', () => {
  const employees = [
    { id: 'e-leo', busName: 'leo' },
    { id: 'e-muse', busName: 'muse' },
    { id: 'e-desk', busName: null },
  ];

  it('marks a seat live only when a recent frame names them', () => {
    const seats = classifySeats(employees, [frame('leo', 20_000)], {
      now: NOW,
      listening: () => true,
    });
    expect(seats.find((s) => s.employeeId === 'e-leo')).toMatchObject({
      pulse: 'live',
      listening: true,
    });
    expect(seats.find((s) => s.employeeId === 'e-leo')?.lastSeenAt).toBe(new Date(NOW - 20_000).toISOString());
  });

  it('keeps the three Muse clients separate and recognizes non-Grok aliases', () => {
    const crew = ['commandcode', 'freebuff', 'muse', 'winmuse', 'webmuse'].map(id => ({ id, busName: id }));
    const seen = classifySeats(crew, ['Command Code', 'Free Buff', 'Muse Windows app', 'Muse.ai'].map(name => frame(name, 1000)), { now: NOW });
    expect(seen.map(s => [s.employeeId, s.pulse])).toEqual([
      ['commandcode', 'live'], ['freebuff', 'live'], ['muse', 'silent'], ['winmuse', 'live'], ['webmuse', 'live'],
    ]);
  });

  it('labels a subscribed seat silent when the wire has not seen them', () => {
    const seats = classifySeats(employees, [frame('leo', 20_000)], {
      now: NOW,
      listening: () => true,
    });
    const muse = seats.find((s) => s.employeeId === 'e-muse');
    expect(muse?.listening).toBe(true);
    expect(muse?.pulse).toBe('silent');
    expect(muse?.lastSeenAt).toBeNull();
  });

  it('labels an old frame silent, including a seat with no bus name', () => {
    const seats = classifySeats(employees, [frame('Muse', 30 * 60_000)], { now: NOW });
    expect(seats.find((s) => s.employeeId === 'e-muse')?.pulse).toBe('silent');
    expect(seats.find((s) => s.employeeId === 'e-leo')?.pulse).toBe('silent');
    expect(seats.find((s) => s.employeeId === 'e-desk')).toMatchObject({
      pulse: 'silent',
      busName: null,
      listening: false,
    });
  });
});

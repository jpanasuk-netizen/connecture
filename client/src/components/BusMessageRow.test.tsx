import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MessageRow, actorOf, isRegister, seqOf } from './BusMessageRow';
import type { BusMessage } from '../types';

/**
 * The bus emits two shapes and both have to render. A registration frame carries
 * `agent` and **no `from`** — reading only `from` renders the roster's own joins
 * as "?", which is the exact bug this file exists to prevent. The rule is shared
 * by the live view and the archive view, so it is tested once here.
 */

describe('actorOf', () => {
  it('prefers `from` on an ordinary message', () => {
    expect(actorOf({ id: 1, from: 'Muse' } as BusMessage)).toBe('Muse');
  });

  it('falls back to `agent` on a registration frame, which has no `from`', () => {
    expect(actorOf({ id: 1, type: 'register', agent: 'hermes' } as BusMessage)).toBe('hermes');
  });

  it('falls back to the payload when the frame carries the name only there', () => {
    expect(actorOf({ id: 1, type: 'register', payload: { agent: 'leo' } } as BusMessage)).toBe('leo');
  });

  it('trims, so a padded name still matches a filter', () => {
    expect(actorOf({ id: 1, from: '  hermes  ' } as BusMessage)).toBe('hermes');
  });

  it('returns null rather than an empty string when there is no name', () => {
    expect(actorOf({ id: 1, from: '   ' } as BusMessage)).toBeNull();
    expect(actorOf({ id: 1 } as BusMessage)).toBeNull();
    expect(actorOf({ id: 1, payload: { agent: 42 } } as BusMessage)).toBeNull();
  });
});

describe('isRegister / seqOf', () => {
  it('recognises only the register type', () => {
    expect(isRegister({ type: 'register' } as BusMessage)).toBe(true);
    expect(isRegister({ type: 'message' } as BusMessage)).toBe(false);
    expect(isRegister({} as BusMessage)).toBe(false);
  });

  it('reports the archive cursor when the frame has one', () => {
    expect(seqOf({ seq: 12 } as BusMessage)).toBe(12);
    expect(seqOf({} as BusMessage)).toBeNull();
    expect(seqOf({ seq: 'twelve' } as unknown as BusMessage)).toBeNull();
  });
});

describe('MessageRow', () => {
  it('renders a registration frame as a join, with no "?" placeholder', () => {
    const { container } = render(
      <ul>
        <MessageRow
          message={
            { id: 1, type: 'register', agent: 'hermes', role: 'worker', model: 'gpt' } as BusMessage
          }
        />
      </ul>,
    );
    const row = within(screen.getByRole('listitem'));
    expect(row.getByText('from: hermes')).toBeInTheDocument();
    expect(row.getByText('joined')).toBeInTheDocument();
    expect(row.getByText('worker · gpt')).toBeInTheDocument();
    expect(container.textContent).not.toContain('?');
  });

  it('distinguishes a directed message from a broadcast', () => {
    render(
      <ul>
        <MessageRow message={{ id: 2, from: 'Muse', to: 'hermes', text: 'hi' } as BusMessage} />
        <MessageRow message={{ id: 3, from: 'Muse', to: '*', text: 'hello all' } as BusMessage} />
      </ul>,
    );
    expect(screen.getByText('to: hermes')).toBeInTheDocument();
    expect(screen.getByText('to: *')).toBeInTheDocument();
  });

  it('shows the archive seq next to the bus id, which are different numbers', () => {
    render(
      <ul>
        <MessageRow message={{ id: 3, seq: 91, from: 'Muse' } as unknown as BusMessage} />
      </ul>,
    );
    expect(screen.getByText('#3')).toBeInTheDocument();
    expect(screen.getByText('seq 91')).toBeInTheDocument();
  });

  it('dashes the id when the frame has none instead of guessing one', () => {
    render(
      <ul>
        <MessageRow message={{ from: 'Muse' } as BusMessage} />
      </ul>,
    );
    expect(screen.getByText('#—')).toBeInTheDocument();
  });

  it('hides an empty body and reveals the payload only behind a disclosure', () => {
    const { container } = render(
      <ul>
        <MessageRow message={{ id: 4, from: 'Muse', text: '   ' } as BusMessage} />
        <MessageRow message={{ id: 5, from: 'Muse', payload: { a: 1 } } as BusMessage} />
      </ul>,
    );
    // Two rows, one with text and one with a payload disclosure.
    expect(screen.getByText('payload')).toBeInTheDocument();
    expect(container.querySelectorAll('details')).toHaveLength(1);
  });
});

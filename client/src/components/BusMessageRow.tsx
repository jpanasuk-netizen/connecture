import { clock } from '../format';
import type { BusMessage } from '../types';

/**
 * One bus frame, rendered the same way wherever it appears.
 *
 * Shared by the live view and the archive view on purpose: the two show the same
 * bus, and a frame that renders one way in one place and another way in the
 * other is a bug waiting to be reported as "the history looks different".
 */

/**
 * The actor of a frame.
 *
 * A registration frame has no `from` — the bus records it under `agent`, and
 * sometimes inside the payload — so reading only `from` renders the roster's own
 * joins as "?". This is the same rule as `actorOf` in the server's bus-summary;
 * that one is authoritative, and this mirrors it for the raw frames JSON gives
 * the browser.
 */
export function actorOf(message: BusMessage): string | null {
  const candidates: unknown[] = [message.from, message.agent];
  const payload = message.payload;
  if (payload && typeof payload === 'object') {
    candidates.push((payload as Record<string, unknown>).agent);
  }
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim();
  }
  return null;
}

export function isRegister(message: BusMessage): boolean {
  return message.type === 'register';
}

function RegistrationBits({ message }: { message: BusMessage }) {
  const payload =
    message.payload && typeof message.payload === 'object'
      ? (message.payload as Record<string, unknown>)
      : {};
  const bits = [message.role, message.model, payload.role, payload.model].filter(
    (v): v is string => typeof v === 'string' && v !== '',
  );
  if (bits.length === 0) return null;
  return <span className="text-[11px] text-violet-300/80">{[...new Set(bits)].join(' · ')}</span>;
}

/** The archive's cursor, when the frame has one. */
export function seqOf(message: BusMessage): number | null {
  const value = (message as { seq?: unknown }).seq;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function MessageRow({ message }: { message: BusMessage }) {
  const actor = actorOf(message) ?? '?';
  const register = isRegister(message);
  const directed = typeof message.to === 'string' && message.to !== '' && message.to !== '*';
  const text = typeof message.text === 'string' ? message.text : '';
  const hasPayload = message.payload !== undefined && message.payload !== null;
  const seq = seqOf(message);

  return (
    <li className="px-3 py-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-mono text-[11px] text-zinc-600">#{message.id ?? '—'}</span>
        {seq !== null && (
          // The archive's own counter, which is what its `since`/`until` use —
          // worth showing next to the bus id, since the bus re-issues those.
          <span className="font-mono text-[10px] text-zinc-700">seq {seq}</span>
        )}
        <span className="font-mono text-xs text-zinc-200">{actor}</span>
        {register ? (
          <span className="text-[11px] text-violet-300">joined</span>
        ) : (
          <span className="text-[11px] text-zinc-500">
            {directed ? `→ ${String(message.to)}` : 'broadcast'}
          </span>
        )}
        {register && <RegistrationBits message={message} />}
        {message.topic && (
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
            {String(message.topic)}
          </span>
        )}
        <span className="ml-auto text-[11px] text-zinc-600">{clock(message.ts)}</span>
      </div>

      {text.trim() !== '' && (
        <p className="mt-1 whitespace-pre-wrap break-words text-xs text-zinc-300">{text}</p>
      )}

      {hasPayload && (
        <details className="mt-1">
          <summary className="cursor-pointer text-[11px] text-zinc-500 hover:text-zinc-300">
            payload
          </summary>
          <pre className="mt-1 overflow-x-auto rounded bg-zinc-950 p-2 text-[11px] leading-relaxed text-zinc-400">
            {JSON.stringify(message.payload, null, 2)}
          </pre>
        </details>
      )}
    </li>
  );
}

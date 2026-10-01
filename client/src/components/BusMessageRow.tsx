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

  const queued = message.queued === true;

  return (
    <li className="px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="tag id mono">#{message.id ?? (queued ? 'local' : '—')}</span>
        {seq !== null && <span className="tag mono">seq {seq}</span>}
        <span className="tag from mono">from: {actor}</span>
        {register ? (
          <span className="tag mono" style={{ color: '#c4b5fd', borderColor: '#4c1d95' }}>
            joined
          </span>
        ) : (
          <span className="tag to mono">{directed ? `to: ${String(message.to)}` : 'to: *'}</span>
        )}
        {register && <RegistrationBits message={message} />}
        {message.topic && <span className="tag topic mono">{String(message.topic)}</span>}
        {queued && <span className="tag queued mono">queued</span>}
        <span className="ml-auto mono text-[11px] text-zinc-500">{clock(message.ts)}</span>
      </div>

      {text.trim() !== '' && (
        <p className="mt-2 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-zinc-200">
          {text}
        </p>
      )}

      {hasPayload && (
        <details className="mt-1">
          <summary className="cursor-pointer text-[11px] text-zinc-500 hover:text-zinc-300">
            payload
          </summary>
          <pre className="mt-1 overflow-x-auto rounded bg-black/40 p-2 text-[11px] leading-relaxed text-zinc-400">
            {JSON.stringify(message.payload, null, 2)}
          </pre>
        </details>
      )}
    </li>
  );
}

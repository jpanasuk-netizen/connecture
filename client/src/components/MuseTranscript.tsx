import { useState } from 'react';
import type { MuseItem } from '../types';

/**
 * Chat presentation of one MSP item.
 *
 * The transcript is a conversation, so the default view shows a message bubble
 * or a one-line chip — never a frame, a status code or a revision number. The
 * raw shape is still reachable one click down, because when something goes
 * wrong that is exactly what you want, but it is never the first thing you see.
 *
 * `kind` is an OPEN enum, so the default arm is required behaviour rather than
 * a fallback: an unknown kind becomes a quiet system line.
 */

/** `mcp__connecture__list_connectors` -> "list connectors (connecture)". */
function toolLabel(item: MuseItem): { name: string; server: string | null } {
  const raw = typeof item.tool === 'string' && item.tool ? item.tool : 'tool';
  const scoped = /^mcp__([a-z0-9_]+)__(.+)$/.exec(raw);
  if (scoped) return { name: scoped[2].replace(/_/g, ' '), server: scoped[1] };
  return { name: raw.replace(/_/g, ' '), server: null };
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="text-[10px] text-zinc-500 hover:text-zinc-300"
      >
        {open ? '▾' : '▸'} {label}
      </button>
      {open && (
        <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded bg-black/40 p-2 font-mono text-[10px] text-zinc-400">
          {children}
        </pre>
      )}
    </div>
  );
}

/** A one-line chip for anything that is an action rather than a message. */
function Chip({
  icon,
  children,
  tone = 'text-zinc-400',
  detail,
  detailLabel,
}: {
  icon: string;
  children: React.ReactNode;
  tone?: string;
  detail?: string;
  detailLabel?: string;
}) {
  return (
    <div className="flex flex-col items-start">
      <div className="inline-flex max-w-full items-center gap-2 rounded-full bg-zinc-800/60 px-3 py-1 text-[11px]">
        <span aria-hidden>{icon}</span>
        <span className={`truncate ${tone}`}>{children}</span>
      </div>
      {detail ? <Detail label={detailLabel ?? 'details'}>{detail}</Detail> : null}
    </div>
  );
}

function SystemLine({ children }: { children: React.ReactNode }) {
  return <p className="px-1 text-[11px] italic text-zinc-500">{children}</p>;
}

export function MuseItemRow({ item }: { item: MuseItem }) {
  const running = item.status === 'inProgress';
  const failed = item.status === 'failed' || item.status === 'rejected';

  switch (item.kind) {
    case 'userMessage': {
      const text = item.displayText ?? item.text ?? '';
      if (!text) return null;
      return (
        <div className="flex justify-end">
          <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-violet-600 px-3.5 py-2 text-xs leading-relaxed text-white">
            {text}
          </div>
        </div>
      );
    }

    case 'agentMessage': {
      const text = item.text ?? item.fallbackText ?? '';
      if (!text) {
        return running ? <SystemLine>Muse is thinking…</SystemLine> : null;
      }
      return (
        <div className="flex justify-start">
          <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-bl-sm bg-zinc-800 px-3.5 py-2 text-xs leading-relaxed text-zinc-100">
            {text}
          </div>
        </div>
      );
    }

    case 'reasoning': {
      const summary = (item.summary ?? []).filter(Boolean).join('\n\n');
      // `Detail` renders its own toggle, so it must not be wrapped in another.
      return summary ? (
        <div className="px-1">
          <Detail label="Thinking">{summary}</Detail>
        </div>
      ) : (
        <SystemLine>Thinking…</SystemLine>
      );
    }

    case 'toolCall': {
      const { name, server } = toolLabel(item);
      const bits: string[] = [];
      if (item.patchSummary?.files?.length) {
        const added = item.patchSummary.files.reduce((n, f) => n + (f.added ?? 0), 0);
        const removed = item.patchSummary.files.reduce((n, f) => n + (f.removed ?? 0), 0);
        bits.push(`${item.patchSummary.files.length} file(s) +${added} −${removed}`);
      }
      if (item.background) bits.push('in background');
      return (
        <Chip
          icon={failed ? '⚠️' : running ? '⏳' : '🔧'}
          tone={failed ? 'text-red-300' : running ? 'text-violet-300' : 'text-zinc-300'}
          detail={
            [item.args ? `arguments:\n${item.args}` : '', item.visibleOutput ?? '', item.failureReason ?? '']
              .filter(Boolean)
              .join('\n\n') || undefined
          }
          detailLabel="what it did"
        >
          {running ? 'Running' : failed ? 'Failed' : 'Used'} {name}
          {server && <span className="text-zinc-500"> · {server}</span>}
          {bits.length > 0 && <span className="text-zinc-500"> · {bits.join(' · ')}</span>}
        </Chip>
      );
    }

    case 'userShell':
      return (
        <Chip
          icon="⌘"
          detail={item.visibleOutput || undefined}
          detailLabel="output"
          tone={typeof item.exitCode === 'number' && item.exitCode !== 0 ? 'text-red-300' : 'text-zinc-300'}
        >
          Ran <code className="font-mono">{item.commandText ?? ''}</code>
          {typeof item.exitCode === 'number' && item.exitCode !== 0 && (
            <span className="text-red-400"> · exit {item.exitCode}</span>
          )}
        </Chip>
      );

    case 'subagent':
      return (
        <Chip icon="🧩" detail={item.objective ?? undefined} detailLabel="its task">
          {item.role ? `Handed off to ${item.role}` : 'Handed off to a helper agent'}
          {running && <span className="text-violet-300"> · working</span>}
        </Chip>
      );

    case 'workflow':
      return (
        <Chip icon="🧩">
          Ran a workflow
          {Array.isArray(item.children) ? ` · ${item.children.length} steps` : ''}
        </Chip>
      );

    case 'compaction':
      return (
        <SystemLine>
          Tidied up the conversation
          {item.reason ? ` (${item.reason})` : ''}
        </SystemLine>
      );

    case 'reminderChild':
      return <SystemLine>Checked in on a side task</SystemLine>;

    default:
      return (
        <SystemLine>
          {item.fallbackText ?? `${item.kind || 'Something'} happened`}
          {item.status && item.status !== 'inProgress' ? ` · ${item.status}` : ''}
        </SystemLine>
      );
  }
}

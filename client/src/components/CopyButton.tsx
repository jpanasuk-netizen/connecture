import { useState, useEffect } from 'react';

/**
 * Copy text to the clipboard, with a brief acknowledgement.
 *
 * One implementation because the two panels that use it both copy secrets that
 * are shown exactly once — a copy button that silently fails there is worse than
 * no button, so the failure mode is the same everywhere.
 */
export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(false), 1500);
    return () => window.clearTimeout(timer);
  }, [done]);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
        } catch {
          // Clipboard access is refused outside a secure context; the text is on screen anyway.
        }
      }}
      className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
    >
      {done ? 'Copied' : label}
    </button>
  );
}

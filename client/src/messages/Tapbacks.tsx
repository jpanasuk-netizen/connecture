import { TAPBACKS, type Reaction, type Tapback } from './types';

/**
 * One reaction per person per line, including work acknowledgements.
 *
 * The picker is a row above the bubble; the badge sits on the bubble's corner
 * and shows each kind once with a count. Picking the one you already gave
 * takes it back — the server toggles, so the picker only has to say which is
 * yours.
 */

export const TAPBACK_GLYPH: Record<Tapback, string> = {
  love: '❤️',
  like: '👍',
  dislike: '👎',
  laugh: '😂',
  emphasize: '‼️',
  question: '❓',
  eyes: '👀',
  done: '✅',
};

const TAPBACK_LABEL: Record<Tapback, string> = {
  love: 'Love',
  like: 'Like',
  dislike: 'Dislike',
  laugh: 'Laugh',
  emphasize: 'Emphasize',
  question: 'Question',
  eyes: 'Looking into it',
  done: 'Done',
};

export function TapbackPicker({
  mine,
  onPick,
}: {
  /** The tapback the viewer has on this line, if any. */
  mine: Tapback | null;
  onPick: (kind: Tapback) => void;
}) {
  return (
    <div className="im-tapback-picker" role="group" aria-label="Tapback">
      {TAPBACKS.map((kind) => (
        <button
          key={kind}
          type="button"
          className={mine === kind ? 'is-mine' : ''}
          aria-label={TAPBACK_LABEL[kind]}
          aria-pressed={mine === kind}
          onClick={() => onPick(kind)}
        >
          {TAPBACK_GLYPH[kind]}
        </button>
      ))}
    </div>
  );
}

export function TapbackBadge({ reactions, viewer }: { reactions: readonly Reaction[]; viewer: string }) {
  const shown = reactions.filter((reaction) => reaction.by.length > 0);
  if (shown.length === 0) return null;
  const mine = shown.some((reaction) => reaction.by.includes(viewer));
  const label = shown.map((reaction) => `${TAPBACK_LABEL[reaction.kind]} ${reaction.by.length}`).join(', ');
  return (
    <span className={`im-tapback-badge ${mine ? 'is-mine' : ''}`} aria-label={label}>
      {shown.map((reaction) => (
        <span key={reaction.kind}>
          {TAPBACK_GLYPH[reaction.kind]}
          {reaction.by.length > 1 ? <small>{reaction.by.length}</small> : null}
        </span>
      ))}
    </span>
  );
}

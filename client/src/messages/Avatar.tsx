import type { CSSProperties, ReactNode } from 'react';
import { handleOf } from './model';
import type { Member, Presence } from './types';

/**
 * A face for a member.
 *
 * People and bots are circles with their initials, in the colour the server
 * gave them. The parts of connecture itself are rounded squares with a glyph —
 * the same split a phone makes between a contact and an app — so a card from
 * the Vault never reads as something a person typed.
 */

/** Two letters: "Grok Build" → GB, "Leo-Bot" → LB, "gemini" → GE. */
export function initials(name: string): string {
  const parts = name
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter((part) => part !== '');
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

/** One glyph per service, keyed by handle. Drawn on a 24-unit grid. */
const GLYPHS: Record<string, ReactNode> = {
  wire: <path {...stroke} d="M13 3 5.5 13.2H11L10 21l8.5-11H13z" />,
  vault: (
    <>
      <path {...stroke} d="M5 5.5A1.5 1.5 0 0 1 6.5 4H18v14H6.5A1.5 1.5 0 0 0 5 19.5z" />
      <path {...stroke} d="M5 19.5A1.5 1.5 0 0 0 6.5 21H18M9 8h5.5" />
    </>
  ),
  mailroom: (
    <>
      <path {...stroke} d="M4 13.5 6.6 6h10.8L20 13.5V18a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" />
      <path {...stroke} d="M4 13.5h4.4l1 2h5.2l1-2H20" />
    </>
  ),
  gate: (
    <>
      <path {...stroke} d="M12 3.5 5 6.3v5.3c0 4.1 2.8 7.3 7 8.9 4.2-1.6 7-4.8 7-8.9V6.3z" />
      <path {...stroke} d="m9.2 12 2 2 3.6-3.8" />
    </>
  ),
  connectors: (
    <>
      <path {...stroke} d="M9 3.5v4M15 3.5v4M6.5 7.5h11v3.2a5.5 5.5 0 0 1-11 0z" />
      <path {...stroke} d="M12 16.2v4.3" />
    </>
  ),
  company: (
    <>
      <path {...stroke} d="M4.5 8.5h15V19a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z" />
      <path {...stroke} d="M9 8.5V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v2.5M4.5 13h15" />
    </>
  ),
  concierge: (
    <>
      <path {...stroke} d="M5 17a7 7 0 0 1 14 0zM3.5 17h17M12 10V7.5M10 7.5h4" />
    </>
  ),
  ledger: (
    <>
      <path {...stroke} d="M12 4v16M7.5 20h9M5 7.5h14" />
      <path {...stroke} d="m5 7.5-2.5 6a2.7 2.7 0 0 0 5 0zM19 7.5l-2.5 6a2.7 2.7 0 0 0 5 0z" />
    </>
  ),
};

const PRESENCE_LABEL: Record<Presence, string> = { live: 'active', idle: 'idle', away: 'away', down: 'down' };

export function Avatar({
  member,
  id,
  size = 40,
  presence = false,
}: {
  /** The member, when the map has them. */
  member: Member | undefined;
  /** Their id, for a face even when the map has not heard of them. */
  id: string;
  size?: number;
  /** Show the presence dot. Off in dense places where it would be noise. */
  presence?: boolean;
}) {
  const name = member?.name ?? handleOf(id);
  const service = member?.kind === 'service';
  const glyph = service ? GLYPHS[member.handle] : undefined;
  const style = {
    '--im-face': member?.color ?? '#8e8e93',
    width: size,
    height: size,
    fontSize: Math.max(10, Math.round(size * 0.38)),
  } as CSSProperties;
  return (
    <span className={`im-avatar ${service ? 'im-avatar-service' : ''}`} style={style} aria-hidden="true">
      {glyph ? (
        <svg viewBox="0 0 24 24" width={Math.round(size * 0.58)} height={Math.round(size * 0.58)}>
          {glyph}
        </svg>
      ) : (
        initials(name)
      )}
      {presence && member ? (
        <span className={`im-presence im-presence-${member.presence}`} title={PRESENCE_LABEL[member.presence]} />
      ) : null}
    </span>
  );
}

/** A chat's face: the one other person, or up to three of the people in it. */
export function ChatAvatar({
  ids,
  members,
  size = 44,
  presence = false,
  broadcast = false,
  channel,
}: {
  ids: readonly string[];
  members: Record<string, Member>;
  size?: number;
  presence?: boolean;
  broadcast?: boolean;
  channel?: string;
}) {
  if (channel) {
    return (
      <span className="im-avatar im-channel-icon" style={{ width: size, height: size }} aria-hidden="true">
        <svg viewBox="0 0 24 24" width={size * 0.57} height={size * 0.57}>
          <path {...stroke} d="M10 4 7 20M17 4l-3 16M5 9h15M4 15h15" />
        </svg>
      </span>
    );
  }
  if (broadcast) {
    return (
      <span className="im-avatar im-avatar-all" style={{ width: size, height: size }} aria-hidden="true">
        <svg viewBox="0 0 24 24" width={Math.round(size * 0.6)} height={Math.round(size * 0.6)}>
          <path {...stroke} d="M4 10v4a1 1 0 0 0 1 1h2.5l5.5 4V5L7.5 9H5a1 1 0 0 0-1 1zM16.5 9a4 4 0 0 1 0 6M18.8 6.5a7.5 7.5 0 0 1 0 11" />
        </svg>
      </span>
    );
  }
  if (ids.length <= 1) {
    const id = ids[0] ?? '';
    return <Avatar member={members[id]} id={id} size={size} presence={presence} />;
  }
  const shown = ids.slice(0, 3);
  const small = Math.round(size * (shown.length === 2 ? 0.62 : 0.52));
  return (
    <span className={`im-collage im-collage-${shown.length}`} style={{ width: size, height: size }} aria-hidden="true">
      {shown.map((id) => (
        <Avatar key={id} member={members[id]} id={id} size={small} />
      ))}
    </span>
  );
}

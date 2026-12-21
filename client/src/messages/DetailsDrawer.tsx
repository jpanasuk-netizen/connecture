import { useEffect, useState } from 'react';
import { Avatar } from './Avatar';
import { ShareView } from './Bubble';
import { isMine, mentionToken, nameOf, PRESENCE_WORD } from './model';
import { ago } from './time';
import type { Chat } from './useChat';
import type { ConversationDetail, Member, Tenant } from './types';

/**
 * The "i" pane: who is in the chat and how each of them is really reached,
 * what has been shared, which other chats are on the same subject, and — for a
 * space — which tenants it is open to.
 *
 * Everything that changes access lives here and nowhere else: adding a member,
 * inviting a tenant, ending a tenant's access, withdrawing a share. Each says
 * what it will do before it does it.
 */

function Toggle({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (next: boolean) => void }) {
  return (
    <label className="im-toggle">
      <span>
        {label}
        {hint ? <small>{hint}</small> : null}
      </span>
      <input type="checkbox" role="switch" checked={on} onChange={(event) => onChange(event.target.checked)} />
      <i aria-hidden="true" />
    </label>
  );
}

function MemberRow({
  member,
  tenants,
  viewerTenant,
  now,
  onRemove,
  onEdit,
}: {
  member: Member;
  tenants: Tenant[];
  viewerTenant: string;
  now: number;
  onRemove: (() => void) | null;
  onEdit: ((capabilities: string[]) => void) | null;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(member.capabilities.join(', '));
  const tenant = tenants.find((item) => item.id === member.tenantId);
  const doing = member.activity && member.activity.state !== 'idle' ? member.activity.summary : member.activity ? `${member.activity.summary} · ${ago(member.activity.since, now)}` : null;
  useEffect(() => setDraft(member.capabilities.join(', ')), [member.capabilities]);
  return (
    <li className="im-member">
      <button type="button" className="im-member-head" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <Avatar member={member} id={member.id} size={36} presence />
        <span className="im-member-body">
          <strong>
            {member.name}
            {member.tenantId !== viewerTenant && tenant ? (
              <span className="im-chip" style={{ borderColor: tenant.color, color: tenant.color }}>
                {tenant.name}
              </span>
            ) : null}
          </strong>
          <span>{doing ?? [PRESENCE_WORD[member.presence], member.role].filter((part) => part !== '').join(' · ')}</span>
        </span>
      </button>
      {open ? (
        <div className="im-member-more">
          <p>{member.lane}</p>
          <p className="im-dim">{mentionToken(member, viewerTenant)}</p>
          {onEdit ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                onEdit(
                  draft
                    .split(',')
                    .map((part) => part.trim())
                    .filter((part) => part !== ''),
                );
              }}
            >
              <label>
                Pitches in on
                <input className="im-field" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="pricing, launch, copy" />
              </label>
              <button type="submit" className="im-link">
                Save
              </button>
            </form>
          ) : member.capabilities.length > 0 ? (
            <p className="im-dim">Pitches in on {member.capabilities.join(', ')}</p>
          ) : null}
          {onRemove ? (
            <button type="button" className="im-link im-danger" onClick={onRemove}>
              Remove from this chat
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function DetailsDrawer({
  chat,
  detail,
  tenant,
  onClose,
  onOpen,
}: {
  chat: Chat;
  detail: ConversationDetail | null;
  tenant: Tenant;
  onClose: () => void;
  onOpen: (conversationId: string) => void;
}) {
  const { members, viewer } = chat.state;
  const [title, setTitle] = useState('');
  const [adding, setAdding] = useState('');
  useEffect(() => setTitle(detail?.title ?? ''), [detail?.id, detail?.title]);

  if (!detail) {
    return (
      <aside className="im-drawer" aria-label="Details">
        <div className="im-skeleton im-skeleton-list">
          <span /> <span /> <span />
        </div>
      </aside>
    );
  }

  const host = detail.tenantId === tenant.id;
  const groupLike = detail.kind !== 'direct' && !detail.broadcast;
  const inChat = new Set(detail.participants);
  const addable = Object.values(members)
    .filter((member) => member.tenantId === tenant.id && !inChat.has(member.id) && member.id !== viewer)
    .sort((a, b) => a.name.localeCompare(b.name));
  const guests = chat.tenants.filter((item) => item.id !== detail.tenantId && !detail.grants.some((grant) => grant.tenantId === item.id && grant.revokedAt === null));
  const standing = detail.grants.filter((grant) => grant.revokedAt === null);

  return (
    <aside className="im-drawer" aria-label="Details">
      <div className="im-drawer-head">
        <strong>Details</strong>
        <button type="button" className="im-link" onClick={onClose}>
          Done
        </button>
      </div>

      {groupLike && host && !detail.channel ? (
        <form
          className="im-drawer-section"
          onSubmit={(event) => {
            event.preventDefault();
            if (title.trim() !== detail.title) void chat.patch({ title });
          }}
        >
          <label className="im-label" htmlFor="im-title">
            Name
          </label>
          <input id="im-title" className="im-field" value={title} placeholder="Name this conversation" onChange={(event) => setTitle(event.target.value)} onBlur={() => title.trim() !== detail.title && void chat.patch({ title })} />
        </form>
      ) : null}

      <div className="im-drawer-section">
        <Toggle label="Pin" on={detail.pinned} onChange={(pinned) => void chat.patch({ pinned })} />
        <Toggle label="Hide alerts" on={detail.muted} onChange={(muted) => void chat.patch({ muted })} />
        {host ? (
          <Toggle
            label="Let others pitch in"
            hint="Services and members speak up unasked when a line is plainly their subject."
            on={detail.autopitch}
            onChange={(autopitch) => void chat.patch({ autopitch })}
          />
        ) : null}
      </div>

      <div className="im-drawer-section">
        <div className="im-label">
          {detail.members.length} {detail.members.length === 1 ? 'person' : 'people'}
          {!isMine(detail, viewer) ? ' · you are watching' : ''}
        </div>
        <ul className="im-members">
          {detail.members.map((member) => (
            <MemberRow
              key={member.id}
              member={member}
              tenants={chat.tenants}
              viewerTenant={tenant.id}
              now={chat.now}
              onRemove={groupLike && member.id !== viewer && (member.tenantId === tenant.id || host) ? () => void chat.removeParticipant(member.id) : null}
              onEdit={member.tenantId === tenant.id && member.kind !== 'human' ? (capabilities) => void chat.updateMember(member.id, { capabilities }) : null}
            />
          ))}
        </ul>
        {groupLike && addable.length > 0 ? (
          <form
            className="im-inline"
            onSubmit={(event) => {
              event.preventDefault();
              if (adding !== '') void chat.addParticipant(adding).then(() => setAdding(''));
            }}
          >
            <select className="im-field" aria-label="Add a member" value={adding} onChange={(event) => setAdding(event.target.value)}>
              <option value="">Add a member…</option>
              {addable.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name} — {member.role}
                </option>
              ))}
            </select>
            <button type="submit" className="im-link" disabled={adding === ''}>
              Add
            </button>
          </form>
        ) : null}
      </div>

      {groupLike && !detail.channel ? (
        <div className="im-drawer-section">
          <div className="im-label">Open to</div>
          <ul className="im-grants">
            <li>
              <span>
                <strong>{chat.tenants.find((item) => item.id === detail.tenantId)?.name ?? 'Host'}</strong>
                <small>Host</small>
              </span>
            </li>
            {standing.map((grant) => (
              <li key={grant.tenantId}>
                <span>
                  <strong>{grant.name}</strong>
                  <small>
                    Invited by {nameOf(members, grant.grantedBy)} · {ago(grant.grantedAt, chat.now)}
                  </small>
                </span>
                {host || grant.tenantId === tenant.id ? (
                  <button
                    type="button"
                    className="im-link im-danger"
                    onClick={() => {
                      const leaving = grant.tenantId === tenant.id;
                      const warning = leaving
                        ? `Leave this space? Everything ${grant.name} shared here will be withdrawn.`
                        : `End ${grant.name}'s access? Its members leave and everything it shared here is withdrawn.`;
                      if (window.confirm(warning)) void chat.revoke(grant.tenant);
                    }}
                  >
                    {grant.tenantId === tenant.id ? 'Leave' : 'End access'}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          {host && guests.length > 0 ? (
            <div className="im-invite">
              {guests.map((guest) => (
                <button key={guest.id} type="button" className="im-link" onClick={() => void chat.grant(guest.slug)}>
                  Invite {guest.name}
                </button>
              ))}
            </div>
          ) : null}
          {host && standing.length === 0 ? <p className="im-dim">Inviting another tenant turns this group into a space they can read and write in.</p> : null}
        </div>
      ) : null}

      <div className="im-drawer-section">
        <div className="im-label">Shared data</div>
        {detail.shares.length === 0 ? (
          <p className="im-dim">Nothing shared yet. Use + in the composer to share a note, a link, a snippet or a dataset.</p>
        ) : (
          <ul className="im-shares">
            {detail.shares.map((share) => (
              <li key={share.id}>
                <ShareView share={share} members={members} now={chat.now} />
                {share.state === 'active' && share.ownerTenant === tenant.id ? (
                  <button
                    type="button"
                    className="im-link im-danger"
                    onClick={() => {
                      if (window.confirm(`Withdraw “${share.title}”? Its contents are erased from this chat for everyone.`)) void chat.withdraw(share.id);
                    }}
                  >
                    Withdraw
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="im-drawer-section">
        <div className="im-label">Elsewhere</div>
        {detail.related.length === 0 ? (
          <p className="im-dim">No other chat is on the same subject right now.</p>
        ) : (
          <ul className="im-related">
            {detail.related.map((ref) => (
              <li key={ref.conversationId}>
                <button type="button" onClick={() => onOpen(ref.conversationId)}>
                  <strong>{ref.title}</strong>
                  <span>
                    {ref.topics.join(', ')} · {ago(ref.lastAt, chat.now)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

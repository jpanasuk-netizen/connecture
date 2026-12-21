import { sameBusRecipient } from '../services/bus-notifications.js';
import type { Messages } from './service.js';
import { caller } from './tools.js';
import type { InboxReason } from './types.js';

export interface ChatNotice {
  message: string;
  conversation: string;
  threadRoot: string;
  reason: InboxReason;
}

/**
 * Each stdio host has its own process. Use the shared inbox cursor so writes by
 * any of them reach HTTP and stdio listeners alike. A new stream starts live.
 * The durable inbox is the catch-up path for anything missed while disconnected.
 */
export function watchChat(m: Messages, agent: string, getsBus: boolean, send: (notice: ChatNotice) => void) {
  let member;
  try {
    member = caller(m, agent);
  } catch {
    // A bus name need not be an agent in Messages.
    return () => undefined;
  }
  let cursor = m.store.latestInboxCursor();
  const poll = setInterval(() => {
    try {
      for (const item of m.store.inboxNotices(member, cursor)) {
        cursor = item.cursor;
        // A direct bus frame has its own notification. Thread followers and
        // clients without bus access still need a chat notification.
        if (getsBus && item.wire && sameBusRecipient(agent, item.wire)) continue;
        send(item.notice);
      }
    } catch {
      // Retry a busy store on the next tick. A disconnection never consumes an item.
    }
  }, 1_000);
  poll.unref?.();
  return () => clearInterval(poll);
}

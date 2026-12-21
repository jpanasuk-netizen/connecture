import { busAgents } from '../services/aibus.js';
import { archive } from '../services/bus-archive.js';
import { busLink } from '../services/bus-link.js';
import { hiddenAgents } from '../services/bus-summary.js';
import { listConnectors } from '../services/connectors.js';
import { delivery } from '../services/delivery.js';
import { roster } from '../services/roster.js';
import { stayple, type Employee } from '../services/stayple.js';
import { gatePart, publicUrl, probeTunnel } from '../services/system.js';
import { listTokens } from '../services/tokens.js';
import { readNoteFile, resolveInVault, searchVault, vaultRoot } from '../services/vault.js';
import { openDatabase } from './db.js';
import { startCurator } from './curator.js';
import { defaultSeats, type DirectorySources } from './directory.js';
import { liveLanes } from './lanes.js';
import type { WireAttempt } from './journal.js';
import { Messages, type MachineReaders, type WireFrame } from './service.js';
import { compactName, MessageStore } from './store.js';
import { caller } from './tools.js';
import { configurePool } from './watercooler-budget.js';

/**
 * Messages, wired to this machine.
 *
 * `service.ts` knows nothing about the bus, the vault or the gate — it is
 * handed readers. This is the one file that hands it the real ones, and the
 * one place the conversation store meets the rest of connecture:
 *
 *   - **Out:** a line addressed to someone on the bus leaves through `busLink`,
 *     so it is stored-and-forwarded like every other send.
 *   - **In, at once:** every frame `busLink` accepts — from the classic desk,
 *     from an MCP tool, from a seat's reply — is handed over as it happens.
 *   - **In, eventually:** frames posted straight to the bus by an agent never
 *     pass through `busLink`. The archive is the one loop that reads the bus
 *     while idle, so those are picked up from it, on a cursor kept in the
 *     store. The first run walks the whole archive, which is why a machine
 *     with history opens Messages to chats that are already full.
 *
 * Nothing here is imported by a test: the store it opens is the real one.
 */

const machine: MachineReaders = {
  wire() {
    const status = busLink.status();
    return {
      state: status.state,
      queued: status.outbox.queued,
      oldestQueuedAt: status.outbox.oldestQueuedAt,
      lastOkAt: status.lastOkAt,
      lastError: status.lastError,
    };
  },
  vaultRoot() {
    try {
      return vaultRoot().root;
    } catch {
      return null;
    }
  },
  vault(query, limit) {
    const found = searchVault({ query, limit });
    return { root: found.root, matches: found.matches };
  },
  note(path) {
    const { root } = vaultRoot();
    const note = readNoteFile(root, resolveInVault(root, path), path);
    return { path: note.path, body: note.content };
  },
  remote() {
    return listTokens()
      .filter((token) => token.revokedAt === null && token.agent !== null && token.scopes.includes('chat'))
      .map((token) => token.agent as string);
  },
  mailroom() {
    return {
      running: delivery.status().running,
      subscriptions: delivery.list().length,
      pending: delivery.pending().map((entry) => ({ agent: entry.agent, pending: entry.pending })),
    };
  },
  async gate() {
    const [part, url] = [await gatePart(), publicUrl()];
    const tokens = listTokens();
    return {
      state: part.state,
      detail: part.detail,
      port: part.port,
      publicUrl: url,
      reachable: url === null ? null : await probeTunnel(url),
      tokens: {
        active: tokens.filter((token) => token.revokedAt === null).length,
        revoked: tokens.filter((token) => token.revokedAt !== null).length,
      },
    };
  },
  connectors() {
    return listConnectors().map((c) => ({ id: c.id, name: c.name, status: c.status, enabled: c.state.enabled }));
  },
  company() {
    const view = stayple.view();
    const names = new Map(view.employees.map((employee) => [employee.id, employee.name]));
    return {
      name: view.company.name,
      mission: view.company.mission,
      employees: view.counts.employees,
      done: view.counts.done,
      gated: view.counts.gated,
      open: view.tickets
        .filter((ticket) => ticket.status !== 'done')
        .map((ticket) => ({
          title: ticket.title,
          status: ticket.status,
          assignee: ticket.assigneeId ? (names.get(ticket.assigneeId) ?? null) : null,
          gated: ticket.gate === 'human',
        })),
    };
  },
};

const sources: DirectorySources = {
  seats: defaultSeats,
  employees() {
    try {
      return stayple.view().employees;
    } catch {
      return [];
    }
  },
  async roster() {
    return (await busAgents()).agents;
  },
  tenantName: () => process.env.CONNECTURE_TENANT_NAME?.trim() || 'House',
  ownerName: () => process.env.CONNECTURE_OWNER_NAME?.trim() || 'Desk',
};

let instance: Messages | null = null;

/** The one Messages for this process, opened on first use. */
export function messages(): Messages {
  if (instance) return instance;
  const store = new MessageStore(openDatabase());
  instance = new Messages({
    store,
    lanes: liveLanes,
    machine,
    wire: {
      async send(post) {
        const sent = await busLink.send(post);
        return { delivered: sent.delivered, queued: sent.queued, id: sent.id, mid: sent.mid };
      },
    },
  });
  instance.bootstrap(sources);
  return instance;
}

/** The local roster is for display and token suggestions only. It cannot authorize a request. */
export function directoryAgents(employees: Employee[], allWorkspaces = false) {
  const m = messages();
  const home = m.home().id;
  const members = allWorkspaces ? m.store.allMembers() : m.store.members(home);
  const hidden = new Set([...hiddenAgents(), ...roster.names()].map(compactName));
  const active = new Set(employees.filter(e => e.status === 'active' && e.busName).map(e => compactName(e.busName!)));
  return members.filter(member => {
    if (member.kind !== 'agent') return false;
    if (member.tenantId !== home) return true;
    const names = [member.handle, member.busName ?? '', ...member.aliases].map(compactName).filter(Boolean);
    if (names.some(name => hidden.has(name))) return false;
    return member.source !== 'stayple' || names.some(name => active.has(name));
  });
}

/** Refresh the directory immediately after a local hire or address change. */
export function refreshDirectory() {
  messages().bootstrap(sources);
}

/** Only a live agent record can open private Watercooler tools. */
export function activeAgent(binding: string | null): string | null {
  if (!binding) return null;
  try { return caller(messages(), binding).id; } catch { return null; }
}

/** The archive hands back at most this many frames at once, so the import walks in windows of it. */
const ARCHIVE_PAGE = 500;
const ARCHIVE_CURSOR = 'wire.archiveSeq';
/** How often the archive is checked for frames that never went through `busLink`. */
const ARCHIVE_POLL_MS = 2_000;
/** How often the cast is re-read from the seats, the org chart and the roster. */
const DIRECTORY_MS = 60_000;

/**
 * Walk the archive forward from the stored cursor.
 *
 * `archive.read` keeps the *newest* frames when more than a page match, so
 * each read is fenced with `until` to make the page the oldest one instead —
 * otherwise a first run over a full archive would skip everything but its tail.
 */
export function drainArchive(m: Messages): number {
  let cursor = Number(m.store.getMeta(ARCHIVE_CURSOR) ?? '0');
  if (!Number.isFinite(cursor)) cursor = 0;
  let taken = 0;
  for (;;) {
    const page = archive.read({ since: cursor, until: cursor + ARCHIVE_PAGE, limit: ARCHIVE_PAGE });
    for (const frame of page.messages) {
      m.ingest(frame as WireFrame, { archiveSeq: frame.seq });
      taken += 1;
    }
    const newest = page.newestSeq ?? 0;
    // An archive that was cleared has a newest seq below the cursor. Following
    // it back down is what lets the next frame it captures be seen at all.
    const next = Math.min(cursor + ARCHIVE_PAGE, newest);
    if (next === cursor) break;
    cursor = next;
    m.store.setMeta(ARCHIVE_CURSOR, String(cursor));
    if (cursor >= newest) break;
  }
  return taken;
}

/** A live bus notice can beat the sender's HTTP response or the next archive
 * import. Let the recipient read its inbox as soon as the notice arrives. */
export function ingestFrame(frame: WireFrame): void {
  try {
    messages().ingest(frame);
  } catch (err) {
    console.error(`[messages] ingest failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Also attach in a stand-alone stdio process. No archive or background
 * retry loop is needed there. Never change the outcome of a bus send. */
export function trackBus(): () => void {
  const record = (event: WireAttempt) => {
    try {
      messages().store.journal.wire(event);
    } catch {
      console.error('[ai-history] Unable to open the local database for bus history.');
    }
  };
  busLink.on('attempt', record);
  busLink.on('frame', ingestFrame);
  return () => {
    busLink.off('attempt', record);
    busLink.off('frame', ingestFrame);
  };
}

/** Start the loops that keep Messages in step with the bus. Returns the function that stops them. */
export function startMessages(): () => void {
  const m = messages();
  configurePool(m.store.db, process.env.CONNECTURE_DAILY_TOKEN_POOL);
  const onDrained = (event: { mid: string; id: number | null }): void => m.settle(event.mid, event.id);
  const onState = (): void => m.wireChanged();
  const stopTracking = trackBus();
  busLink.on('drained', onDrained);
  busLink.on('state', onState);

  // A stdio MCP host commits to the same database with its own in-memory hub.
  // Tell the local UI to re-fetch as its own viewer without broadcasting data.
  let external = m.store.externalVersion();
  const pull = (): void => {
    try {
      const version = m.store.externalVersion();
      if (version !== external) {
        external = version;
        const tenants = m.store.tenants().filter((tenant) => m.hub.watched(tenant.id)).map((tenant) => tenant.id);
        if (tenants.length) m.hub.publish({ tenants }, { type: 'resync' });
      }
      drainArchive(m);
      m.retryPendingWatercooler();
    } catch (err) {
      console.error(`[messages] archive import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  pull();
  const stopCurator = startCurator(m.store);
  const archiveTimer = setInterval(pull, ARCHIVE_POLL_MS);
  archiveTimer.unref?.();

  const refresh = (): void => {
    try {
      m.bootstrap(sources);
      m.sweep();
    } catch (err) {
      console.error(`[messages] directory sync failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (busLink.isUp()) void m.refreshRoster(sources);
  };
  void m.refreshRoster(sources);
  const directoryTimer = setInterval(refresh, DIRECTORY_MS);
  directoryTimer.unref?.();

  return () => {
    clearInterval(archiveTimer);
    clearInterval(directoryTimer);
    stopCurator();
    stopTracking();
    busLink.off('drained', onDrained);
    busLink.off('state', onState);
  };
}

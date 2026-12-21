export type Category = 'decision' | 'win' | 'discovery' | 'blocker';
export interface Pin {
  id: string;
  category: Category;
  author: string;
  channel: string | null;
  title: string;
  excerpt: string;
  reason: string;
  topics: string[];
  at: string;
  link: string;
  votes: number;
  peers: number;
}

export interface Board {
  agent: string;
  days: number;
  pins: Pin[];
  posts: { id: string; author: string; at: string; text: string }[];
}

export interface HistoryPage {
  agent: string;
  next: number | null;
  entries: {
    id: string;
    cursor: number;
    direction: 'in' | 'out';
    at: string;
    source: 'chat' | 'bus';
    author: string;
    recipients: string[];
    channel: string | null;
    status: string;
    text: string;
    attempts: number;
    link: string;
  }[];
}

/** The agent host supplies Authorization only on requests to this path.
 * Never accept credentials from hyperlinks or store them in the browser. */
export async function readMuse<T>(path: 'board' | 'history', signal: AbortSignal, body?: string): Promise<T | 'locked'> {
  const res = await fetch(`/api/stayple/muse/${path}`, {
    signal, cache: 'no-store', redirect: 'error',
    ...(body ? { method: 'POST', body, headers: { 'Content-Type': 'application/json' } } : {}),
  });
  if (res.status === 401 || res.status === 403) return 'locked';
  if (!res.ok) throw new Error('Unable to reach the agent board.');
  const data = await res.json();
  return data.locked ? 'locked' : data;
}

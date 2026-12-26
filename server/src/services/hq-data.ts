export type Project = {
  remoteLimit?: number;
  remoteUsed?: number;
  id: string;
  title: string;
  due: string;
  notes: string;
  created: number;
};
export type Entry = {
  agent: string;
  task: string;
  at: number;
  end?: number;
  tokens?: number;
  cost?: number;
  status: 'running' | 'finished' | 'failed' | 'interrupted';
};
export type Meter = {
  day: string;
  calls: number;
  localCalls: number;
  tokens: number;
  localTokens: number;
  missing: number;
  cost: number;
  unpriced: number;
};
export type HQ = {
  forge?: import("./forge.js").Forge;
  world?: import('./bridge.js').World;
  command?: import('./command.js').CommandState;
  profile?: string;
  desk?: import('./continuity.js').Desk;
  bench?: import('./workbench.js').Bench;
  unlimited?: boolean;
  dailyRemote?: number;
  meter?: Meter;
  ledger?: Entry[];
  paused: boolean;
  gaming: boolean;
  hours: number[];
  runs: Record<string, string>;
  events: { at: number; detail: string; agent?: string; ms?: number; ok?: boolean }[];
  reports: { at: number; title: string; answer: string }[];
  reviews: { id: string; proposal: string; review: string; status: string; at: number }[];
  projects: Project[];
  revenue: { id: string; cents: number; receipt: string; at: number }[];
  trials: { at: number; task: string; agent: string; answer: string; ms: number; pass: boolean | null }[];
  radar: { at: number; query: string; sources: { title: string; url?: string; excerpt: string }[] }[];
  discussions: { post: string; ticket: string; kind: string; at: number }[];
  ratings: { id: string; accuracy: number; evidence: number; proof: string }[];
};
export const emptyHQ = (): HQ => ({
  paused: false,
  gaming: false,
  hours: [],
  runs: {},
  events: [],
  reports: [],
  reviews: [],
  projects: [],
  revenue: [],
  trials: [],
  radar: [],
  discussions: [],
  ratings: [],
});

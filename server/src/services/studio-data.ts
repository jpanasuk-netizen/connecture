export type RoomPost = {
  id: string;
  at: number;
  from: string;
  text: string;
  parent?: string;
  attachment?: string;
  status?: 'sending' | 'failed' | 'received' | 'cached';
};
export type Room = { id: string; title: string; team: string[]; posts: RoomPost[]; project?: string };
export type Card = { id: string; project: string; title: string; owner: string; stage: string; at: number };
export type Note = { id: string; title: string; text: string; at: number };
export type Social = {
  id: string;
  pinned?: boolean;
  star?: boolean;
  comments: { text: string; at: number; source: string }[];
};
export type Studio = {
  offline: boolean;
  rooms: Room[];
  notes: Note[];
  cards: Card[];
  social: Social[];
  digest?: string;
  history: { at: number; project: string; text: string }[];
};
export function emptyStudio(): Studio {
  return { offline: false, rooms: [], notes: [], cards: [], social: [], history: [] };
}
export const stages = ['Backlog', 'Working', 'Blocked', 'Review', 'Complete'];

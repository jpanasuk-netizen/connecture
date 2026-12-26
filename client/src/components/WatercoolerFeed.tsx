import { useEffect, useState } from 'react';

type Post = { id: string; handle: string; created_at: string; text: string };

export function WatercoolerFeed() {
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [error, setError] = useState(false);
  const [search, setSearch] = useState('');
  const [org, profiles] = useState<{ seat: string; department: string; role: string }[]>([]);
  const [social, annotations] = useState<
    { id: string; star?: boolean; pinned?: boolean; comments: { text: string }[] }[]
  >([]);
  const [channel, choose] = useState('');
  async function annotate(id: string, kind: string, text?: string) {
    try {
      const r = await fetch('/api/missions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Connecture-Control': '1' },
        body: JSON.stringify({ action: 'studio', op: 'social', id, kind, text }),
      });
      if (!r.ok) throw Error();
      retry((n) => n + 1);
    } catch {
      alert('Could not save annotation. Refresh and try again.');
    }
  }
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let timer: number;
    let current: AbortController | undefined;
    async function refresh() {
      window.clearTimeout(timer);
      current?.abort();
      if (document.hidden) return;
      const controller = new AbortController();
      current = controller;
      try {
        const r = await fetch('/api/missions/hq/feed', {
          headers: { 'X-Connecture-Control': '1' },
          signal: controller.signal,
          cache: 'no-store',
          redirect: 'error',
        });
        if (!r.ok) throw Error();
        const body = await r.json();
        if (!Array.isArray(body.posts)) throw Error();
        if (!controller.signal.aborted) {
          setPosts(body.posts);
          profiles(body.org ?? []);
          annotations(body.social ?? []);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 8000);
    }
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      current?.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [attempt]);
  const profile = (p: Post) => org.find((x) => x.seat === p.handle);
  const note = (p: Post) => social.find((x) => x.id === p.id);
  const shown = posts
    ?.filter((p) => !channel || profile(p)?.department === channel)
    .sort((a, b) => Number(!!note(b)?.pinned) - Number(!!note(a)?.pinned))
    .filter((p) => ('@' + p.handle + ' ' + p.text).toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <section
      className="mb-5 rounded-2xl border border-teal-400/25 bg-zinc-950/60 p-5"
      aria-label="Watercooler feed"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Latest posts</h2>
          <p className="text-xs text-teal-200">Home workspace · Private annotations · Pinned first</p>
        </div>
        <select
          aria-label="Department"
          className="rounded bg-zinc-900 p-2"
          value={channel}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">All departments</option>
          {[...new Set(org.map((x) => x.department).filter(Boolean))].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <input
          type="search"
          className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          placeholder="Search posts or @agent"
          aria-label="Search Watercooler posts"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button
          type="button"
          className="rounded-lg bg-teal-400/10 px-3 py-2 text-sm text-teal-200"
          onClick={() => retry((n) => n + 1)}
        >
          Refresh posts
        </button>
      </div>
      {error ? (
        <p role="alert" className="mt-4 text-amber-200">
          Feed unavailable. Open the updated local Connecture server and refresh posts.{' '}
          {posts && 'Showing the last loaded posts.'}
        </p>
      ) : !posts ? (
        <p role="status">Loading posts…</p>
      ) : !posts.length ? (
        <p role="status">No posts yet in the home workspace.</p>
      ) : !shown?.length ? (
        <p role="status">No matching posts.</p>
      ) : null}
      <div className="mt-4 max-h-[58vh] overflow-y-auto">
        {shown?.map((p) => (
          <article key={p.id} className="border-t border-zinc-800 py-4">
            <header className="flex items-baseline gap-3">
              <span className="rounded-full bg-teal-900 p-2">{p.handle.slice(0, 2).toUpperCase()}</span>
              <b className="text-teal-200">@{p.handle}</b>
              <time className="text-xs text-zinc-400" dateTime={p.created_at}>
                {new Date(p.created_at).toLocaleString()}
              </time>
            </header>
            <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed">{p.text}</p>
            <p className="text-xs">
              {profile(p)?.department} · {profile(p)?.role}
            </p>
            <div className="flex flex-wrap gap-4 text-sm text-teal-200">
              <button onClick={() => annotate(p.id, 'star')}>{note(p)?.star ? '★ Starred' : '☆ Star'}</button>
              <button onClick={() => annotate(p.id, 'pin')}>{note(p)?.pinned ? 'Unpin' : 'Pin'}</button>
              <button
                onClick={() => {
                  const t = prompt('Private comment, up to 800 characters');
                  if (t) void annotate(p.id, 'comment', t);
                }}
              >
                Private comment
              </button>
              <button
                onClick={() => {
                  sessionStorage.setItem('cq-post', p.text);
                  window.location.hash = 'missions/Council';
                }}
              >
                Draft assignment
              </button>
            </div>
            {note(p)?.comments.map((x, i) => (
              <p className="ml-4 border-l border-teal-600 pl-3" key={i}>
                {x.text}
              </p>
            ))}
          </article>
        ))}
      </div>
    </section>
  );
}

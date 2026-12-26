import { useState, useSyncExternalStore } from 'react';

export const groups = [
  {
    title: 'Command',
    intro: 'Run missions and review decisions',
    color: '#56e6d0',
    icon: 'M12 3a9 9 0 1 0 .01 0M12 1v5m0 12v5M1 12h5m12 0h5M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
    tools: ['Command', 'Overview', 'Dispatch', 'Decision Room', 'Operations', 'Timeline', 'World', 'Map'],
  },
  {
    title: 'Fleet',
    intro: 'Check seats and train your team',
    color: '#83b6ff',
    icon: 'M5 10a3 3 0 1 0 6 0 3 3 0 1 0-6 0M2 20v-1a6 5 0 0 1 12 0v1M15 5a4 4 0 0 1 0 8m2 2q5 0 5 5',
    tools: [
      'Fleet checks',
      'Floor',
      'Training',
      'Council',
      'Desk/Arena',
      'Desk/Specialists',
      'Command/Academy',
      '#bots',
      '#stayple',
    ],
  },
  {
    title: 'Forge',
    intro: 'Build, test and inspect changes',
    color: '#c2a0ff',
    icon: 'm7 6-6 6 6 6m10-12 6 6-6 6m-3-15-4 18',
    tools: [
      'Forge',
      'Workbench',
      'Gallery',
      'Snapshots',
      'Desk/Studio',
      'World/Lab',
      'World/Foundry',
      'World/Packages',
    ],
  },
  {
    title: 'Brain',
    intro: 'Explore Oracle and research',
    color: '#64dafa',
    icon: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5m-9 5v10m4-17-9 5',
    tools: [
      'Desk/Brain',
      'Research',
      'Memory',
      'Learning',
      'World/Library',
      'World/Research',
      'World/Universe',
    ],
  },
  {
    title: 'Company',
    intro: 'Manage projects and strategy',
    color: '#f8c875',
    icon: 'M3 21h18M5 21V4h9v17m0-12h5v12M8 8h3m-3 4h3m-3 4h3',
    tools: ['Desk/Company', 'Projects', 'War Room', 'Whiteboard', 'World/Strategy', 'World/Chief of staff'],
  },
  {
    title: 'Commons',
    intro: 'Talk to the fleet and share work',
    color: '#f59ac2',
    icon: 'M3 4h14v11H8l-5 4zM20 8h2v13l-4-3h-6',
    tools: [
      'Rooms',
      '#watercooler',
      '#messages',
      'Handoffs',
      'Watercooler',
      'Desk',
      '#inbox',
      '#muse',
      '#bus',
      '#thunderbird',
    ],
  },
];
export const label = (tool: string) =>
  tool === 'Watercooler'
    ? 'Post tools'
    : tool === 'World/Research'
      ? 'Web research'
      : tool
          .split('/')
          .pop()!
          .replace(/^#./, (x) => x[1].toUpperCase());
export const link = (tool: string) =>
  tool.startsWith('#') ? tool : '#missions/' + tool.split('/').map(encodeURIComponent).join('/');
function subscribe(cb: () => void) {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
}
export function useRoute() {
  const hash = useSyncExternalStore(subscribe, () => location.hash);
  try {
    return hash.split('/').slice(1).map(decodeURIComponent).join('/');
  } catch {
    return '';
  }
}
export function usePage(parent: string, choices: string[], fallback: string) {
  const route = useRoute();
  const [local, set] = useState(fallback);
  const [name, part] = route.split('/');
  const routed = name === parent && location.hash.startsWith('#missions/');
  const page = routed ? (choices.includes(part) ? part : choices[0]) : local;
  return [
    page,
    (value: string) => {
      if (routed) location.hash = link(parent + '/' + value);
      else set(value);
    },
  ] as const;
}
export function currentGroup(route: string) {
  return (
    groups.find((g) => g.tools.includes(route)) ?? groups.find((g) => g.tools.includes(route.split('/')[0]))
  );
}
function Glyph({ path }: { path: string }) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}
export function HomeLink() {
  return (
    <a
      className="mc-home"
      href="#missions"
      aria-label="Mission Control board"
      title="Mission Control board · Alt + Shift + M"
      onClick={() => {
        if (document.fullscreenElement) void document.exitFullscreen();
        if (location.hash === '#missions') window.scrollTo(0, 0);
      }}
    >
      <Glyph path="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" />
      Mission Control
    </a>
  );
}
export function Rail({ tab, enabled }: { tab: string; enabled: number }) {
  const path = useRoute();
  const group = currentGroup(tab === 'missions' ? path : '#' + tab);
  return (
    <header className="mc-rail">
      <a href="#missions" className="mc-brand">
        <Glyph path="M20 6 12 2 3 7v10l9 5 8-4M16 8l-4-2-5 3v6l5 3 4-2m-4-4h10" />
        Connecture
      </a>
      <HomeLink />
      <nav aria-label="Conversations">
        <a href="#messages">Messages</a>
        <a href="#watercooler">Watercooler</a>
      </nav>
      <details
        className="dc-rail-tools"
        key={tab + String(!!path)}
        open={tab !== 'missions' || !!path || window.innerWidth <= 960}
      >
        <summary>Workspaces</summary>
        <nav aria-label="Workspaces">
          {groups.map((g) => (
            <a key={g.title} href={link(g.tools[0])} aria-current={g === group ? 'location' : undefined}>
              <span style={{ color: g.color }}>
                <Glyph path={g.icon} />
              </span>
              {g.title}
            </a>
          ))}
        </nav>
        <nav aria-label="Quick access">
          {['bots', 'stayple', 'bus', 'inbox', 'muse', 'thunderbird'].map((x) => (
            <a key={x} href={'#' + x} aria-current={x === tab ? 'page' : undefined}>
              {label('#' + x)}
            </a>
          ))}
        </nav>
        <nav aria-label="System">
          {['status', 'connectors', 'setup'].map((x) => (
            <a key={x} href={'#' + x} aria-current={x === tab ? 'page' : undefined}>
              {label('#' + x)}
            </a>
          ))}
        </nav>
      </details>
      <small>
        {enabled} connector{enabled === 1 ? '' : 's'} enabled
      </small>
    </header>
  );
}
export function Board({ hidden }: { hidden: string[] }) {
  return (
    <nav aria-label="Mission Control destinations" className="mc-cards">
      {groups.map((g) => (
        <article key={g.title} style={{ '--accent': g.color } as React.CSSProperties}>
          <a href={link(g.tools[0])}>
            <Glyph path={g.icon} />
            <strong>{g.title}</strong>
            <span>
              <Glyph path="M5 19 19 5M6 5h13v13" />
            </span>
            <small>{g.intro}</small>
          </a>
          <div>
            {g.tools
              .slice(1)
              .filter((t) => !hidden.includes(t))
              .slice(0, 3)
              .map((t) => (
                <a href={link(t)} key={t}>
                  {label(t)}
                </a>
              ))}
          </div>
        </article>
      ))}
    </nav>
  );
}

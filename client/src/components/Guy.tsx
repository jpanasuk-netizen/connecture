import { museSeat } from '../../../server/src/services/muse-seats';
import { harnessLook } from '../bots';

type Shape = 'hex' | 'pebble' | 'blob' | 'cloud' | 'squircle' | 'tablet' | 'wedge' | 'teardrop';

const FACES: Record<string, { color: string; shape: Shape }> = {
  leo: { color: '#ff4f9a', shape: 'hex' },
  leobot: { color: '#ff4f9a', shape: 'hex' },
  grokbot: { color: '#ff4f9a', shape: 'hex' },
  seobot: { color: '#ff4f9a', shape: 'hex' },
  hermesbot: { color: '#d08a45', shape: 'pebble' },
  hermes: { color: '#d08a45', shape: 'pebble' },
  btcc: { color: '#ff4d4d', shape: 'blob' },
  btccdesk: { color: '#ff6b6b', shape: 'blob' },
  bizdevideabot: { color: '#ff8a3d', shape: 'cloud' },
  thetubebot: { color: '#ff4d4d', shape: 'pebble' },
  annie: { color: '#ff4f9a', shape: 'squircle' },
  headshot: { color: '#2ad4c8', shape: 'blob' },
  eve: { color: '#f0c43a', shape: 'blob' },
  gaddesk: { color: '#3dce7a', shape: 'pebble' },
  opslog: { color: '#9aa3b2', shape: 'tablet' },
  taproot: { color: '#ff4d4d', shape: 'wedge' },
  cynthiares: { color: '#4c8dff', shape: 'blob' },
  proposalcloser: { color: '#ff4f9a', shape: 'squircle' },
  freemodelsbot: { color: '#2ad4c8', shape: 'cloud' },
  localbiz2pitch: { color: '#d08a45', shape: 'teardrop' },
  moneybot: { color: '#3dce7a', shape: 'pebble' },
  grokbuild: { color: '#4c8dff', shape: 'teardrop' },
  correctionbot: { color: '#ff4f9a', shape: 'squircle' },
  freebuff: { color: '#3dce7a', shape: 'pebble' },
  scratchlab: { color: '#9aa3b2', shape: 'tablet' },
  cursor: { color: '#c9a227', shape: 'squircle' },
  gemini: { color: '#4c8dff', shape: 'hex' },
  muse: { color: '#b388ff', shape: 'cloud' },
  winmuse: { color: '#509de8', shape: 'squircle' },
  webmuse: { color: '#7c5cff', shape: 'teardrop' },
  mimo: { color: '#ff8a3d', shape: 'wedge' },
};

function mix(name: string): number {
  let n = 2166136261;
  for (let i = 0; i < name.length; i += 1) n = Math.imul(n ^ name.charCodeAt(i), 16777619);
  return n >>> 0;
}

function compact(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** A round little bot, one face per person, in that bot's own color. */
export function Guy({ name, harness, size = 32 }: { name: string; harness: string; size?: number }) {
  const n = mix(name || 'bot');
  const known = FACES[museSeat(name)?.seat ?? compact(name)] ?? FACES[compact(harness)];
  const color = known?.color ?? harnessLook(harness).ring;
  const shape: Shape = known?.shape ?? (['blob', 'pebble', 'hex', 'cloud', 'squircle', 'tablet', 'wedge', 'teardrop'] as Shape[])[n % 8];
  const wink = (n >>> 5) % 5 === 0;
  const clip = `guy-${n.toString(36)}-${size}`;

  return (
    <svg className="guy" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <clipPath id={clip}>
          <circle cx="32" cy="32" r="32" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <rect width="64" height="64" fill={color} />
        <ShapeMark shape={shape} />
        <ellipse cx="32" cy="36" rx="16" ry="14" fill="#fff6ea" />
        <ellipse cx="26" cy="34" rx="3.2" ry="3.6" fill="#1c1a24" />
        {wink ? (
          <path d="M35 34.5h7" stroke="#1c1a24" strokeWidth="2" strokeLinecap="round" />
        ) : (
          <ellipse cx="38.5" cy="34" rx="3.2" ry="3.6" fill="#1c1a24" />
        )}
        <circle cx="25.2" cy="33" r="1" fill="#fff" />
        {wink ? null : <circle cx="37.7" cy="33" r="1" fill="#fff" />}
        <path d="M28 41c1.2 1.6 6.8 1.6 8 0" stroke="#1c1a24" strokeWidth="1.5" fill="none" strokeLinecap="round" />
        <ellipse cx="22" cy="40" rx="2.2" ry="1.2" fill="#ff8aa8" opacity="0.85" />
        <ellipse cx="42" cy="40" rx="2.2" ry="1.2" fill="#ff8aa8" opacity="0.85" />
      </g>
    </svg>
  );
}

function ShapeMark({ shape }: { shape: Shape }) {
  if (shape === 'hex') {
    return <polygon points="32,6 50,16 50,36 32,46 14,36 14,16" fill="#fff" opacity="0.22" />;
  }
  if (shape === 'pebble') {
    return (
      <>
        <circle cx="18" cy="16" r="7" fill="#fff" opacity="0.28" />
        <circle cx="46" cy="16" r="7" fill="#fff" opacity="0.28" />
      </>
    );
  }
  if (shape === 'cloud') {
    return (
      <>
        <circle cx="20" cy="14" r="7" fill="#fff" opacity="0.3" />
        <circle cx="32" cy="10" r="8" fill="#fff" opacity="0.3" />
        <circle cx="44" cy="14" r="7" fill="#fff" opacity="0.3" />
      </>
    );
  }
  if (shape === 'squircle') {
    return <rect x="16" y="8" width="32" height="18" rx="8" fill="#fff" opacity="0.22" />;
  }
  if (shape === 'tablet') {
    return <rect x="22" y="6" width="20" height="10" rx="4" fill="#fff" opacity="0.35" />;
  }
  if (shape === 'wedge') {
    return <polygon points="32,4 44,20 20,20" fill="#fff" opacity="0.35" />;
  }
  if (shape === 'teardrop') {
    return <circle cx="32" cy="12" r="6" fill="#fff" opacity="0.4" />;
  }
  return <circle cx="32" cy="10" r="4" fill="#fff" opacity="0.45" />;
}

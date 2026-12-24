/** Shared by the desk, Messages and the bus. Bare "Muse" has always meant the CLI. */
export const MUSE_SEATS = [
  {
    seat: 'winmuse',
    label: 'Muse for Windows',
    role: 'Windows app',
    aliases: ['muse for windows', 'muse windows app', 'muse on windows', 'muse windows', 'windows muse', 'muse desktop', 'muse app', 'winmuse'],
  },
  {
    seat: 'muse',
    label: 'Muse CLI',
    role: 'Video gateway',
    aliases: ['muse cli', 'musecli', 'muse'],
  },
  {
    seat: 'webmuse',
    label: 'Muse.ai web',
    role: 'Web agent',
    aliases: ['muse.ai web', 'muse on the web', 'muse web', 'muse.ai', 'web muse', 'webmuse'],
  },
];

const compact = (name: string) => name.trim().toLowerCase().replace(/[ ._-]+/g, '');
const byName = new Map(MUSE_SEATS.flatMap((item) => item.aliases.map((alias) => [compact(alias), item] as const)));

export function museSeat(name: string) {
  return byName.get(compact(name));
}

/** Leave other agents' punctuation intact. */
export function busNameKey(name: string): string {
  const key=compact(name);
  if(key==='openai'||key==='chatgpt')return key;
  if(key==='commandcode')return 'commandcode';
  if(key==='hermes'||key==='hermesbot')return 'hermes-bot';
  if(key==='kiro'||key==='kirocli')return 'kiro';
  return museSeat(name)?.seat ?? name.trim().toLowerCase();
}

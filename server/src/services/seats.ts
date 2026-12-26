import { MUSE_SEATS } from './muse-seats.js';

/** Every person a desk line can be handed to, longest alias first. */

export interface SeatSpec {
  seat: string;
  label: string;
  aliases: string[];
  grokButton?: string;
}

export function retiredSeat(value:string){
 return ['mimo','mimodesktop','xiaomimimo','xiaiomimimo'].includes(value.toLowerCase().replace(/[^a-z0-9]/g,''));
}
export const SEATS: SeatSpec[] = [
  { seat: 'grok', label: 'Grok', aliases: ['grok'] },
  { seat: 'openai', label: 'OpenAI', aliases: ['openai','open ai'] },
  { seat: 'chatgpt', label: 'ChatGPT', aliases: ['chatgpt','chat gpt'] },
  { seat: 'kiro', label: 'Kiro', aliases: ['kiro', 'kiro cli'] },
  { seat: 'loyal', label: 'Loyal 6GB', aliases: ['loyal', 'loyal 6gb'] },
  { seat: 'commandcode', label: 'Command Code', aliases: ['command code', 'commandcode'] },
  { seat: 'islo', label: 'Islo', aliases: ['islo'] },
  ...MUSE_SEATS,
  { seat: 'gemini', label: 'Gemini', aliases: ['gemini spark', 'geminispark', 'gemini'] },
  { seat: 'cursor', label: 'Cursor', aliases: ['cursor'] },
  { seat: 'hermes-bot', label: 'Hermes', aliases: ['hermes bot', 'hermes-bot', 'hermes'], grokButton: 'Hermes Bot' },
  { seat: 'freebuff', label: 'Freebuff', aliases: ['free buff', 'freebuff'], grokButton: 'FreeBuff' },
  { seat: 'gaddesk', label: 'GadDesk', aliases: ['gad desk', 'gaddesk'], grokButton: 'GadDesk' },
  { seat: 'grok-build', label: 'Grok Build', aliases: ['grok build', 'grokbuild'], grokButton: 'Grok Build' },
  { seat: 'leo', label: 'Leo-Bot', aliases: ['grok bot', 'leo-bot', 'leobot', 'leo'], grokButton: 'Leo-Bot' },
  { seat: 'btcc-desk', label: 'BTCC desk', aliases: ['btcc desk'], grokButton: 'BTCC desk' },
  { seat: 'btcc', label: 'BTCC', aliases: ['btcc'], grokButton: 'BTCC' },
  { seat: 'cynthia-res', label: 'Cynthia-Res', aliases: ['cynthia-res', 'cynthia res', 'cynthia'], grokButton: 'Cynthia-Res' },
  { seat: 'thetubebot', label: 'thetubebot', aliases: ['thetubebot', 'tube bot'], grokButton: 'thetubebot' },
  { seat: 'bizdevideabot', label: 'BizDevIdeaBot', aliases: ['bizdevideabot', 'biz dev'], grokButton: 'BizDevIdeaBot' },
  { seat: 'seo-bot', label: 'SEO Bot', aliases: ['seo bot', 'seo'], grokButton: 'SEO Bot' },
  { seat: 'annie', label: 'Annie++', aliases: ['annie++', 'annie'], grokButton: 'Annie++' },
  { seat: 'headshot', label: 'Headshot', aliases: ['headshot'], grokButton: 'Headshot' },
  { seat: 'eve', label: 'Eve', aliases: ['eve'], grokButton: 'Eve' },
  { seat: 'opslog', label: 'OpsLog', aliases: ['ops log', 'opslog'], grokButton: 'OpsLog' },
  { seat: 'taproot', label: 'TapRoot', aliases: ['tap root', 'taproot'], grokButton: 'TapRoot' },
  { seat: 'proposalcloser', label: 'ProposalCloser', aliases: ['proposal closer', 'proposalcloser'], grokButton: 'ProposalCloser' },
  { seat: 'freemodelsbot', label: 'FreeModelsBot', aliases: ['free models bot', 'freemodelsbot'], grokButton: 'FreeModelsBot' },
  { seat: 'localbiz2pitch', label: 'localbiz2pitch', aliases: ['localbiz2pitch', 'local biz'], grokButton: 'localbiz2pitch' },
  { seat: 'moneybot', label: 'MoneyBot', aliases: ['money bot', 'moneybot'], grokButton: 'MoneyBot' },
  { seat: 'correctionbot', label: 'CorrectionBot', aliases: ['correction bot', 'correctionbot'], grokButton: 'CorrectionBot' },
  { seat: 'scratchlab', label: 'Scratch lab', aliases: ['scratch lab', 'scratchlab'], grokButton: 'Scratch lab' },
];

const ALIASES = SEATS.flatMap((spec) => spec.aliases.map((alias) => ({ alias, spec, pattern: aliasPattern(alias) }))).sort(
  (a, b) => b.alias.length - a.alias.length,
);

export function compactSeat(seat: string): string {
  return seat.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function aliasPattern(phrase: string): RegExp {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9+])${escaped.replace(/ /g, '[ _-]+')}(?![a-z0-9+])`, 'gi');
}

/** Resolve a known seat without conflating any of the three Muse clients. */
export function seatSpec(name: string): SeatSpec | undefined {
  const key = compactSeat(name);
  if (!key) return undefined;
  return SEATS.find(spec => compactSeat(spec.seat) === key || spec.aliases.some(alias => compactSeat(alias) === key));
}

export function seatKey(name: string): string {
  return seatSpec(name)?.seat ?? name.trim().toLowerCase();
}

/** The Grok Bot sidebar label, when this person lives in that app. */
export function grokBotName(seat: string): string | null {
  return seatSpec(seat)?.grokButton ?? null;
}

/** The other person named in "tell Cursor…", or null when this line stays with the open chat. */
export function namedSeat(fromSeat: string, text: string): { seat: string; name: string } | null {
  if (!/\b(send|message|tell|ask|text)\b/i.test(text)) return null;
  const from = compactSeat(fromSeat);
  for (const { spec, pattern } of ALIASES) {
    if (text.search(pattern) === -1) continue;
    if (compactSeat(spec.seat) === from || spec.aliases.some((alias) => compactSeat(alias) === from)) {
      // Once a longer name matched the sender, its short form cannot name
      // somebody else. "Muse for Windows" must never fall through to "Muse".
      text = text.replace(pattern, ' ');
      continue;
    }
    return { seat: spec.seat, name: spec.label };
  }
  return null;
}

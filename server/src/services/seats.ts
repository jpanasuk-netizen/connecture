/** Every person a desk line can be handed to, longest alias first. */

export interface SeatSpec {
  seat: string;
  label: string;
  aliases: string[];
  grokButton?: string;
}

export const SEATS: SeatSpec[] = [
  { seat: 'commandcode', label: 'Command Code', aliases: ['command code', 'commandcode'] },
  { seat: 'islo', label: 'Islo', aliases: ['islo'] },
  { seat: 'webmuse', label: 'Muse.ai web', aliases: ['muse.ai web', 'muse web', 'muse.ai'] },
  { seat: 'muse', label: 'Muse CLI', aliases: ['muse cli', 'musecli', 'muse'] },
  { seat: 'gemini', label: 'Gemini', aliases: ['gemini spark', 'geminispark', 'gemini'] },
  { seat: 'cursor', label: 'Cursor', aliases: ['cursor'] },
  { seat: 'mimo', label: 'Xiaomi MiMo', aliases: ['xiaomi mimo', 'xiaomimimo', 'mimo'] },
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

const ALIASES = SEATS.flatMap((spec) => spec.aliases.map((alias) => ({ alias, spec }))).sort(
  (a, b) => b.alias.length - a.alias.length,
);

export function compactSeat(seat: string): string {
  return seat.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function mentions(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9+])${escaped}(?:[^a-z0-9+]|$)`, 'i').test(text);
}

/** The Grok Bot sidebar label, when this person lives in that app. */
export function grokBotName(seat: string): string | null {
  const name = compactSeat(seat);
  const spec = SEATS.find((item) => compactSeat(item.seat) === name || item.aliases.some((alias) => compactSeat(alias) === name));
  return spec?.grokButton ?? null;
}

/** The other person named in "tell Cursor…", or null when this line stays with the open chat. */
export function namedSeat(fromSeat: string, text: string): { seat: string; name: string } | null {
  if (!/\b(send|message|tell|ask|text)\b/i.test(text)) return null;
  const from = compactSeat(fromSeat);
  const hit = ALIASES.find((item) => {
    if (compactSeat(item.spec.seat) === from) return false;
    if (item.spec.aliases.some((alias) => compactSeat(alias) === from)) return false;
    return mentions(text, item.alias);
  });
  if (!hit) return null;
  return { seat: hit.spec.seat, name: hit.spec.label };
}

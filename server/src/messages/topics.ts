/**
 * What a line is about, cheaply.
 *
 * Awareness and pitching in both need to answer "do these two things concern
 * the same subject?" many times per message, without a model call — a model
 * would make every send cost money and seconds, and would make the answer
 * different each time it is asked. So this is deliberately plain: lower-case
 * word tokens, a stopword list, a light plural fold, and counts. It is wrong in
 * the ways a keyword match is wrong, and right often enough that "Leo is also
 * talking about the pricing page" is worth saying.
 */

const STOPWORDS = new Set(
  `a about above after again against all almost also am an and any are aren't around as at back be because been
  before being below between both but by can can't cannot could couldn't did didn't do does doesn't doing don't down
  during each either else even ever every few for from further get gets getting go goes going gone got gotten had
  hadn't has hasn't have haven't having he he'd he'll he's her here here's hers herself him himself his how how's
  however i i'd i'll i'm i've if in into is isn't it it's its itself just let let's like ll maybe me might mine more
  most much must mustn't my myself need needs no nor not now of off ok okay on once one only or other ought our ours
  ourselves out over own please put quite rather re really said same say says see seem seems shan't she she'd she'll
  she's should shouldn't since so some something soon still such sure take than thank thanks that that's the their
  theirs them themselves then there there's these they they'd they'll they're they've thing things think this those
  though through thus to too try under until up upon us use used using ve very via want wants was wasn't way we we'd
  we'll we're we've well were weren't what what's whatever when when's where where's whether which while who who's
  whom whose why why's will with within without won't would wouldn't yeah yes yet you you'd you'll you're you've your
  yours yourself yourselves hey hi hello hiya yo sup thx ty pls lol omg btw fyi imo tell ask send message text reply
  answer said saying today tomorrow yesterday now later new good great nice cool got make made makes making lot lots
  bit kind sort tho know knew known look looks looking going gonna wanna gotta guys folks everyone anyone someone
  somebody anybody everybody nobody none done doing work working`
    .split(/\s+/)
    .filter((w) => w !== ''),
);

/** Fold the obvious plural so "notes" and "note" meet. Short words are left alone: "bus" is not "bu". */
export function fold(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('es') && /(ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us') && !word.endsWith('is')) {
    return word.slice(0, -1);
  }
  return word;
}

/**
 * The content words of one line, folded, in order of first appearance, each
 * once. Mentions (`@leo`) and links are not topics: who is addressed and where
 * something lives are not what it is about.
 */
export function keywords(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/@[a-z0-9][\w.-]*(?:\/[\w.-]+)?/g, ' ');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of cleaned.split(/[^a-z0-9+#']+/)) {
    const word = raw.replace(/^'+|'+$/g, '');
    if (word.length < 3 && !/^[a-z]\d$|^\d[a-z]$/.test(word)) continue;
    if (/^\d+$/.test(word)) continue;
    if (STOPWORDS.has(word)) continue;
    const folded = fold(word.replace(/'s$/, ''));
    if (folded.length < 2 || STOPWORDS.has(folded) || seen.has(folded)) continue;
    seen.add(folded);
    out.push(folded);
  }
  return out;
}

/**
 * The topics of a run of lines, newest weighted highest.
 *
 * A word counts once per line, and later lines count more, so a chat that
 * moved on from "invoice" to "launch" reads as being about the launch.
 */
export function topicsOf(texts: readonly string[], limit = 5): string[] {
  const score = new Map<string, number>();
  const firstAt = new Map<string, number>();
  texts.forEach((text, index) => {
    const weight = 1 + index / Math.max(1, texts.length);
    for (const word of keywords(text)) {
      score.set(word, (score.get(word) ?? 0) + weight);
      if (!firstAt.has(word)) firstAt.set(word, index);
    }
  });
  return [...score.entries()]
    .filter(([, value]) => value >= 1)
    .sort((a, b) => b[1] - a[1] || (firstAt.get(a[0]) ?? 0) - (firstAt.get(b[0]) ?? 0))
    .slice(0, limit)
    .map(([word]) => word);
}

/** Shared topics, in `a`'s order. */
export function overlap(a: readonly string[], b: readonly string[]): string[] {
  const other = new Set(b.map(fold));
  return a.filter((word) => other.has(fold(word)));
}

/**
 * How strongly a line matches a member's capabilities.
 *
 * A capability may be a phrase ("bulk mail"); every word of it has to appear.
 * Prefix matching lets "design" meet "designing" without a stemmer, but only
 * for words long enough that a prefix means something.
 */
export function capabilityHits(words: readonly string[], capabilities: readonly string[]): string[] {
  const hits: string[] = [];
  for (const capability of capabilities) {
    const parts = capability.toLowerCase().split(/\s+/).filter((p) => p !== '');
    if (parts.length === 0) continue;
    const all = parts.every((part) => {
      const folded = fold(part);
      return words.some((word) => word === folded || (folded.length >= 5 && word.startsWith(folded)));
    });
    if (all) hits.push(capability);
  }
  return hits;
}

/** True when a line reads as a question someone could answer. */
export function isQuestion(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (t.includes('?')) return true;
  return /^(what|how|where|who|when|why|which|is|are|was|were|do|does|did|can|could|should|would|will|has|have|any)\b/.test(t);
}

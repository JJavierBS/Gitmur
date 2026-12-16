export interface FuzzyMatch {
  score: number;
  /** Indices into the candidate string that matched, for highlighting. */
  indices: number[];
}

const isBoundary = (text: string, i: number): boolean => {
  if (i === 0) return true;
  const prev = text[i - 1]!;
  const cur = text[i]!;
  if (/[\s/_\-.:#@]/.test(prev)) return true;
  return prev === prev.toLowerCase() && cur !== cur.toLowerCase();
};

/**
 * Subsequence match with scores that favor (in order) whole-word prefixes, consecutive runs and
 * word-boundary hits, and penalize gaps and long candidates. Spaces in the query split it into
 * terms that may match in any order; every term must match. Returns null when anything misses.
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 0, indices: [] };
  const terms = q.split(/\s+/);
  const lower = text.toLowerCase();
  let total = 0;
  const all = new Set<number>();
  for (const term of terms) {
    const m = matchTerm(term, text, lower, all);
    if (!m) return null;
    total += m.score;
    for (const i of m.indices) all.add(i);
  }
  total -= text.length * 0.05;
  if (lower.startsWith(q)) total += 12;
  else if (lower.includes(q)) total += 6;
  return { score: total, indices: [...all].sort((a, b) => a - b) };
}

function matchTerm(term: string, text: string, lower: string, taken: Set<number>): FuzzyMatch | null {
  // A contiguous word-start occurrence beats any scattered match.
  let at = -1;
  for (let from = 0; ; ) {
    const i = lower.indexOf(term, from);
    if (i < 0) break;
    if (!taken.has(i) && isBoundary(text, i)) {
      at = i;
      break;
    }
    if (at < 0 && !taken.has(i)) at = i;
    from = i + 1;
  }
  if (at >= 0) {
    const indices = Array.from({ length: term.length }, (_, k) => at + k);
    const boundary = isBoundary(text, at);
    return { score: term.length * 4 + (boundary ? 10 : 2) + (at === 0 ? 4 : 0), indices };
  }
  const indices: number[] = [];
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (let i = 0; i < lower.length && ti < term.length; i++) {
    if (taken.has(i) || lower[i] !== term[ti]) continue;
    indices.push(i);
    if (i === prev + 1) score += 3;
    else if (prev >= 0) score -= Math.min(3, (i - prev - 1) * 0.25);
    if (isBoundary(text, i)) score += 4;
    score += 1;
    prev = i;
    ti++;
  }
  return ti === term.length ? { score, indices } : null;
}

export interface Ranked<T> {
  item: T;
  match: FuzzyMatch;
  score: number;
}

/** Ranks items by fuzzy score plus an optional boost (recency, group priority). Stable on ties. */
export function rank<T>(items: readonly T[], query: string, text: (item: T) => string, boost?: (item: T) => number): Ranked<T>[] {
  const out: (Ranked<T> & { order: number })[] = [];
  items.forEach((item, order) => {
    const match = fuzzyMatch(query, text(item));
    if (!match) return;
    out.push({ item, match, score: match.score + (boost ? boost(item) : 0), order });
  });
  out.sort((a, b) => b.score - a.score || a.order - b.order);
  return out;
}

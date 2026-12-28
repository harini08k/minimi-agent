import type { Source } from "./types.ts";

/**
 * The model cites with [n]. Before an answer is stored (and shown as a source list) we check every marker
 * against the sources that were really retrieved this turn: unknown markers are removed rather than
 * left dangling as fake references, and only cited sources are kept.
 */
export function reconcileCitations(answer: string, seen: Map<number, Source>): { answer: string; cited: Source[] } {
  const cited = new Map<number, Source>();
  const cleaned = answer.replace(/\s?\[(\d{1,3})\](?!\()/g, (m, n: string) => {
    const s = seen.get(Number(n));
    if (!s) return "";
    cited.set(s.id, s);
    return m;
  });
  return { answer: cleaned, cited: [...cited.values()].sort((a, b) => a.id - b.id) };
}

import type { Source } from "./types.ts";

/**
 * The model cites with [n]. Before an answer is stored (and shown as a source list) we check every marker
 * against the sources that were really retrieved this turn: unknown markers are removed rather than
 * left dangling as fake references, and only cited sources are kept.
 * Cited sources are renumbered 1..n in order of first appearance, so the reader never sees gaps like [6] [7] [8].
 */
export function reconcileCitations(answer: string, seen: Map<number, Source>): { answer: string; cited: Source[] } {
  const renumber = new Map<number, number>(); // retrieved id -> display number
  const cited: Source[] = [];
  const cleaned = answer.replace(/\s?\[(\d{1,3})\](?!\()/g, (m, n: string) => {
    const s = seen.get(Number(n));
    if (!s) return "";
    let k = renumber.get(s.id);
    if (!k) {
      k = renumber.size + 1;
      renumber.set(s.id, k);
      cited.push({ ...s, id: k });
    }
    return m.replace(`[${n}]`, `[${k}]`);
  });
  return { answer: cleaned, cited };
}

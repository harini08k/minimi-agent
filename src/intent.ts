/**
 * Deterministic guard against the model answering a "what changed / is it still true" question from its own history.
 * When the question is about change or current state, the first model call must use the search tool
 * (tool_choice "any"); evidence from earlier turns is a baseline to compare against, not an answer.
 * Pure recall questions ("what did I ask on Monday?") stay free to answer from memory.
 */
const FRESH = /\b(since|changed?|still|currently|right now|latest|anything new|shipped|up[- ]to[- ]date)\b/i;
const RECALL = /\bwhat (did|was|were) (i|we)\b/i;
const CURRENCY = /\b(still|changed?|correct|up[- ]to[- ]date|latest|right now|currently)\b/i;

export function needsFreshSearch(message: string): boolean {
  if (!FRESH.test(message)) return false;
  if (RECALL.test(message) && !CURRENCY.test(message)) return false;
  return true;
}

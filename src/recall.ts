import type { Msg, Turn } from "./types.ts";
import { addDays, localDay, localTime, prettyDay, prettyStamp, resolvePastDays } from "./time.ts";

/** Most recent turns replayed verbatim as real chat messages; older ones are reached through the index / recall. */
export const VERBATIM_TURNS = 4;
const MAX_RECALLED = 5;
const MAX_INDEX_LINES = 40;
const ANSWER_CLIP = 1800;
/** Safety cap on one replayed answer. Answers are short by design, so this normally never bites; clipping them
 *  earlier made the model "unable to reconstruct" its own previous reply. Older turns come back in full through recall. */
const HISTORY_CAP = 2500;

const STOP = new Set(
  `the and for are but not you your yours with that this from have has had was were what when where which who how why did does can could would should will about any some there their them they then than into out our ours just like also more most very too still since ago asked ask answer answers correct today yesterday tomorrow last week month year monday tuesday wednesday thursday friday saturday sunday changed change new now again earlier before tell told said say please thanks thank`.split(
    /\s+/,
  ),
);

export function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .map((w) => w.replace(/^\.+|\.+$/g, ""))
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map((w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w));
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n).trimEnd() + "…" : s);

export interface Built {
  messages: Msg[]; // verbatim recent history + the new user message (with the context block)
  recalled: Turn[];
  context: string;
}

export function buildMessages(turns: Turn[], userMsg: string, nowISO: string, tz: string): Built {
  const recent = turns.slice(-VERBATIM_TURNS);
  const older = turns.slice(0, Math.max(0, turns.length - VERBATIM_TURNS));
  const today = localDay(nowISO, tz);

  // 1) Resolve date phrases in code, then find what happened on those days.
  const resolved = resolvePastDays(userMsg, nowISO, tz);
  const dayHits = new Map<string, number>();
  for (const r of resolved) dayHits.set(r.day, turns.filter((t) => localDay(t.at, tz) === r.day).length);
  const wantedDays = new Set(resolved.map((r) => r.day));

  // 2) Topic recall over older turns (rare-word overlap, IDF-weighted). No embeddings: no extra latency or API.
  const docs = turns.map((t) => new Set(tokens(t.user + " " + t.searches.map((s) => s.query).join(" "))));
  const df = new Map<string, number>();
  for (const d of docs) for (const w of d) df.set(w, (df.get(w) ?? 0) + 1);
  const q = new Set(tokens(userMsg));
  const score = (i: number) => {
    let s = 0;
    for (const w of q) if (docs[i]!.has(w)) s += Math.log(1 + turns.length / (df.get(w) ?? 1));
    return s;
  };

  const olderOffset = 0;
  const scored = older
    .map((t, i) => ({ t, s: score(i + olderOffset), dated: wantedDays.has(localDay(t.at, tz)) }))
    .filter((x) => x.dated || x.s >= 2.0)
    .sort((a, b) => Number(b.dated) * 10 + b.s - (Number(a.dated) * 10 + a.s))
    .slice(0, MAX_RECALLED)
    .sort((a, b) => a.t.at.localeCompare(b.t.at));
  const recalled = scored.map((x) => x.t);
  const recalledIds = new Set(recalled.map((t) => t.id));

  // 3) Compose the context block (dynamic, so it lives in the user message and the system prompt stays cacheable).
  const cal: string[] = [];
  for (let i = 0; i < 14; i++) {
    const d = addDays(today, -i);
    cal.push(prettyDay(d).replace(/ \d{4}$/, "") + (i === 0 ? " (today)" : i === 1 ? " (yesterday)" : ""));
  }
  const parts: string[] = [];
  parts.push(
    `<clock>\nNow: ${prettyStamp(nowISO, tz)} (${tz}). All dates below are in the user's local time.\nLast 14 days: ${cal.join("; ")}.\n</clock>`,
  );

  const mem: string[] = [];
  if (resolved.length) {
    mem.push(
      "Date phrases in the user's message, resolved by code:\n" +
        resolved
          .map((r) => `- "${r.phrase}" → ${prettyDay(r.day)} (${dayHits.get(r.day) ?? 0} recorded turn(s) that day)`)
          .join("\n"),
    );
  }
  if (recalled.length) {
    mem.push(
      "Earlier turns relevant to this message (full record):\n" +
        recalled
          .map((t) => {
            const src = t.sources.length
              ? "\nSources you used: " +
                t.sources.map((s) => `${s.title} <${s.url}>${s.published ? ` (published ${s.published})` : ""} retrieved ${localDay(s.retrievedAt, tz)}`).join("; ")
              : "";
            return `<turn asked="${prettyStamp(t.at, t.tz || tz)}">\nUser: ${t.user}\nYou answered: ${clip(t.answer, ANSWER_CLIP)}${src}\n</turn>`;
          })
          .join("\n"),
    );
  }
  const rest = older.filter((t) => !recalledIds.has(t.id));
  if (rest.length) {
    const shown = rest.slice(-MAX_INDEX_LINES);
    const byDay = new Map<string, string[]>();
    for (const t of shown) {
      const d = localDay(t.at, tz);
      const line = `- ${localTime(t.at, tz)} "${clip(t.user.replace(/\s+/g, " "), 110)}"${t.searches.length ? " [searched: " + t.searches.map((s) => s.query).slice(0, 3).join(" | ") + "]" : ""}`;
      byDay.set(d, [...(byDay.get(d) ?? []), line]);
    }
    mem.push(
      "Index of older conversation (what the user asked, by day):\n" +
        [...byDay].map(([d, ls]) => `${prettyDay(d)}\n${ls.join("\n")}`).join("\n") +
        (rest.length > shown.length ? `\n(${rest.length - shown.length} earlier turns not listed; they can still be recalled by topic or date.)` : ""),
    );
  }
  if (mem.length) parts.push(`<memory>\n${mem.join("\n\n")}\n</memory>`);

  const messages: Msg[] = [];
  for (const t of recent) {
    messages.push({ role: "user", content: `[asked ${prettyStamp(t.at, t.tz || tz)}] ${t.user}` });
    messages.push({ role: "assistant", content: clip(t.answer, HISTORY_CAP) });
  }
  messages.push({ role: "user", content: `${parts.join("\n")}\n\nUser's message:\n${userMsg}` });
  return { messages, recalled, context: parts.join("\n") };
}

import * as chrono from "chrono-node";

const DAY_MS = 86_400_000;

/** "YYYY-MM-DD" of an instant as seen in `tz`. */
export function localDay(iso: string | Date, tz: string): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function localTime(iso: string | Date, tz: string): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
}

export function weekday(day: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short" }).format(new Date(day + "T12:00:00Z"));
}

/** "Tue 3 Nov 2026" for a YYYY-MM-DD string. */
export function prettyDay(day: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" })
    .format(new Date(day + "T12:00:00Z"))
    .replace(",", "");
}

/** "Tue 3 Nov 2026, 14:03" in tz. */
export function prettyStamp(iso: string, tz: string): string {
  return `${prettyDay(localDay(iso, tz))}, ${localTime(iso, tz)}`;
}

export function addDays(day: string, n: number): string {
  return new Date(new Date(day + "T12:00:00Z").getTime() + n * DAY_MS).toISOString().slice(0, 10);
}

export function isValidTz(tz: string | undefined): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Offset of tz from UTC, in minutes, at the given instant. */
export function tzOffsetMinutes(at: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(at);
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUTC = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second"));
  return Math.round((asUTC - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

export interface ResolvedDay {
  day: string; // YYYY-MM-DD in the user's timezone
  phrase: string; // what the user wrote
}

/**
 * Resolve date phrases in a message ("last Tuesday", "3 November", "yesterday", "on Monday")
 * to concrete local days in the past. Done in code because LLMs are unreliable at weekday arithmetic.
 *
 * A bare weekday is ambiguous ("Tuesday" said on a Wednesday could be yesterday or 8 days ago),
 * so we return both the latest past occurrence and the one before it; retrieval ranks them by topic.
 */
export function resolvePastDays(text: string, nowISO: string, tz: string): ResolvedDay[] {
  const now = new Date(nowISO);
  const today = localDay(now, tz);
  const results = chrono.parse(text, { instant: now, timezone: tzOffsetMinutes(now, tz) }, { forwardDate: false });
  const out: ResolvedDay[] = [];
  const seen = new Set<string>();
  const push = (day: string, phrase: string) => {
    if (day <= today && !seen.has(day)) {
      seen.add(day);
      out.push({ day, phrase });
    }
  };
  for (const r of results) {
    let day = localDay(r.start.date(), tz);
    const bareWeekday = r.start.isCertain("weekday") && !r.start.isCertain("day") && !r.start.isCertain("month");
    if (bareWeekday) {
      // Latest occurrence strictly before today, plus the one before it.
      while (day >= today) day = addDays(day, -7);
      while (addDays(day, 7) < today) day = addDays(day, 7);
      push(day, r.text);
      push(addDays(day, -7), r.text);
    } else if (day > today && /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(r.text) && !/\b(next|coming|upcoming)\b/i.test(r.text)) {
      // "3 November" said in January means last November.
      push(addDays(day, -365), r.text);
    } else {
      push(day, r.text);
    }
  }
  return out;
}

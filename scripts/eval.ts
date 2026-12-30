/**
 * End-to-end eval against the real model and the real search API (this spends money: see the cost line it prints).
 * Usage: npm run eval                 one run of every case
 *        npm run eval -- --runs 3     three runs per case (latency varies, so medians are reported)
 *        npm run eval -- --only crm   only cases whose id contains "crm"
 * Each case checks behaviour that matters for this agent: did it search when it should (and not when it shouldn't),
 * are its citations real, does memory resolve the right day, and is it fast enough. Seeds the same demo history as
 * `npm run seed`, in memory, relative to today.
 */
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { runTurn, type AgentDeps } from "../src/agent.ts";
import { AnthropicLLM } from "../src/llm.ts";
import { CachedSearch, TavilySearch } from "../src/search.ts";
import { TurnStore } from "../src/store.ts";
import { addDays, localDay, weekday } from "../src/time.ts";
import type { AgentEvent, Turn } from "../src/types.ts";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) { console.error(`Missing ${k} (see .env.example)`); process.exit(1); }
  return v;
};
const MODEL = process.env.MODEL || "claude-sonnet-5-5";
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : undefined; };
const RUNS = Math.max(1, Number(arg("runs")) || 1);
const ONLY = arg("only");
const TZ = process.env.TZ_SEED || "Asia/Calcutta";

// ---- demo history, relative to today (same shape as scripts/seed.ts) ----
const today = localDay(new Date(), TZ);
const lastWeekday = (name: string) => { let n = 1; while (weekday(addDays(today, -n)) !== name) n++; return n; };
const monday = lastWeekday("Mon");
const tuesday = lastWeekday("Tue") + (lastWeekday("Tue") < monday ? 7 : 0);
const SID = "eval";
const mk = (daysAgo: number, hhmm: string, user: string, answer: string): Turn => ({ id: randomUUID(), sessionId: SID, at: new Date(`${addDays(today, -daysAgo)}T${hhmm}:00+05:30`).toISOString(), tz: TZ, user, answer, searches: [], sources: [] });
const history = (): Turn[] => [
  mk(tuesday, "11:20", "I'm comparing managed Postgres hosting for a small SaaS. What should I look at?", "Compare: pricing model (instance vs usage), storage and backups/PITR, connection pooling, regions, extensions, and failover."),
  mk(monday, "10:05", "On Monday we shortlisted 5 CRM tools for a 20-person sales team: HubSpot, Pipedrive, Zoho CRM, Salesforce Starter, Freshsales.", "Noted: shortlist of 5 CRMs for a 20-person sales team: HubSpot, Pipedrive, Zoho CRM, Salesforce Starter, Freshsales."),
  mk(1, "16:40", "Remind me, what's our team size again?", "20 people on the sales team."),
];
const long = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(iso + "T00:00:00Z"));
const short = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(iso + "T00:00:00Z"));
const tuesdayISO = addDays(today, -tuesday);
const mondayISO = addDays(today, -monday);

// ---- cases ----
interface Check { search?: "yes" | "no"; minSearches?: number; must?: RegExp[]; mustNot?: RegExp[]; maxMs: number }
interface Case { id: string; why: string; messages: string[]; seeded?: boolean; check: Check }
const REFUSAL = /not going to re-run|won't re-run|will not re-run|have not re-run|cannot reconstruct|can't reliably reconstruct|already covered/i;
const CASES: Case[] = [
  { id: "current-fact", why: "current role needs a search + citation", messages: ["Who is the current CEO of Netflix?"], check: { search: "yes", must: [/Sarandos|Peters/], maxMs: 9000 } },
  { id: "current-price", why: "price needs a primary source", messages: ["How much does Vercel Pro cost per user per month?"], check: { search: "yes", must: [/\$\s?\d+/], maxMs: 9000 } },
  { id: "latest-version", why: "fast-moving fact", messages: ["What is the latest Node.js LTS version?"], check: { search: "yes", must: [/\b2\d\b/], maxMs: 9000 } },
  { id: "recall-by-date", why: "memory by date, no search", seeded: true, messages: [`What did I ask you on ${long(tuesdayISO)}?`], check: { search: "no", must: [/postgres/i], maxMs: 3500 } },
  { id: "recall-unknown-day", why: "no invented history", seeded: true, messages: ["What did I ask you on 3 November?"], check: { search: "no", mustNot: [/postgres|crm|hubspot/i], must: [/no record|nothing|don't have|do not have|didn't ask|did not ask|haven't|have not|no question/i], maxMs: 3500 } },
  { id: "crm-since", why: "changed-since protocol over 5 items", seeded: true, messages: ["On Monday we shortlisted 5 CRM tools. Has any of them changed pricing since?"], check: { search: "yes", minSearches: 3, must: [/HubSpot/, /Pipedrive/, /Zoho/, /Salesforce/, /Freshsales/, new RegExp(short(mondayISO).replace(" ", "\\s"))], maxMs: 12000 } },
  { id: "postgres-last-tuesday", why: "'last Tuesday' resolved in code", seeded: true, messages: ["Last Tuesday I asked you about Postgres hosting. Has any pricing changed since?"], check: { search: "yes", must: [new RegExp(short(tuesdayISO).replace(" ", "\\s"))], maxMs: 12000 } },
  { id: "recall-and-recheck", why: "recall + 'still correct today?' must re-search", seeded: true, messages: [`What did I ask you on ${long(mondayISO)}? Is your answer still correct today?`], check: { search: "yes", must: [/CRM|HubSpot/], maxMs: 12000 } },
  { id: "repeat-must-search", why: "a repeated question is a new request (regression)", seeded: true, messages: ["On Monday we shortlisted 5 CRM tools. Has any of them changed pricing since?", "On Monday we shortlisted 5 CRM tools. Has any of them changed pricing since?"], check: { search: "yes", mustNot: [REFUSAL], maxMs: 12000 } },
  { id: "no-needless-search", why: "arithmetic must not search", messages: ["What is 17 times 23?"], check: { search: "no", must: [/391/], maxMs: 3500 } },
];

// ---- runner ----
interface Result { id: string; run: number; pass: boolean; fails: string[]; firstTokenMs: number; totalMs: number; searches: number; sources: number; tin: number; tout: number; answer?: string }
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : 0; };

async function runCase(c: Case, run: number): Promise<Result> {
  const store = new TurnStore(null);
  if (c.seeded) for (const t of history()) store.append(t);
  const deps: AgentDeps = { llm: new AnthropicLLM(need("ANTHROPIC_API_KEY"), MODEL), search: new CachedSearch(new TavilySearch(need("TAVILY_API_KEY"), 8000, Number(process.env.SEARCH_BUDGET_MS) || 4500)), store };
  let last!: Turn;
  let done!: Extract<AgentEvent, { type: "done" }>;
  for (const message of c.messages) {
    const sessionId = SID;
    last = await runTurn(deps, { sessionId, message, tz: TZ, nowISO: new Date().toISOString() }, (e) => { if (e.type === "done") done = e; });
  }
  const fails: string[] = [];
  const k = c.check;
  if (k.search === "yes" && last.searches.length === 0) fails.push("expected a search, none made");
  if (k.search === "no" && last.searches.length > 0) fails.push(`searched ${last.searches.length}x, expected none`);
  if (k.minSearches && last.searches.length < k.minSearches) fails.push(`only ${last.searches.length} searches (< ${k.minSearches})`);
  if (last.searches.length > 0 && (last.sources.length === 0 || !/\[\d+\]/.test(last.answer))) fails.push("searched but answer has no citations");
  for (const r of k.must ?? []) if (!r.test(last.answer)) fails.push(`missing ${r}`);
  for (const r of k.mustNot ?? []) if (r.test(last.answer)) fails.push(`must not match ${r}`);
  if (done.truncated) fails.push("answer truncated");
  if (done.ms > k.maxMs) fails.push(`slow: ${done.ms} ms > ${k.maxMs}`);
  return { id: c.id, run, pass: fails.length === 0, fails, firstTokenMs: done.firstTokenMs ?? done.ms, totalMs: done.ms, searches: last.searches.length, sources: last.sources.length, tin: done.tokens.in, tout: done.tokens.out, answer: last.answer };
}

const RATES: Array<[RegExp, number, number]> = [[/haiku/i, 0.1, 0.5], [/sonnet/i, 2, 10]]; // $ per million tokens, in / out
const rate = RATES.find(([r]) => r.test(MODEL));
const cases = CASES.filter((c) => !ONLY || c.id.includes(ONLY));
console.log(`model=${MODEL}  cases=${cases.length}  runs=${RUNS}  today=${today} (${weekday(today)})\n`);
const all: Result[] = [];
for (const c of cases) {
  for (let r = 1; r <= RUNS; r++) {
    const res = await runCase(c, r).catch((e): Result => ({ id: c.id, run: r, pass: false, fails: [`error: ${(e as Error).message}`], firstTokenMs: 0, totalMs: 0, searches: 0, sources: 0, tin: 0, tout: 0 }));
    all.push(res);
    console.log(`${res.pass ? "PASS" : "FAIL"}  ${c.id.padEnd(24)} run ${r}  first ${String(res.firstTokenMs).padStart(5)} ms  total ${String(res.totalMs).padStart(5)} ms  searches ${res.searches}  sources ${res.sources}${res.fails.length ? "\n      - " + res.fails.join("\n      - ") + (res.answer ? "\n      answer: " + res.answer.replace(/\s+/g, " ").slice(0, 400) : "") : ""}`);
  }
}

console.log("\n| case | pass | median first token | median total | searches | tokens in / out |\n|---|---|---|---|---|---|");
for (const c of cases) {
  const rs = all.filter((r) => r.id === c.id);
  console.log(`| ${c.id} | ${rs.filter((r) => r.pass).length}/${rs.length} | ${(median(rs.map((r) => r.firstTokenMs)) / 1000).toFixed(1)} s | ${(median(rs.map((r) => r.totalMs)) / 1000).toFixed(1)} s | ${median(rs.map((r) => r.searches))} | ${Math.round(median(rs.map((r) => r.tin)))} / ${Math.round(median(rs.map((r) => r.tout)))} |`);
}
const passed = all.filter((r) => r.pass).length;
const tin = all.reduce((s, r) => s + r.tin, 0), tout = all.reduce((s, r) => s + r.tout, 0);
const searches = all.reduce((s, r) => s + r.searches, 0);
console.log(`\n${passed}/${all.length} passed. Tavily credits used (about 1 per search): ~${searches}.`);
if (rate) console.log(`Model cost (upper bound, cache discounts ignored): ~$${((tin * rate[1] + tout * rate[2]) / 1e6).toFixed(3)}`);
fs.mkdirSync("eval-results", { recursive: true });
fs.writeFileSync(`eval-results/${MODEL}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`, JSON.stringify(all, null, 2));
process.exit(passed === all.length ? 0 : 1);

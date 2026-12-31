/**
 * Seeds a demo conversation into data/turns.jsonl so "last Tuesday…" / "on Monday we shortlisted…" can be tried at once.
 * Usage: npm run seed [sessionId]     then open http://localhost:3000/?s=<sessionId>
 * Seeded assistant replies make no factual claims on purpose (no invented prices or sources).
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { addDays, localDay, weekday } from "../src/time.ts";
import type { Turn } from "../src/types.ts";

const sessionId = process.argv[2] || "demo";
const tz = process.env.TZ_SEED || "Asia/Calcutta";
const today = localDay(new Date(), tz);
// local wall-clock (IST = UTC+5:30 by default); good enough for a demo
const at = (daysAgo: number, hhmm: string) => new Date(`${addDays(today, -daysAgo)}T${hhmm}:00+05:30`).toISOString();
const mk = (daysAgo: number, hhmm: string, user: string, answer: string): Turn => ({ id: randomUUID(), sessionId, at: at(daysAgo, hhmm), tz, user, answer, searches: [], sources: [] });

// most recent <weekday> strictly before today, then (for Postgres) the Tuesday before that Monday
const lastWeekday = (name: string) => { let n = 1; while (weekday(addDays(today, -n)) !== name) n++; return n; };
const monday = lastWeekday("Mon");
const tuesday = lastWeekday("Tue") + (lastWeekday("Tue") < monday ? 7 : 0);

const turns = [
  mk(tuesday, "11:20", "I'm comparing managed Postgres hosting for a small SaaS. What should I look at?", "Compare: pricing model (instance vs usage), storage and backups/PITR, connection pooling, regions, extensions, and failover. Tell me your size and region and I'll check current prices."),
  mk(monday, "10:05", "On Monday we shortlisted 5 CRM tools for a 20-person sales team: HubSpot, Pipedrive, Zoho CRM, Salesforce Starter, Freshsales.", "Noted: shortlist of 5 CRMs for a 20-person sales team: HubSpot, Pipedrive, Zoho CRM, Salesforce Starter, Freshsales."),
  mk(1, "16:40", "Remind me, what's our team size again?", "20 people on the sales team."),
];
fs.mkdirSync("data", { recursive: true });
const file = path.join("data", "turns.jsonl");
// Seeding REPLACES this session's history (other sessions are untouched), so running it twice never duplicates turns.
const keep = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim() && (JSON.parse(l) as Turn).sessionId !== sessionId) : [];
fs.writeFileSync(file, [...keep, ...turns.map((t) => JSON.stringify(t))].join("\n") + "\n");
console.log(`Seeded ${turns.length} turns into session "${sessionId}". Open http://localhost:3000/?s=${sessionId}`);

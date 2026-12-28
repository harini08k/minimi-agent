import fs from "node:fs";
import path from "node:path";
import type { Turn } from "./types.ts";

/**
 * Append-only JSONL log of turns. Memory is a plain, greppable file:
 * crash-safe (one write per turn), no native deps, trivially inspectable by a reviewer.
 * The whole log is cached in memory per process; a turn is ~2-5 KB so this scales to many thousands of turns.
 */
export class TurnStore {
  private bySession = new Map<string, Turn[]>();

  constructor(private file: string | null) {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) {
      for (const line of fs.readFileSync(file, "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          this.index(JSON.parse(line) as Turn);
        } catch {
          /* skip a torn last line */
        }
      }
    }
  }

  private index(t: Turn) {
    const list = this.bySession.get(t.sessionId) ?? [];
    list.push(t);
    list.sort((a, b) => a.at.localeCompare(b.at));
    this.bySession.set(t.sessionId, list);
  }

  list(sessionId: string): Turn[] {
    return this.bySession.get(sessionId) ?? [];
  }

  append(t: Turn) {
    this.index(t);
    if (this.file) fs.appendFileSync(this.file, JSON.stringify(t) + "\n");
  }
}

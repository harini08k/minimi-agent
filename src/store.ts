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

  private seenSize = -1; // size of the file when we last read or wrote it

  constructor(private file: string | null) {
    if (file) fs.mkdirSync(path.dirname(file), { recursive: true });
    this.reload();
  }

  /** (Re)read the whole log. Called at startup and whenever another process (e.g. `npm run seed`) has changed the file. */
  private reload() {
    this.bySession.clear();
    if (!this.file || !fs.existsSync(this.file)) {
      this.seenSize = 0;
      return;
    }
    for (const line of fs.readFileSync(this.file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        this.index(JSON.parse(line) as Turn);
      } catch {
        /* skip a torn last line */
      }
    }
    this.seenSize = fs.statSync(this.file).size;
  }

  private refreshIfChanged() {
    if (!this.file || !fs.existsSync(this.file)) return;
    if (fs.statSync(this.file).size !== this.seenSize) this.reload();
  }

  private index(t: Turn) {
    const list = this.bySession.get(t.sessionId) ?? [];
    list.push(t);
    list.sort((a, b) => a.at.localeCompare(b.at));
    this.bySession.set(t.sessionId, list);
  }

  list(sessionId: string): Turn[] {
    this.refreshIfChanged();
    return this.bySession.get(sessionId) ?? [];
  }

  append(t: Turn) {
    this.refreshIfChanged();
    this.index(t);
    if (this.file) {
      fs.appendFileSync(this.file, JSON.stringify(t) + "\n");
      this.seenSize = fs.statSync(this.file).size;
    }
  }
}

import type { SearchHit, SearchParams, SearchProvider, Source } from "./types.ts";

const CONTENT_CLIP = 600;
/** Providers return dates in mixed formats ("Tue, 17 Nov 2026 14:00:00 GMT", ISO...). Normalise to YYYY-MM-DD or drop. */
export function normDate(s?: string | null): string | undefined {
  if (!s) return undefined;
  const d = new Date(s);
  return isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}
const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Tavily: purpose-built for LLM agents, returns cleaned snippets, supports date filters. */
export class TavilySearch implements SearchProvider {
  /** `timeoutMs` bounds one HTTP attempt; `budgetMs` bounds the whole search (retries and language fallback included),
   * so one slow provider call can never hold up a parallel fan-out. A search that blows the budget fails fast and the
   * model reports that item as "could not verify". */
  constructor(private apiKey: string, private timeoutMs = 8000, private budgetMs = 4500) {}

  async search(p: SearchParams, signal?: AbortSignal): Promise<SearchHit[]> {
    const budget = AbortSignal.timeout(this.budgetMs);
    try {
      return await this.run(p, signal ? AbortSignal.any([budget, signal]) : budget);
    } catch (e) {
      if (budget.aborted && !signal?.aborted) throw new Error(`search timed out after ${(this.budgetMs / 1000).toFixed(1)}s`);
      throw e;
    }
  }

  private async run(p: SearchParams, signal: AbortSignal): Promise<SearchHit[]> {
    const body: Record<string, unknown> = {
      query: p.query,
      max_results: 5,
      search_depth: "basic", // 1 credit, fastest useful mode
      topic: p.topic ?? "general",
      include_answer: false,
      include_published_date: true,
      language: p.language ?? "en",
      filter_by_language: true, // strict: no machine-translated / localized duplicates of the same page
    };
    if (p.domains?.length) body.include_domains = p.domains;
    if (p.after) body.start_date = p.after;
    else if (p.recency) body.time_range = p.recency;

    const hits = await this.call(body, signal);
    if (hits.length || !body.filter_by_language) return hits;
    // Strict language filtering found nothing: fall back to boosting only, so we never return less than we could.
    return this.call({ ...body, filter_by_language: false }, signal);
  }

  private async call(body: Record<string, unknown>, signal?: AbortSignal): Promise<SearchHit[]> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch("https://api.tavily.com/search", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.any([AbortSignal.timeout(this.timeoutMs), ...(signal ? [signal] : [])]),
        });
        if (res.status >= 500 || res.status === 429) throw new Error(`search provider ${res.status}`);
        if (!res.ok) throw Object.assign(new Error(`search provider ${res.status}: ${(await res.text()).slice(0, 200)}`), { fatal: true });
        const json = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string; published_date?: string | null }> };
        return (json.results ?? [])
          .filter((r) => r.url)
          .map((r) => ({ title: r.title || r.url!, url: r.url!, content: r.content ?? "", published: normDate(r.published_date) }));
      } catch (e) {
        lastErr = e;
        if (signal?.aborted || (e as { fatal?: boolean }).fatal) break;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }
}

/** Short-TTL cache + in-flight de-duplication. Parallel identical queries (or a retry of the same question) cost one call. */
export class CachedSearch implements SearchProvider {
  private cache = new Map<string, { at: number; hits: Promise<SearchHit[]> }>();
  constructor(private inner: SearchProvider, private max = 200) {}

  search(p: SearchParams, signal?: AbortSignal): Promise<SearchHit[]> {
    const key = JSON.stringify([p.query.trim().toLowerCase(), p.recency ?? "", p.after ?? "", p.topic ?? "", (p.domains ?? []).join(","), p.language ?? "en"]);
    const ttl = p.topic === "news" || p.recency === "day" || p.recency === "week" ? 5 * 60_000 : 30 * 60_000;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.hits;
    const hits = this.inner.search(p, signal);
    this.cache.set(key, { at: Date.now(), hits });
    hits.catch(() => this.cache.delete(key)); // never cache failures
    if (this.cache.size > this.max) this.cache.delete(this.cache.keys().next().value!);
    return hits;
  }
}

/** Per-turn registry: gives each distinct URL a stable citation number. */
export class SourceRegistry {
  readonly byId = new Map<number, Source>();
  private byUrl = new Map<string, Source>();
  constructor(private nowISO: string) {}

  add(h: SearchHit): Source {
    const url = h.url.replace(/#.*$/, "");
    const have = this.byUrl.get(url);
    if (have) return have;
    let domain = url;
    try {
      domain = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      /* keep raw */
    }
    const s: Source = { id: this.byId.size + 1, title: h.title.slice(0, 160), url, domain, published: h.published?.slice(0, 10), retrievedAt: this.nowISO };
    this.byId.set(s.id, s);
    this.byUrl.set(url, s);
    return s;
  }
}

/** Render hits for the model. Page text is untrusted data, so it is fenced and labelled as such. */
export function formatResults(query: string, hits: SearchHit[], reg: SourceRegistry, domains?: string[], clip = CONTENT_CLIP): string {
  if (!hits.length) {
    const hint = domains?.length ? `Nothing found on ${domains.join(", ")}. Retry once without \`domains\`, and if you still cannot find a primary source, say the site's own pages did not surface.` : "Try different wording, or tell the user you could not find it.";
    return `<search_results query="${query}">No results. ${hint}</search_results>`;
  }
  const lines = hits.map((h) => {
    const s = reg.add(h);
    const meta = [s.domain, s.published ? `published ${s.published}` : "date unknown"].join(" · ");
    return `[${s.id}] ${s.title} (${meta})\n${h.content.replace(/\s+/g, " ").slice(0, clip)}`;
  });
  return `<search_results query="${query}">\n${lines.join("\n\n")}\n</search_results>`;
}

export function parseSearchInput(input: Record<string, unknown>, today: string): SearchParams | { error: string } {
  const query = typeof input.query === "string" ? input.query.trim().slice(0, 300) : "";
  if (!query) return { error: "query is required" };
  const p: SearchParams = { query };
  if (isDay(input.after) && input.after <= today) p.after = input.after;
  if (["day", "week", "month", "year"].includes(input.recency as string)) p.recency = input.recency as SearchParams["recency"];
  if (input.topic === "news") p.topic = "news";
  if (typeof input.language === "string" && /^[a-z]{2}(-[a-z]{2})?$/i.test(input.language.trim())) p.language = input.language.trim().toLowerCase();
  if (Array.isArray(input.domains)) {
    const d = input.domains
      .filter((x): x is string => typeof x === "string")
      .map((x) => x.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
      .filter((x) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(x))
      .slice(0, 3);
    if (d.length) p.domains = d;
  }
  return p;
}

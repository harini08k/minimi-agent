/** Minimal .env parser (KEY=value, quotes, trailing "# comments"). Pure, so it is unit-tested. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2]!.trim();
    const q = v[0];
    if (q === '"' || q === "'") {
      const end = v.indexOf(q, 1);
      v = end > 0 ? v.slice(1, end) : v.slice(1);
    } else {
      v = v.startsWith("#") ? "" : v.replace(/\s+#.*$/, "").trim();
    }
    out[m[1]!] = v;
  }
  return out;
}

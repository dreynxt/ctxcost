import type { Edge, Symbol } from './symbols.js';

const SEED_COUNT = 5;
const MAX_HOPS = 1;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length > 1);
}

export function bm25Scores(task: string, symbols: Symbol[]): number[] {
  const docs = symbols.map((s) => tokenize(`${s.name} ${s.doc} ${s.kind}`));
  const query = [...new Set(tokenize(task))];
  const N = docs.length;
  if (N === 0 || query.length === 0) return docs.map(() => 0);

  const df = new Map<string, number>();
  const dls: number[] = [];
  const tf: Map<string, number>[] = [];
  let avgdl = 0;

  for (const doc of docs) {
    const m = new Map<string, number>();
    for (const t of doc) m.set(t, (m.get(t) ?? 0) + 1);
    tf.push(m);
    dls.push(doc.length);
    avgdl += doc.length;
    for (const t of new Set(doc)) df.set(t, (df.get(t) ?? 0) + 1);
  }
  avgdl = N > 0 ? avgdl / N : 1;

  const k1 = 1.5;
  const b = 0.75;
  const scores: number[] = [];
  for (let i = 0; i < N; i++) {
    let score = 0;
    for (const q of query) {
      const f = tf[i]!.get(q) ?? 0;
      if (f === 0) continue;
      const n = df.get(q) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const denom = f + k1 * (1 - b + (b * dls[i]!) / (avgdl || 1));
      score += idf * ((f * (k1 + 1)) / denom);
    }
    scores.push(score);
  }
  return scores;
}

export function buildEdges(symbols: Symbol[]): { edges: Edge[]; keyOf: Map<Symbol, string> } {
  const edges: Edge[] = [];
  const keyOf = new Map<Symbol, string>();
  const byName = new Map<string, Symbol[]>();
  for (const s of symbols) {
    const key = `${s.path}::${s.name}`;
    keyOf.set(s, key);
    const arr = byName.get(s.name) ?? [];
    arr.push(s);
    byName.set(s.name, arr);
  }
  for (const s of symbols) {
    const from = keyOf.get(s)!;
    for (const ref of s.refs) {
      const targets = byName.get(ref);
      if (!targets) continue;
      for (const t of targets) {
        if (t === s) continue;
        edges.push({ from, to: keyOf.get(t)! });
      }
    }
  }
  return { edges, keyOf };
}

function graphDistances(edges: Edge[], seeds: Set<string>): Map<string, number> {
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    const arr = adj.get(e.from) ?? [];
    arr.push(e.to);
    adj.set(e.from, arr);
  }
  const dist = new Map<string, number>();
  const queue: string[] = [];
  for (const s of seeds) {
    dist.set(s, 0);
    queue.push(s);
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const d = dist.get(cur)!;
    if (d >= MAX_HOPS) continue;
    for (const nxt of adj.get(cur) ?? []) {
      if (!dist.has(nxt)) {
        dist.set(nxt, d + 1);
        queue.push(nxt);
      }
    }
  }
  return dist;
}

export function rankSymbols(
  task: string,
  symbols: Symbol[],
  edges: Edge[],
  recentPaths: Set<string>,
): Symbol[] {
  if (symbols.length === 0) return [];
  const bm = bm25Scores(task, symbols);
  const maxBm = Math.max(...bm, 0.0001);

  const order = symbols.map((_, i) => i).sort((a, b2) => bm[b2]! - bm[a]!);
  const seeds = new Set<string>();
  const { keyOf } = buildEdges(symbols);
  for (let i = 0; i < Math.min(SEED_COUNT, order.length); i++) {
    const s = symbols[order[i]!]!;
    const k = keyOf.get(s);
    if (k) seeds.add(k);
  }
  const dist = graphDistances(edges, seeds);

  const scored = symbols.map((s, i) => {
    const bmNorm = bm[i]! / maxBm;
    const key = keyOf.get(s);
    const d = key !== undefined ? dist.get(key) : undefined;
    const graph = d === undefined ? 0 : 1 / (1 + d);
    const recent = recentPaths.has(s.path) ? 0.5 : 0;
    return { s, score: bmNorm + graph + recent };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.map((x) => x.s);
}

import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { scanRepo } from './scanner.js';
import { extractSymbols, langForPath, type Symbol } from './symbols.js';
import type { IndexStore } from '../store/db.js';

export interface IndexResult {
  root: string;
  files: number;
  symbols: number;
  changed: number;
  unchanged: number;
  removed: number;
  ms: number;
}

function hashOf(source: string): string {
  return createHash('sha256').update(source, 'utf8').digest('hex');
}

export async function indexRepo(
  root: string,
  store: IndexStore,
  excludeGlobs: string[] = [],
): Promise<IndexResult> {
  const started = performance.now();
  const absRoot = resolve(root);
  store.upsertRepo(absRoot);

  let files = 0;
  let changed = 0;
  let unchanged = 0;
  const seen = new Set<string>();

  for await (const f of scanRepo(absRoot, excludeGlobs)) {
    files++;
    seen.add(f.path);
    const hash = hashOf(f.source);
    const prev = store.fileHash(absRoot, f.path);
    if (prev === hash) {
      unchanged++;
      continue;
    }
    changed++;
    const lang = langForPath(f.path);
    const syms = lang ? extractSymbols(f.path, f.source, lang) : [];
    store.replaceSymbols(absRoot, f.path, syms);
    try {
      const st = await stat(join(absRoot, f.path));
      store.replaceFile(absRoot, f.path, st.mtimeMs, hash);
    } catch {
      store.replaceFile(absRoot, f.path, 0, hash);
    }
  }

  let removed = 0;
  for (const p of store.listFilePaths(absRoot)) {
    if (!seen.has(p)) {
      store.deleteFile(absRoot, p);
      removed++;
    }
  }

  return {
    root: absRoot,
    files,
    symbols: store.symbolCount(absRoot),
    changed,
    unchanged,
    removed,
    ms: Math.round(performance.now() - started),
  };
}

export function findSymbols(store: IndexStore, path: string): { root: string; symbols: Symbol[] } | null {
  const repos = store.listRepos();
  if (repos.length === 0) return null;

  const candidates = isAbsolute(path) ? [path] : repos.map((r) => join(r, path));
  for (const root of repos) {

    let rel = path;
    if (isAbsolute(path) && path.startsWith(root)) {
      rel = path.slice(root.length).replace(/^\/+/, '');
    }
    let syms = store.symbolsForPath(root, rel);
    if (syms.length === 0) {
      for (const cand of candidates) {
        syms = store.symbolsForPath(root, cand);
        if (syms.length > 0) break;
      }
    }
    if (syms.length > 0) return { root, symbols: syms };
  }
  return null;
}

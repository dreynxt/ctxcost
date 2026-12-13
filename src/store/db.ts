import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Symbol } from '../index/symbols.js';

export interface StoreDb {
  close(): void;
}

export interface IndexStore extends StoreDb {
  upsertRepo(root: string): void;
  replaceFile(root: string, relPath: string, mtimeMs: number, hash: string): void;
  fileHash(root: string, relPath: string): string | null;
  replaceSymbols(root: string, relPath: string, symbols: Symbol[]): void;
  symbolsForPath(root: string, path: string): Symbol[];
  allSymbols(root: string): Symbol[];
  symbolCount(root: string): number;
  listFilePaths(root: string): string[];
  deleteFile(root: string, relPath: string): void;
  edgesFor(root: string): { from: string; to: string }[];
  removeRepo(root: string): void;
  listRepos(): string[];
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS repos (
  root TEXT PRIMARY KEY,
  indexed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
  root TEXT NOT NULL,
  path TEXT NOT NULL,
  mtime INTEGER NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (root, path)
);
CREATE TABLE IF NOT EXISTS symbols (
  root TEXT NOT NULL,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  signature TEXT NOT NULL,
  ret TEXT NOT NULL,
  doc TEXT NOT NULL,
  kind TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  refs TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_symbols_path ON symbols(root, path);
CREATE TABLE IF NOT EXISTS edges (
  root TEXT NOT NULL,
  from_key TEXT NOT NULL,
  to_key TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_edges_root ON edges(root);
`;

export function openStore(dir: string, dbFile = 'index.db'): IndexStore {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, dbFile);
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.exec(SCHEMA);

  const insRepo = db.prepare('INSERT OR REPLACE INTO repos (root, indexed_at) VALUES (?, ?)');
  const insFile = db.prepare(
    'INSERT OR REPLACE INTO files (root, path, mtime, hash) VALUES (?, ?, ?, ?)',
  );
  const getFile = db.prepare('SELECT hash FROM files WHERE root = ? AND path = ?');
  const delSyms = db.prepare('DELETE FROM symbols WHERE root = ? AND path = ?');
  const insSym = db.prepare(
    'INSERT INTO symbols (root, path, name, signature, ret, doc, kind, start_line, end_line, refs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const selSymsPath = db.prepare('SELECT * FROM symbols WHERE root = ? AND path = ?');
  const selAllSyms = db.prepare('SELECT * FROM symbols WHERE root = ?');
  const delEdges = db.prepare('DELETE FROM edges WHERE root = ?');
  const insEdge = db.prepare('INSERT INTO edges (root, from_key, to_key) VALUES (?, ?, ?)');
  const delRepo = db.prepare('DELETE FROM repos WHERE root = ?');
  const delRepoFiles = db.prepare('DELETE FROM files WHERE root = ?');
  const delRepoSyms = db.prepare('DELETE FROM symbols WHERE root = ?');
  const countSyms = db.prepare('SELECT COUNT(*) AS n FROM symbols WHERE root = ?');
  const selFilePaths = db.prepare('SELECT DISTINCT path FROM files WHERE root = ?');
  const delFile = db.prepare('DELETE FROM files WHERE root = ? AND path = ?');

  function rowToSymbol(r: Record<string, unknown>): Symbol {
    return {
      path: String(r.path),
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
      name: String(r.name),
      signature: String(r.signature),
      ret: String(r.ret),
      doc: String(r.doc),
      kind: String(r.kind),
      refs: JSON.parse(String(r.refs)) as string[],
    };
  }

  return {
    close() {
      db.close();
    },
    upsertRepo(root: string) {
      insRepo.run(root, Date.now());
    },
    replaceFile(root: string, relPath: string, mtimeMs: number, hash: string) {
      insFile.run(root, relPath, mtimeMs, hash);
    },
    fileHash(root: string, relPath: string): string | null {
      const row = getFile.get(root, relPath) as { hash: string } | undefined;
      return row?.hash ?? null;
    },
    replaceSymbols(root: string, relPath: string, symbols: Symbol[]) {
      const tx = db.transaction(() => {
        delSyms.run(root, relPath);
        for (const s of symbols) {
          insSym.run(
            root, relPath, s.name, s.signature, s.ret, s.doc, s.kind,
            s.startLine, s.endLine, JSON.stringify(s.refs),
          );
        }
      });
      tx();
    },
    symbolsForPath(root: string, path: string): Symbol[] {

      const rows = db
        .prepare(
          `SELECT * FROM symbols WHERE root = ? AND (
             path = ? OR
             path LIKE ('%/' || ?) OR
             ? LIKE ('%/' || path) OR
             ? LIKE ('%' || path)
           )`,
        )
        .all(root, path, path, path, path) as Record<string, unknown>[];
      return rows.map(rowToSymbol);
    },
    allSymbols(root: string): Symbol[] {
      return (selAllSyms.all(root) as Record<string, unknown>[]).map(rowToSymbol);
    },
    symbolCount(root: string): number {
      const row = countSyms.get(root) as { n: number } | undefined;
      return row?.n ?? 0;
    },
    listFilePaths(root: string): string[] {
      const rows = selFilePaths.all(root) as { path: string }[];
      return rows.map((r) => r.path);
    },
    deleteFile(root: string, relPath: string) {
      delFile.run(root, relPath);
      delSyms.run(root, relPath);
    },
    edgesFor(root: string) {

      const symbols = this.allSymbols(root);
      const byName = new Map<string, Symbol[]>();
      for (const s of symbols) {
        const arr = byName.get(s.name) ?? [];
        arr.push(s);
        byName.set(s.name, arr);
      }
      const edges: { from: string; to: string }[] = [];
      for (const s of symbols) {
        const from = `${s.path}::${s.name}`;
        for (const ref of s.refs) {
          for (const t of byName.get(ref) ?? []) {
            if (t !== s) edges.push({ from, to: `${t.path}::${t.name}` });
          }
        }
      }
      return edges;
    },
    removeRepo(root: string) {
      delRepo.run(root);
      delRepoFiles.run(root);
      delRepoSyms.run(root);
      delEdges.run(root);
    },
    listRepos(): string[] {
      const rows = db.prepare('SELECT root FROM repos').all() as { root: string }[];
      return rows.map((r) => r.root);
    },
  };
}

export function defaultStorePath(dir: string): string {
  return join(dir, 'index.db');
}

export { dirname };

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export interface ReadRecord {
  hash: string;
  diskHash: string;
  turn: number;
}

export class SessionFileState {
  readonly reads = new Map<string, ReadRecord>();
  readonly compacted = new Set<string>();
  readonly seenReadPaths = new Set<string>();

  record(path: string, hash: string, diskHash: string, turn: number): void {
    this.reads.set(path, { hash, diskHash, turn });
  }

  lookup(path: string, hash: string, diskHash: string): ReadRecord | undefined {
    const r = this.reads.get(path);
    if (r && r.hash === hash && r.diskHash === diskHash) return r;
    return undefined;
  }
}

interface SessionEntry {
  state: SessionFileState;
  lastSeen: number;
}

const TTL_MS = 24 * 60 * 60 * 1000;
const sessions = new Map<string, SessionEntry>();

function purgeSessions(): void {
  const now = Date.now();
  for (const [id, e] of sessions) {
    if (now - e.lastSeen > TTL_MS) sessions.delete(id);
  }
}

export function fileStateOf(sessionId: string): SessionFileState {
  purgeSessions();
  let e = sessions.get(sessionId);
  if (!e) {
    e = { state: new SessionFileState(), lastSeen: Date.now() };
    sessions.set(sessionId, e);
  }
  e.lastSeen = Date.now();
  return e.state;
}

export function dropSession(sessionId: string): void {
  sessions.delete(sessionId);
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function diskHashOf(toolInput: unknown, projectRoot: string): string | null {
  if (typeof toolInput !== 'object' || toolInput === null) return null;
  const input = toolInput as Record<string, unknown>;
  const p = input.file_path ?? input.path ?? input.filePath;
  if (typeof p !== 'string' || p.length === 0) return null;
  try {
    const abs = isAbsolute(p) ? p : join(projectRoot, p);
    return sha256(readFileSync(abs, 'utf8'));
  } catch {
    return null;
  }
}

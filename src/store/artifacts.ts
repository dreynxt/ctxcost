import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TTL_MS = 24 * 60 * 60 * 1000;

export class ArtifactStore {
  private readonly dir: string;

  constructor(baseDir: string) {
    this.dir = join(baseDir, 'artifacts');
    mkdirSync(this.dir, { recursive: true });
  }

  private fileFor(hash: string): string {
    return join(this.dir, `${hash}.txt`);
  }

  put(path: string, hash: string, content: string): void {
    try {
      writeFileSync(this.fileFor(hash), JSON.stringify({ path, storedAt: Date.now(), content }));
    } catch {
    }
  }

  get(path: string, hash: string): string | null {
    try {
      const raw = readFileSync(this.fileFor(hash), 'utf8');
      const j = JSON.parse(raw) as { path?: string; storedAt?: number; content?: string };
      if (j.path !== path || typeof j.content !== 'string') return null;
      if (typeof j.storedAt === 'number' && Date.now() - j.storedAt > TTL_MS) return null;
      return j.content;
    } catch {
      return null;
    }
  }

  purge(): void {
    try {
      const now = Date.now();
      for (const f of readdirSync(this.dir)) {
        if (!f.endsWith('.txt')) continue;
        const full = join(this.dir, f);
        try {
          const st = statSync(full);
          if (now - st.mtimeMs > TTL_MS) rmSync(full, { force: true });
        } catch {
        }
      }
    } catch {
    }
  }

  static hashOf(content: string): string {
    return createHash('sha256').update(content, 'utf8').digest('hex');
  }
}

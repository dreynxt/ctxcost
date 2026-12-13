import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface RequestLogEntry {
  ts: string;
  session: string;
  project: string;
  turn: number;
  model: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  ms: number;
  applied: { name: string; savedTokens: number }[];
  violation: boolean;
  budgetMode?: string;
  refused?: string;
  violations?: string[];
}

export class JsonlLogger {
  private readonly file: string;

  constructor(
    logDir: string,
    private readonly onEntry?: (entry: RequestLogEntry) => void,
  ) {
    this.file = `${logDir}/requests.jsonl`;
    mkdirSync(dirname(this.file), { recursive: true });
  }

  get path(): string {
    return this.file;
  }

  log(entry: RequestLogEntry): void {
    try {
      appendFileSync(this.file, JSON.stringify(entry) + '\n');
    } catch {
    }
    try {
      this.onEntry?.(entry);
    } catch {
    }
  }
}

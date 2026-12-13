import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { AppConfig } from '../config.js';
import type { JsonlLogger, RequestLogEntry } from '../measure/logger.js';
import type { CircuitBreaker } from './breaker.js';
import { isValidRequest } from './invariants.js';
import { runPipeline, type PipelineResult } from './pipeline.js';
import type { PipelineContext, RequestBody, Usage } from '../types.js';
import type { IndexStore } from '../store/db.js';
import type { ArtifactStore } from '../store/artifacts.js';

const PIPELINE_BUDGET_MS = 400;
const BODY_LIMIT = 64 * 1024 * 1024;

export interface ProxyDeps {
  config: AppConfig;
  logger: JsonlLogger;
  breaker: CircuitBreaker;
  index?: IndexStore | null;
  artifacts?: ArtifactStore | null;
}

interface LogContext {
  session: string;
  project: string;
  turn: number;
  model: string;
  applied: { name: string; savedTokens: number }[];
  violation: boolean;
  budgetMode?: string;
}

class UsageTap {
  private buf = '';
  private raw = '';
  private isSSE = false;
  private event = '';
  usage: Usage | null = null;

  constructor(isSSE: boolean) {
    this.isSSE = isSSE;
  }

  feed(chunk: Buffer | string): void {
    const s = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (!this.isSSE) {
      this.raw += s;
      return;
    }
    this.buf += s;
    let idx: number;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 1);
      this.handleLine(line);
    }
  }

  finish(): Usage | null {
    if (!this.isSSE && this.raw) {
      try {
        const j = JSON.parse(this.raw) as { usage?: Usage };
        return j.usage ?? null;
      } catch {
        return null;
      }
    }
    return this.usage;
  }

  private handleLine(line: string): void {
    const l = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (l.startsWith('event:')) {
      this.event = l.slice(6).trim();
      return;
    }
    if (!l.startsWith('data:')) return;
    const data = l.slice(5).trim();
    if (data === '' || data === '[DONE]') return;
    let j: { type?: string; usage?: Usage; message?: { usage?: Usage }; delta?: { usage?: Usage } };
    try {
      j = JSON.parse(data);
    } catch {
      return;
    }
    const type = j.type ?? this.event;
    if (type === 'message_start' && j.message?.usage) {
      this.usage = { ...j.message.usage };
    } else if (type === 'message_delta') {
      const u = j.usage ?? j.delta?.usage;
      if (u) this.usage = { ...(this.usage ?? {}), ...u };
    }
  }
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > BODY_LIMIT) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, rej) => setTimeout(() => rej(new Error('pipeline timeout')), ms)),
  ]);
}

function sessionIdOf(body: RequestBody): string {
  const system = JSON.stringify(body.system ?? '');
  const first = body.messages?.[0];
  const seed = system + '|' + JSON.stringify(first?.content ?? '');
  return createHash('sha256').update(seed).digest('hex').slice(0, 16);
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b): b is Record<string, unknown> => typeof b === 'object' && b !== null)
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n');
}

export function createProxyServer(deps: ProxyDeps): http.Server {
  const { config, logger, breaker } = deps;
  const index = deps.index ?? null;
  const artifacts = deps.artifacts ?? null;
  const project = basename(process.cwd());
  const turns = new Map<string, number>();

  function nextTurn(session: string): number {
    const t = (turns.get(session) ?? 0) + 1;
    turns.set(session, t);
    return t;
  }

  function sendUpstream(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    raw: Buffer | null,
    logCtx: LogContext | null,
    started: number,
  ): void {
    const reqUrl = req.url ?? '/';
    const upstream = new URL(reqUrl, config.upstream);
    const isHttps = upstream.protocol === 'https:';
    const lib = isHttps ? https : http;

    const headers: Record<string, string | string[] | undefined> = { ...req.headers };
    delete headers['host'];
    delete headers['connection'];
    delete headers['content-length'];
    delete headers['accept-encoding'];
    if (raw !== null) headers['content-length'] = String(raw.length);

    const preq = lib.request(
      {
        hostname: upstream.hostname,
        port: upstream.port || (isHttps ? 443 : 80),
        path: upstream.pathname + upstream.search,
        method: req.method,
        headers,
        timeout: 300_000,
      },
      (pres) => {
        const isSSE = String(pres.headers['content-type'] ?? '').includes('text/event-stream');
        const tap = logCtx ? new UsageTap(isSSE) : null;
        const outHeaders = { ...pres.headers };
        delete outHeaders['connection'];
        delete outHeaders['keep-alive'];
        delete outHeaders['transfer-encoding'];
        res.writeHead(pres.statusCode ?? 502, outHeaders);

        pres.on('data', (c: Buffer) => {
          tap?.feed(c);
          res.write(c);
        });
        pres.on('end', () => {
          res.end();
          if (logCtx && tap) {
            const u = tap.finish();
            logger.log({
              ts: new Date().toISOString(),
              session: logCtx.session,
              project: logCtx.project,
              turn: logCtx.turn,
              model: logCtx.model,
              input: u?.input_tokens ?? 0,
              cacheRead: u?.cache_read_input_tokens ?? 0,
              cacheWrite: u?.cache_creation_input_tokens ?? 0,
              output: u?.output_tokens ?? 0,
              ms: Math.round(performance.now() - started),
              applied: logCtx.applied,
              violation: logCtx.violation,
              budgetMode: logCtx.budgetMode ?? 'normal',
            });
          }
        });
        pres.on('error', () => {
          res.destroy();
        });
      },
    );

    preq.on('timeout', () => {
      preq.destroy(new Error('upstream timeout'));
    });
    preq.on('error', (e) => {
      if (logCtx) breaker.recordFailure();
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { type: 'upstream_error', message: String(e) } }));
      } else {
        res.destroy();
      }
    });

    req.on('close', () => {
      if (!preq.destroyed && !res.writableEnded) preq.destroy();
    });

    if (raw !== null && raw.length > 0) preq.write(raw);
    preq.end();
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const started = performance.now();
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    const isMessages = req.method === 'POST' && pathname === '/v1/messages';

    let raw: Buffer;
    try {
      raw = await readBody(req);
    } catch {
      if (!res.headersSent) {
        res.writeHead(413, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { type: 'request_too_large' } }));
      }
      return;
    }

    if (!isMessages) {
      sendUpstream(req, res, raw.length ? raw : null, null, started);
      return;
    }

    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      sendUpstream(req, res, raw, null, started);
      return;
    }

    if (!isValidRequest(body).ok || config.bypass || breaker.isOpen()) {
      sendUpstream(req, res, raw, null, started);
      return;
    }

    const reqBody = body as RequestBody;
    const session = sessionIdOf(reqBody);
    const turn = nextTurn(session);
    const ctx: PipelineContext = {
      sessionId: session,
      project,
      turn,
      model: typeof reqBody.model === 'string' ? reqBody.model : 'unknown',
      config,
      shadow: config.shadow,
      index,
      artifacts,
      log: (entry) => logger.log(entry as unknown as RequestLogEntry),
    };

    let result: PipelineResult;
    try {
      result = await withTimeout(runPipeline(reqBody, ctx), PIPELINE_BUDGET_MS);
    } catch {
      breaker.recordFailure();
      sendUpstream(req, res, raw, null, started);
      return;
    }
    breaker.recordSuccess();

    if (result.refused) {
      logger.log({
        ts: new Date().toISOString(),
        session,
        project,
        turn,
        model: ctx.model,
        input: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        ms: Math.round(performance.now() - started),
        applied: [],
        violation: false,
        refused: result.refused,
        budgetMode: result.budgetMode ?? 'refus',
      } as unknown as RequestLogEntry);
      res.writeHead(413, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          error: { type: 'budget_exceeded', message: result.refused },
        }),
      );
      return;
    }

    const logCtx: LogContext = {
      session,
      project,
      turn,
      model: ctx.model,
      applied: result.applied,
      violation: result.violations.length > 0,
      budgetMode: result.budgetMode ?? 'normal',
    };

    if (result.violations.length > 0) {
      logger.log({
        ts: new Date().toISOString(),
        session,
        project,
        turn,
        model: ctx.model,
        input: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        ms: Math.round(performance.now() - started),
        applied: [],
        violation: true,
        violations: result.violations,
      } as unknown as RequestLogEntry);
      sendUpstream(req, res, raw, null, started);
      return;
    }

    const outBody = JSON.stringify(result.body);
    sendUpstream(req, res, Buffer.from(outBody, 'utf8'), logCtx, started);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {

      try {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { type: 'internal_error' } }));
        } else {
          res.destroy();
        }
      } catch {
      }
    });
  });

  return server;
}

export { textOf };

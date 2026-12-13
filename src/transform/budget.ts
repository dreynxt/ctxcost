import type { PipelineContext, RequestBody } from '../types.js';
import { estimateBodyTokens, isObj, toolResultText, READ_TOOL_NAMES, readPathOf, toolUsesById } from './util.js';
import { fileStateOf } from '../store/file-state.js';
import { findSymbols } from '../index/indexer.js';
import { rankSymbols } from '../index/rank.js';
import { skeletonOf } from '../index/skeleton.js';
import type { ContentBlock } from '../types.js';

export type BudgetMode = 'normal' | 'agressif' | 'refus';

export interface BudgetResult {
  body: RequestBody;
  mode: BudgetMode;
  estimatedTokens: number;
}

const AGGRESSIVE_RATIO = 0.8;
const REFUSE_RATIO = 1.0;
const AGGRESSIVE_KEEP_RESULTS = 10;
const TRUNC_CHARS = 2000;

async function countTokensUpstream(body: RequestBody, upstream: string): Promise<number | null> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return null;
  try {
    const res = await fetch(`${upstream}/v1/messages/count_tokens`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: body.model, messages: body.messages, system: body.system, tools: body.tools }),
      signal: AbortSignal.timeout(300),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { input_tokens?: number };
    return typeof j.input_tokens === 'number' ? j.input_tokens : null;
  } catch {
    return null;
  }
}

function truncateBlock(block: ContentBlock): ContentBlock {
  const text = toolResultText(block);
  if (text.length <= TRUNC_CHARS) return block;
  const cut = text.slice(0, TRUNC_CHARS);
  const clone = { ...block };
  clone.content = `${cut}\n[budget truncated]`;
  return clone;
}

function aggressiveReduce(body: RequestBody, ctx: PipelineContext): RequestBody {
  const messages = body.messages;
  if (!Array.isArray(messages)) return body;

  const uses = toolUsesById(body);
  const store = ctx.index;
  const task = '';

  const outMessages = messages.map((m) => ({
    ...m,
    ...(Array.isArray(m.content) ? { content: [...m.content] } : {}),
  }));

  for (const m of outMessages) {
    const c = m.content;
    if (!Array.isArray(c)) continue;
    for (let j = 0; j < c.length; j++) {
      const b = c[j];
      if (!isObj(b) || (b as ContentBlock).type !== 'tool_result') continue;
      const cb = b as ContentBlock;
      const use = uses.get(String(cb.tool_use_id ?? ''));
      if (!use || !READ_TOOL_NAMES.has(use.name)) continue;
      const path = readPathOf(use.input);
      if (!path || !store) continue;
      const content = toolResultText(cb);
      if (content.length < 4000) continue;
      const found = findSymbols(store, path);
      if (!found || found.symbols.length === 0) continue;
      const edges = store.edgesFor(found.root);
      const state = fileStateOf(ctx.sessionId);
      const recent = new Set<string>([path]);
      const ranked = rankSymbols(task, found.symbols, edges, recent);
      const skeleton = skeletonOf(ranked);
      if (!skeleton) continue;
      const n = content.split('\n').length;
      c[j] = {
        ...cb,
        content: `${skeleton}\n\nFull content available by re-reading ${path} (${n} lines).`,
      };
      state.compacted.add(path);
    }
  }

  interface Located { mi: number; bi: number; block: ContentBlock }
  const results: Located[] = [];
  for (let mi = 0; mi < outMessages.length; mi++) {
    const c = outMessages[mi]!.content;
    if (!Array.isArray(c)) continue;
    for (let bi = 0; bi < c.length; bi++) {
      const b = c[bi];
      if (isObj(b) && (b as ContentBlock).type === 'tool_result') {
        results.push({ mi, bi, block: b as ContentBlock });
      }
    }
  }
  const toTruncate = results.slice(0, Math.max(0, results.length - AGGRESSIVE_KEEP_RESULTS));
  for (const t of toTruncate) {
    const c = outMessages[t.mi]!.content;
    if (Array.isArray(c)) c[t.bi] = truncateBlock(t.block);
  }

  return { ...body, messages: outMessages };
}

export async function enforceBudget(
  body: RequestBody,
  ctx: PipelineContext,
  cap: number,
): Promise<BudgetResult> {
  let estimated = estimateBodyTokens(body);
  const counted = await countTokensUpstream(body, ctx.config.upstream);
  if (counted !== null) estimated = counted;

  if (estimated > cap * REFUSE_RATIO) {
    return { body, mode: 'refus', estimatedTokens: estimated };
  }
  if (estimated > cap * AGGRESSIVE_RATIO) {
    const reduced = aggressiveReduce(body, ctx);
    return { body: reduced, mode: 'agressif', estimatedTokens: estimated };
  }
  return { body, mode: 'normal', estimatedTokens: estimated };
}


import type { ContentBlock, PipelineContext, RequestBody } from '../types.js';
import { isObj } from './util.js';
import { DEMAND_NOTE_PREFIX } from './tools-prune.js';
import type { TransformOutput } from './tools-prune.js';

export const FLAG = 'normalizePrefix' as const;

const EPHEMERAL = { type: 'ephemeral' } as const;

function isNoteBlock(b: unknown): boolean {
  if (!isObj(b)) return false;
  const text = typeof b.text === 'string' ? b.text : '';
  return text.includes(DEMAND_NOTE_PREFIX) || text.startsWith('Note de session');
}

function stripCacheControl(v: unknown): unknown {
  if (Array.isArray(v)) {
    return v.map((b) => {
      if (!isObj(b)) return b;
      const { cache_control: _drop, ...rest } = b as Record<string, unknown>;
      return rest;
    });
  }
  return v;
}

function sortSystemBlocks(system: unknown): ContentBlock[] {
  let blocks: ContentBlock[];
  if (typeof system === 'string') {
    blocks = system.length > 0 ? [{ type: 'text', text: system }] : [];
  } else if (Array.isArray(system)) {
    blocks = system.filter(isObj) as ContentBlock[];
  } else {
    blocks = [];
  }
  const staticBlocks = blocks.filter((b) => !isNoteBlock(b));
  const noteBlocks = blocks.filter(isNoteBlock);
  staticBlocks.sort((a, b2) => {
    const ka = `${a.type ?? ''}${JSON.stringify(a)}`;
    const kb = `${b2.type ?? ''}${JSON.stringify(b2)}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return [...staticBlocks, ...noteBlocks];
}

function normalizeSystem(system: unknown): ContentBlock[] | undefined {
  const blocks = sortSystemBlocks(system);
  return blocks.length > 0 ? blocks : undefined;
}

export function apply(body: RequestBody, _ctx: PipelineContext): TransformOutput {
  const out: RequestBody = { ...body };
  let changed = false;

  const sysBlocks = normalizeSystem(body.system);
  if (sysBlocks) {
    out.system = sysBlocks.map((b) => {
      const { cache_control: _d, ...rest } = b as Record<string, unknown>;
      return rest as ContentBlock;
    });
    changed = true;
  } else if (body.system !== undefined) {
    delete out.system;
    changed = true;
  }

  if (Array.isArray(body.tools)) {
    const sorted = [...body.tools].sort((a, b2) => {
      const an = typeof a.name === 'string' ? a.name : '';
      const bn = typeof b2.name === 'string' ? b2.name : '';
      return an < bn ? -1 : an > bn ? 1 : 0;
    });
    out.tools = sorted.map((t) => {
      const { cache_control: _d, ...rest } = t as Record<string, unknown>;
      return rest;
    });
    changed = true;
  }

  if (Array.isArray(body.messages)) {
    const msgs = body.messages.map((m) => ({
      ...m,
      ...(Array.isArray(m.content)
        ? {
            content: m.content.map((b) => {
              if (!isObj(b)) return b;
              const { cache_control: _d, ...rest } = b as Record<string, unknown>;
              return rest;
            }),
          }
        : {}),
    }));
    out.messages = msgs;
    changed = true;
  }

  if (!changed) return { body, savedTokens: 0 };

  const tools = out.tools;
  if (Array.isArray(tools) && tools.length > 0) {
    const last = tools[tools.length - 1] as Record<string, unknown>;
    last.cache_control = { ...EPHEMERAL };
  } else if (Array.isArray(out.system) && out.system.length > 0) {
    const last = out.system[out.system.length - 1] as Record<string, unknown>;
    last.cache_control = { ...EPHEMERAL };
  }

  const messages = out.messages;
  if (Array.isArray(messages) && messages.length > 0) {
    const lastMsg = messages[messages.length - 1]!;
    const c = lastMsg.content;
    if (typeof c === 'string') {
      lastMsg.content = [{ type: 'text', text: c, cache_control: { ...EPHEMERAL } }];
    } else if (Array.isArray(c) && c.length > 0) {
      const lastBlock = c[c.length - 1];
      if (isObj(lastBlock)) {
        (lastBlock as Record<string, unknown>).cache_control = { ...EPHEMERAL };
      } else {
        c.push({ type: 'text', text: '', cache_control: { ...EPHEMERAL } });
      }
    } else if (Array.isArray(c) && c.length === 0) {
      lastMsg.content = [{ type: 'text', text: '', cache_control: { ...EPHEMERAL } }];
    } else {
      lastMsg.content = [{ type: 'text', text: '', cache_control: { ...EPHEMERAL } }];
    }
  }

  return { body: out, savedTokens: 0 };
}

export function isIdempotent(body: RequestBody): boolean {
  const once = apply(body, {} as PipelineContext).body;
  const twice = apply(once, {} as PipelineContext).body;
  return JSON.stringify(once) === JSON.stringify(twice);
}

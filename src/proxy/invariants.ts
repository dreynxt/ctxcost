import type { ContentBlock, Message, RequestBody } from '../types.js';

export interface RequestCheck {
  ok: boolean;
  reason?: string;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function blocksOf(message: Message): ContentBlock[] {
  const c = message.content;
  if (typeof c === 'string' || c === undefined) return [];
  if (!Array.isArray(c)) return [];
  return c.filter(isObj) as ContentBlock[];
}

export function isValidRequest(body: unknown): RequestCheck {
  if (!isObj(body)) return { ok: false, reason: 'body is not an object' };
  if (typeof body.model !== 'string' || body.model.length === 0) {
    return { ok: false, reason: 'missing model string' };
  }
  if (!Array.isArray(body.messages)) {
    return { ok: false, reason: 'missing messages array' };
  }
  for (let i = 0; i < body.messages.length; i++) {
    const m = body.messages[i] as unknown;
    if (!isObj(m)) return { ok: false, reason: `messages[${i}] is not an object` };
    const msg = m as Message;
    if (typeof msg.role !== 'string') {
      return { ok: false, reason: `messages[${i}] missing role` };
    }
    const c = msg.content;
    if (c !== undefined && typeof c !== 'string' && !Array.isArray(c)) {
      return { ok: false, reason: `messages[${i}].content has invalid type` };
    }
    if (Array.isArray(c)) {
      for (let j = 0; j < c.length; j++) {
        const b = c[j] as unknown;
        if (!isObj(b)) return { ok: false, reason: `messages[${i}].content[${j}] is not an object` };
        const block = b as ContentBlock;
        if (typeof block.type !== 'string' || block.type.length === 0) {
          return { ok: false, reason: `messages[${i}].content[${j}] missing type` };
        }
        if (block.type === 'tool_use' && (typeof block.id !== 'string' || block.id.length === 0)) {
          return { ok: false, reason: `tool_use without id at messages[${i}].content[${j}]` };
        }
        if (block.type === 'tool_result' && (typeof block.tool_use_id !== 'string' || block.tool_use_id.length === 0)) {
          return { ok: false, reason: `tool_result without tool_use_id at messages[${i}].content[${j}]` };
        }
      }
    }
  }
  return { ok: true };
}

function eachBlock(body: unknown, fn: (block: ContentBlock) => void): void {
  if (!isObj(body)) return;
  const messages = body.messages;
  if (!Array.isArray(messages)) return;
  for (const m of messages) {
    if (!isObj(m)) continue;
    const content = (m as Message).content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (isObj(b)) fn(b as ContentBlock);
    }
  }
}

function collectIds(body: unknown, type: 'tool_use' | 'tool_result', idKey: 'id' | 'tool_use_id'): Set<string> {
  const ids = new Set<string>();
  eachBlock(body, (b) => {
    if (b.type === type && typeof b[idKey] === 'string') ids.add(b[idKey] as string);
  });
  return ids;
}

function imageFingerprints(body: unknown): string[] {
  const fps: string[] = [];
  eachBlock(body, (b) => {
    if (b.type === 'image') fps.push(JSON.stringify(b));
  });
  return fps.sort();
}

export function checkPreservation(before: unknown, after: unknown): string[] {
  const violations: string[] = [];

  for (const id of collectIds(before, 'tool_use', 'id')) {
    if (!collectIds(after, 'tool_use', 'id').has(id)) {
      violations.push(`tool_use.id lost: ${id}`);
    }
  }
  for (const id of collectIds(before, 'tool_result', 'tool_use_id')) {
    if (!collectIds(after, 'tool_result', 'tool_use_id').has(id)) {
      violations.push(`tool_result.tool_use_id lost: ${id}`);
    }
  }

  const beforeImgs = imageFingerprints(before);
  const afterImgs = imageFingerprints(after);
  if (beforeImgs.length !== afterImgs.length || beforeImgs.some((f, i) => f !== afterImgs[i])) {
    violations.push('image blocks modified or lost');
  }

  if (isObj(before) && isObj(after)) {
    const b = before as RequestBody;
    const a = after as RequestBody;
    if (JSON.stringify(b.max_tokens) !== JSON.stringify(a.max_tokens)) {
      violations.push('max_tokens changed');
    }
    if (JSON.stringify(b.stream) !== JSON.stringify(a.stream)) {
      violations.push('stream changed');
    }
  }

  return violations;
}

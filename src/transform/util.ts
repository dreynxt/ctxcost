import type { ContentBlock, Message, RequestBody } from '../types.js';

export function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function contentBlocks(message: Message): ContentBlock[] {
  const c = message.content;
  if (!Array.isArray(c)) return [];
  return c.filter(isObj) as ContentBlock[];
}

export function* allBlocks(body: RequestBody): Generator<{ messageIndex: number; blockIndex: number; block: ContentBlock }> {
  const messages = body.messages;
  if (!Array.isArray(messages)) return;
  for (let i = 0; i < messages.length; i++) {
    const blocks = contentBlocks(messages[i]!);
    for (let j = 0; j < blocks.length; j++) {
      yield { messageIndex: i, blockIndex: j, block: blocks[j]! };
    }
  }
}

export function systemText(system: unknown): string {
  if (typeof system === 'string') return system;
  if (Array.isArray(system)) {
    return system
      .filter(isObj)
      .map((b) => (typeof b.text === 'string' ? b.text : ''))
      .join('\n');
  }
  return '';
}

export function toolResultText(block: ContentBlock): string {
  const c = block.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .filter(isObj)
      .map((b) => (typeof b.text === 'string' ? b.text : ''))
      .join('\n');
  }
  return '';
}

export function setToolResultText(block: ContentBlock, text: string): void {
  const c = block.content;
  if (typeof c === 'string') {
    block.content = text;
    return;
  }
  if (Array.isArray(c)) {

    block.content = [{ type: 'text', text }];
    return;
  }
  block.content = text;
}

export const READ_TOOL_NAMES = new Set(['Read', 'read_file', 'cat', 'read', 'view_file', 'open_file']);

export interface ToolUseInfo {
  name: string;
  input: unknown;
}

export function toolUsesById(body: RequestBody): Map<string, ToolUseInfo> {
  const map = new Map<string, ToolUseInfo>();
  for (const { block } of allBlocks(body)) {
    if (block.type === 'tool_use' && typeof block.id === 'string') {
      map.set(block.id, {
        name: typeof block.name === 'string' ? block.name : '',
        input: block.input,
      });
    }
  }
  return map;
}

export function readPathOf(input: unknown): string | null {
  if (typeof input !== 'object' || input === null) return null;
  const i = input as Record<string, unknown>;
  const p = i.file_path ?? i.path ?? i.filePath;
  return typeof p === 'string' && p.length > 0 ? p : null;
}

export function lastUserText(body: RequestBody): string {
  const messages = body.messages;
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== 'user') continue;
    const c = m.content;
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) {
      const text = c
        .filter(isObj)
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text as string)
        .join('\n');
      if (text) return text;
    }
  }
  return '';
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

export function estimateBodyTokens(body: RequestBody): number {
  const chars =
    JSON.stringify(body.system ?? '').length +
    JSON.stringify(body.tools ?? '').length +
    JSON.stringify(body.messages ?? '').length;
  return estimateTokens('x'.repeat(chars));
}

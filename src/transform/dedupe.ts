import type { ContentBlock, PipelineContext, RequestBody } from '../types.js';
import { allBlocks, estimateTokens, isObj, toolResultText } from './util.js';
import { fileStateOf, sha256, diskHashOf, type SessionFileState } from '../store/file-state.js';
import type { TransformOutput } from './tools-prune.js';

export const FLAG = 'dedupeReads' as const;

const READ_TOOL_NAMES = new Set(['Read', 'read_file', 'cat', 'read', 'view_file', 'open_file']);

interface ToolUseInfo {
  name: string;
  input: unknown;
}

function toolUsesById(body: RequestBody): Map<string, ToolUseInfo> {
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

function readPathOf(input: unknown): string | null {
  if (typeof input !== 'object' || input === null) return null;
  const i = input as Record<string, unknown>;
  const p = i.file_path ?? i.path ?? i.filePath;
  return typeof p === 'string' && p.length > 0 ? p : null;
}

export function apply(body: RequestBody, ctx: PipelineContext): TransformOutput {
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    return { body, savedTokens: 0 };
  }

  const state: SessionFileState = fileStateOf(ctx.sessionId);
  const uses = toolUsesById(body);

  let lastResult: ContentBlock | null = null;
  for (const { block } of allBlocks(body)) {
    if (block.type === 'tool_result') lastResult = block;
  }

  const outMessages = messages.map((m) => ({
    ...m,
    ...(Array.isArray(m.content) ? { content: [...m.content] } : {}),
  }));
  const out: RequestBody = { ...body, messages: outMessages };

  let savedChars = 0;
  let changed = false;

  for (let i = 0; i < messages.length; i++) {
    const srcContent = messages[i]!.content;
    const dstContent = outMessages[i]!.content;
    if (!Array.isArray(srcContent) || !Array.isArray(dstContent)) continue;

    for (let j = 0; j < srcContent.length; j++) {
      const block = srcContent[j];
      if (!isObj(block) || block.type !== 'tool_result') continue;
      const cb = block as ContentBlock;
      if (cb === lastResult) continue;
      const useId = cb.tool_use_id;
      if (typeof useId !== 'string') continue;
      const use = uses.get(useId);
      if (!use || !READ_TOOL_NAMES.has(use.name)) continue;

      const path = readPathOf(use.input);
      if (!path) continue;
      const content = toolResultText(cb);
      if (content.length === 0) continue;

      const diskHash = diskHashOf(use.input, process.cwd());
      if (diskHash === null) continue;

      const hash = sha256(path + '\0' + content);
      const prev = state.lookup(path, hash, diskHash);

      if (prev) {
        const marker = `[[unchanged: ${path}, see turn ${prev.turn}]]`;
        dstContent[j] = { ...cb, content: marker };
        savedChars += content.length - marker.length;
        changed = true;
      } else {
        state.record(path, hash, diskHash, ctx.turn);
      }
    }
  }

  if (!changed) return { body, savedTokens: 0 };
  return { body: out, savedTokens: estimateTokens('x'.repeat(Math.max(0, savedChars))) };
}

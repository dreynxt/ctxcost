import type { ContentBlock, PipelineContext, RequestBody } from '../types.js';
import {
  allBlocks,
  estimateTokens,
  isObj,
  lastUserText,
  READ_TOOL_NAMES,
  readPathOf,
  toolResultText,
  toolUsesById,
} from './util.js';
import { fileStateOf, sha256 } from '../store/file-state.js';
import { findSymbols } from '../index/indexer.js';
import { rankSymbols } from '../index/rank.js';
import { skeletonOf } from '../index/skeleton.js';
import type { TransformOutput } from './tools-prune.js';

export const FLAG = 'compactReads' as const;

const MIN_CONTENT_CHARS = 80_000;
const MIN_LINES = 2500;
const SKELETON_BUDGET = 1500;

function recentReadPaths(body: RequestBody): Set<string> {
  const paths = new Set<string>();
  const messages = body.messages;
  if (!Array.isArray(messages)) return paths;
  const start = Math.max(0, messages.length - 3);
  const uses = toolUsesById(body);
  for (let i = start; i < messages.length; i++) {
    const c = messages[i]!.content;
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (isObj(b) && (b as ContentBlock).type === 'tool_result') {
        const use = uses.get(String((b as ContentBlock).tool_use_id ?? ''));
        if (use) {
          const p = readPathOf(use.input);
          if (p) paths.add(p);
        }
      }
    }
  }
  return paths;
}

export function apply(body: RequestBody, ctx: PipelineContext): TransformOutput {
  const messages = body.messages;
  const store = ctx.index;
  const artifacts = ctx.artifacts;
  if (!Array.isArray(messages) || messages.length === 0 || !store || !artifacts) {
    return { body, savedTokens: 0 };
  }

  const state = fileStateOf(ctx.sessionId);
  const uses = toolUsesById(body);
  const task = lastUserText(body);
  const recentPaths = recentReadPaths(body);

  const outMessages = messages.map((m) => ({
    ...m,
    ...(Array.isArray(m.content) ? { content: [...m.content] } : {}),
  }));

  let saved = 0;
  let changed = false;

  for (let i = 0; i < messages.length; i++) {
    const srcContent = messages[i]!.content;
    const dstContent = outMessages[i]!.content;
    if (!Array.isArray(srcContent) || !Array.isArray(dstContent)) continue;

    for (let j = 0; j < srcContent.length; j++) {
      const block = srcContent[j];
      if (!isObj(block) || (block as ContentBlock).type !== 'tool_result') continue;
      const cb = block as ContentBlock;
      const useId = cb.tool_use_id;
      if (typeof useId !== 'string') continue;
      const use = uses.get(useId);
      if (!use || !READ_TOOL_NAMES.has(use.name)) continue;
      const path = readPathOf(use.input);
      if (!path) continue;

      if (state.compacted.has(path)) {
        state.seenReadPaths.add(path);
        continue;
      }
      if (state.seenReadPaths.has(path)) continue;

      const content = toolResultText(cb);
      const lineCount = content.split('\n').length;
      if (content.length <= MIN_CONTENT_CHARS || lineCount < MIN_LINES) {
        state.seenReadPaths.add(path);
        continue;
      }

      const found = findSymbols(store, path);
      if (!found || found.symbols.length === 0) {
        state.seenReadPaths.add(path);
        continue;
      }

      const edges = store.edgesFor(found.root);
      const ranked = rankSymbols(task, found.symbols, edges, recentPaths);
      const skeleton = skeletonOf(ranked);
      if (!skeleton || estimateTokens(skeleton) > SKELETON_BUDGET * 2) {
        state.seenReadPaths.add(path);
        continue;
      }

      artifacts.put(path, sha256(content), content);
      const n = lineCount;
      const replacement =
        `${skeleton}\n\n` +
        `Full content available by re-reading ${path} (${n} lines).`;

      dstContent[j] = { ...cb, content: replacement };
      state.compacted.add(path);
      state.seenReadPaths.add(path);
      saved += Math.max(0, estimateTokens(content) - estimateTokens(replacement));
      changed = true;
    }
  }

  if (!changed) return { body, savedTokens: 0 };
  return { body: { ...body, messages: outMessages }, savedTokens: saved };
}


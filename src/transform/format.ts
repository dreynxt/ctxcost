import type { ContentBlock, PipelineContext, RequestBody } from '../types.js';
import { isObj } from './util.js';
import type { TransformOutput } from './tools-prune.js';

export const FLAG = 'enforceFormat' as const;

export const FORMAT_NOTE =
  'Edit format: unified patch only, never rewrite whole files, 400 lines maximum per patch.';

const EDIT_TOOL_RE = /edit|write|create|str_replace|multiedit|notebook|insert|save/i;
const PATCH_TOOL_RE = /patch|apply_diff|applydiff/i;

function shouldApplyFormat(body: RequestBody): boolean {
  if (!Array.isArray(body.tools) || body.tools.length === 0) return true;
  const names = body.tools
    .map((t) => (isObj(t) && typeof t.name === 'string' ? t.name.toLowerCase() : ''))
    .join(' ');
  if (PATCH_TOOL_RE.test(names)) return true;
  return !EDIT_TOOL_RE.test(names);
}

export function apply(body: RequestBody, _ctx: PipelineContext): TransformOutput {
  const messages = body.messages;
  if (!shouldApplyFormat(body) || !Array.isArray(messages) || messages.length === 0) {
    return { body, savedTokens: 0 };
  }

  let idx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === 'user') {
      idx = i;
      break;
    }
  }
  if (idx < 0) idx = messages.length - 1;

  const msg = messages[idx]!;
  const content = msg.content;

  const existing =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .filter(isObj)
            .map((b) => (typeof b.text === 'string' ? b.text : ''))
            .join('\n')
        : '';
  if (existing.includes(FORMAT_NOTE)) {
    return { body, savedTokens: 0 };
  }

  const outMessages = messages.map((m, i) => ({ ...m }));
  const target = outMessages[idx]!;

  if (typeof target.content === 'string') {
    target.content = target.content.length > 0 ? `${target.content}\n\n${FORMAT_NOTE}` : FORMAT_NOTE;
  } else if (Array.isArray(target.content)) {
    const blocks = [...target.content];
    const last = blocks.length > 0 ? blocks[blocks.length - 1] : undefined;
    if (last && isObj(last) && last.type === 'text' && typeof last.text === 'string') {
      blocks[blocks.length - 1] = { ...(last as ContentBlock), text: `${(last as ContentBlock).text}\n\n${FORMAT_NOTE}` };
    } else {
      blocks.push({ type: 'text', text: FORMAT_NOTE });
    }
    target.content = blocks;
  } else {
    target.content = [{ type: 'text', text: FORMAT_NOTE }];
  }

  return { body: { ...body, messages: outMessages }, savedTokens: 0 };
}

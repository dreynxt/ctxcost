import type { ContentBlock, PipelineContext, RequestBody } from '../types.js';
import { allBlocks, estimateTokens, setToolResultText, toolResultText, toolUsesById, READ_TOOL_NAMES } from './util.js';
import type { TransformOutput } from './tools-prune.js';

export const FLAG = 'compressOutputs' as const;

const TRUNC_MARK = '[truncated]';
const MIN_LINES = 5;
const DEFAULT_MAX_CHARS = 4000;
const GREP_MIN_LINES = 60;
const GREP_HEAD = 40;
const GREP_TAIL = 20;
const DEFAULT_HEAD_LINES = 60;
const DEFAULT_TAIL_LINES = 20;

const TESTS_RE = /(^|\n)\s*(FAIL|ERROR|✗|✘|AssertionError)/;
const COMPILE_RE = /\berror(\[E\d+\])?:/;

export interface CompressResult {
  block: ContentBlock;
  saved: number;
  changed: boolean;
}

function lines(text: string): string[] {
  return text.split('\n');
}

function joinLines(ls: string[]): string {
  return ls.join('\n');
}

function headTail(ls: string[], head: number, tail: number): string {
  if (ls.length <= head + tail + 1) return joinLines(ls);
  const kept = [...ls.slice(0, head), `[+${ls.length - head - tail} lines] ${TRUNC_MARK}`, ...ls.slice(-tail)];
  return joinLines(kept);
}

function compressTests(text: string): string | null {
  const ls = lines(text);
  if (ls.length < MIN_LINES * 2) return null;
  const keep = new Set<number>();
  const failIdx: number[] = [];
  for (let i = 0; i < ls.length; i++) {
    if (TESTS_RE.test(ls[i]!)) {
      failIdx.push(i);
      keep.add(i);
    }
  }
  if (failIdx.length === 0) return null;

  const seenTraces = new Set<number>();
  for (const i of failIdx) {
    for (let j = i + 1; j < Math.min(i + 15, ls.length); j++) {
      const l = ls[j]!;
      if (/^\s{2,}\S/.test(l) && !TESTS_RE.test(l)) {
        const sig = l.trim().slice(0, 80);
        if (!seenTraces.has(hashStr(sig))) {
          seenTraces.add(hashStr(sig));
          keep.add(j);
        }
        break;
      }
      if (TESTS_RE.test(l)) break;
    }
  }

  for (let i = ls.length - 1; i >= 0; i--) {
    if (/\d+ (tests?|specs?)|Tests?:|pass|fail|✗|✘/i.test(ls[i]!) && ls[i]!.trim().length > 0) {
      keep.add(i);
      break;
    }
  }
  keep.add(0);
  keep.add(ls.length - 1);
  const out = [...keep].sort((a, b) => a - b).map((i) => ls[i]!);
  const result = joinLines(out);
  return result === text ? null : `${result}\n${TRUNC_MARK}`;
}

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

function compressCompile(text: string): string | null {
  const ls = lines(text);
  if (ls.length < MIN_LINES * 2) return null;
  if (!COMPILE_RE.test(text)) return null;
  const byFile = new Map<string, { kept: number; lines: string[] }>();
  const keptIdx = new Set<number>();
  const seenSig = new Set<string>();
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i]!;
    const m = l.match(/([\w./-]+\.(?:swift|kt|ts|tsx|js|jsx|java|go|rs|py|c|cpp|h))(:\d+){0,2}.*error(\[E\d+\])?:\s*(.*)/);
    if (m) {
      const file = m[1]!;
      const code = m[3] ?? '';
      const sig = `${file}|${code}|${m[4]!.trim().slice(0, 60)}`;
      const entry = byFile.get(file) ?? { kept: 0, lines: [] };
      if (entry.kept < 3 && !seenSig.has(sig)) {
        seenSig.add(sig);
        entry.kept++;
        entry.lines.push(l.trim());
        keptIdx.add(i);
      }
      byFile.set(file, entry);
    }
  }
  if (keptIdx.size === 0) return null;
  const out = [...keptIdx].sort((a, b) => a - b).map((i) => ls[i]!);
  return `${joinLines(out)}\n${TRUNC_MARK}`;
}

function compressList(text: string): string | null {
  const ls = lines(text);
  if (ls.length < GREP_MIN_LINES) return null;
  const listy = ls.filter((l) => l.includes(':') || l.trimStart().startsWith('-')).length;
  if (listy < GREP_MIN_LINES * 0.8) return null;
  return headTail(ls, GREP_HEAD, GREP_TAIL);
}

function compressDefault(text: string): string | null {
  if (text.length <= DEFAULT_MAX_CHARS) return null;
  const ls = lines(text);
  if (ls.length <= DEFAULT_HEAD_LINES + DEFAULT_TAIL_LINES + 2) {
    return text.slice(0, DEFAULT_MAX_CHARS) + `\n${TRUNC_MARK}`;
  }
  return headTail(ls, DEFAULT_HEAD_LINES, DEFAULT_TAIL_LINES);
}

export function compressToolResult(block: ContentBlock): CompressResult {
  const text = toolResultText(block);
  if (text.length === 0 || text.includes(TRUNC_MARK)) {
    return { block, saved: 0, changed: false };
  }

  let out: string | null = null;
  if (TESTS_RE.test(text)) out = compressTests(text);
  if (out === null && COMPILE_RE.test(text)) out = compressCompile(text);
  if (out === null) out = compressList(text);
  if (out === null) out = compressDefault(text);
  if (out === null || out === text) {
    return { block, saved: 0, changed: false };
  }

  const outLines = lines(out).filter((l) => l !== TRUNC_MARK);
  if (outLines.length < MIN_LINES) {
    return { block, saved: 0, changed: false };
  }

  const clone: ContentBlock = { ...block };
  setToolResultText(clone, out);
  const saved = Math.max(0, estimateTokens(text) - estimateTokens(out));
  return { block: clone, saved, changed: true };
}

export function apply(body: RequestBody, _ctx: PipelineContext): TransformOutput {
  const messages = body.messages;
  if (!Array.isArray(messages)) return { body, savedTokens: 0 };

  const outMessages = messages.map((m) => ({
    ...m,
    ...(Array.isArray(m.content) ? { content: [...m.content] } : {}),
  }));

  let saved = 0;
  let changed = false;

  const uses = toolUsesById(body);
  for (const { block: srcBlock } of allBlocks(body)) {
    if (srcBlock.type !== 'tool_result') continue;

    const useId = srcBlock.tool_use_id;
    const use = typeof useId === 'string' ? uses.get(useId) : undefined;
    if (use && READ_TOOL_NAMES.has(use.name)) continue;
    const res = compressToolResult(srcBlock);
    if (!res.changed) continue;

    for (const m of outMessages) {
      const c = m.content;
      if (!Array.isArray(c)) continue;
      const idx = c.indexOf(srcBlock);
      if (idx >= 0) {
        c[idx] = res.block;
        saved += res.saved;
        changed = true;
        break;
      }
    }
  }

  if (!changed) return { body, savedTokens: 0 };
  return { body: { ...body, messages: outMessages }, savedTokens: saved };
}


import type { ContentBlock, Message, PipelineContext, RequestBody, Tool } from '../types.js';
import { contentBlocks, estimateTokens, isObj, systemText } from './util.js';

export const FLAG = 'pruneTools' as const;

export interface TransformOutput {
  body: RequestBody;
  savedTokens: number;
}

export const DEMAND_NOTE_PREFIX = 'Tools available on demand:';
const MIN_TOOLS = 8;
const RECENT_MESSAGES = 3;

const sessionAllowlists = new Map<string, Set<string>>();

export function setSessionAllowlist(sessionId: string, names: string[]): void {
  sessionAllowlists.set(sessionId, new Set(names));
}

function allowlistOf(sessionId: string): Set<string> {
  return sessionAllowlists.get(sessionId) ?? new Set();
}

function toolName(t: Tool): string {
  return typeof t.name === 'string' ? t.name : '';
}

function recentlyUsedTools(messages: Message[] | undefined): Set<string> {
  const used = new Set<string>();
  if (!Array.isArray(messages)) return used;
  const start = Math.max(0, messages.length - RECENT_MESSAGES);
  for (let i = start; i < messages.length; i++) {
    for (const b of contentBlocks(messages[i]!)) {
      if (b.type === 'tool_use' && typeof b.name === 'string') used.add(b.name);
    }
  }
  return used;
}

function namesInSessionNote(system: unknown, known: Set<string>): Set<string> {
  const found = new Set<string>();
  const text = systemText(system);
  for (const name of known) {
    if (name && new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text)) {
      found.add(name);
    }
  }
  return found;
}

function appendToSystem(body: RequestBody, note: string): void {
  const sys = body.system;
  const block: ContentBlock = { type: 'text', text: `\n\n${note}` };
  if (Array.isArray(sys)) {
    const last = sys.length > 0 ? (sys[sys.length - 1] as Record<string, unknown>) : undefined;
    if (last && last.type === 'text' && typeof last.text === 'string') {
      last.text += `\n\n${note}`;
      return;
    }
    sys.push(block);
    return;
  }
  if (typeof sys === 'string' && sys.length > 0) {
    body.system = [{ type: 'text', text: sys }, block];
    return;
  }
  body.system = [block];
}

export function apply(body: RequestBody, ctx: PipelineContext): TransformOutput {
  const tools = body.tools;
  if (!Array.isArray(tools) || tools.length <= MIN_TOOLS) {
    return { body, savedTokens: 0 };
  }

  const known = new Set(tools.map(toolName).filter((n) => n.length > 0));
  const keep = new Set<string>([
    ...recentlyUsedTools(body.messages),
    ...allowlistOf(ctx.sessionId),
    ...namesInSessionNote(body.system, known),
  ]);

  const kept: Tool[] = [];
  const dropped: string[] = [];
  for (const t of tools) {
    const name = toolName(t);
    if (name && keep.has(name)) kept.push(t);
    else dropped.push(name);
  }

  if (kept.length < MIN_TOOLS && kept.length < tools.length) {
    for (const t of tools) {
      if (kept.length >= MIN_TOOLS) break;
      if (!kept.includes(t)) kept.push(t);
    }
  }

  const keptNames = new Set(kept.map(toolName));
  const actuallyDropped = dropped.filter((n) => !keptNames.has(n));

  if (actuallyDropped.length === 0 || kept.length === tools.length) {
    return { body, savedTokens: 0 };
  }

  const out: RequestBody = { ...body, tools: kept };
  if (actuallyDropped.length > 0) {
    appendToSystem(out, `${DEMAND_NOTE_PREFIX} ${actuallyDropped.join(', ')}`);
  }

  const keptSet = new Set(kept);
  const savedChars = tools
    .filter((t) => !keptSet.has(t))
    .reduce((acc, t) => acc + JSON.stringify(t).length, 0);

  return { body: out, savedTokens: estimateTokens('x'.repeat(savedChars)) };
}

export function isObjTool(v: unknown): v is Tool {
  return isObj(v);
}

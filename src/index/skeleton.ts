import type { Symbol } from './symbols.js';
import { estimateTokens } from '../transform/util.js';

export const SKELETON_TOKEN_BUDGET = 1500;

const BUDGET_CHARS = SKELETON_TOKEN_BUDGET * 3.5;

function paramsOf(signature: string): string {
  const open = signature.indexOf('(');
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < signature.length; i++) {
    const c = signature[i]!;
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return signature.slice(open + 1, i);
    }
  }
  return signature.slice(open + 1);
}

export function skeletonOf(symbols: Symbol[]): string {
  const lines: string[] = [];
  let currentPath: string | null = null;
  for (const s of symbols) {
    if (s.path !== currentPath) {
      currentPath = s.path;
      lines.push(`// ${s.path}`);
    }
    const params = paramsOf(s.signature);
    const ret = s.ret ? `: ${s.ret}` : '';
    const doc = s.doc ? `  // ${s.doc}` : '';
    lines.push(`${s.name}(${params})${ret}${doc}`);
  }
  let out = lines.join('\n');
  if (estimateTokens(out) > SKELETON_TOKEN_BUDGET) {

    const kept: string[] = [];
    let chars = 0;
    for (const l of lines) {
      if (chars + l.length > BUDGET_CHARS && !l.startsWith('// ')) break;
      kept.push(l);
      chars += l.length + 1;
    }
    out = kept.join('\n');
  }
  return out;
}

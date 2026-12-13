import { checkPreservation } from './invariants.js';
import { apply as pruneTools } from '../transform/tools-prune.js';
import { apply as dedupeReads } from '../transform/dedupe.js';
import { apply as compressOutputs } from '../transform/compress.js';
import { apply as compactReads } from '../transform/compact.js';
import { apply as normalizePrefix } from '../transform/prefix.js';
import { apply as enforceFormat } from '../transform/format.js';
import { enforceBudget } from '../transform/budget.js';
import type { PipelineContext, RequestBody, TransformFlags } from '../types.js';
import type { TransformOutput } from '../transform/tools-prune.js';

export interface AppliedTransform {
  name: string;
  savedTokens: number;
}

export interface PipelineResult {
  body: RequestBody;
  applied: AppliedTransform[];
  violations: string[];
  refused?: string;
  budgetMode?: string;
}

interface Step {
  flag: keyof TransformFlags;
  name: string;
  run: (body: RequestBody, ctx: PipelineContext) => TransformOutput;
}

const STEPS: Step[] = [
  { flag: 'pruneTools', name: 'tools-prune', run: pruneTools },
  { flag: 'dedupeReads', name: 'dedupe', run: dedupeReads },
  { flag: 'compressOutputs', name: 'compress', run: compressOutputs },
  { flag: 'compactReads', name: 'compact', run: compactReads },
  { flag: 'normalizePrefix', name: 'prefix', run: normalizePrefix },
  { flag: 'enforceFormat', name: 'format', run: enforceFormat },
];

export async function runPipeline(body: RequestBody, ctx: PipelineContext): Promise<PipelineResult> {

  if (ctx.shadow) {
    const clone = structuredClone(body);
    const applied: AppliedTransform[] = [];
    let current = clone;
    for (const step of STEPS) {
      if (!ctx.config.transforms[step.flag]) continue;
      try {
        const out = step.run(current, ctx);
        if (out && out.body && out.body !== current) {
          current = out.body;
          applied.push({ name: step.name, savedTokens: out.savedTokens ?? 0 });
        }
      } catch (e) {
        ctx.log({ type: 'transform_error', transform: step.name, error: String(e) });
      }
    }
    ctx.log({ type: 'shadow', applied, session: ctx.sessionId, turn: ctx.turn });
    return { body, applied, violations: [] };
  }

  let current = body;
  const applied: AppliedTransform[] = [];

  for (const step of STEPS) {
    if (!ctx.config.transforms[step.flag]) continue;
    try {
      const out = step.run(current, ctx);
      if (out && out.body && out.body !== current) {
        current = out.body;
        applied.push({ name: step.name, savedTokens: out.savedTokens ?? 0 });
      }
    } catch (e) {
      ctx.log({ type: 'transform_error', transform: step.name, error: String(e) });
    }
  }

  let budgetMode = 'normal';
  if (ctx.config.budgetTokensPerTask > 0) {
    try {
      const b = await enforceBudget(current, ctx, ctx.config.budgetTokensPerTask);
      budgetMode = b.mode;
      if (b.mode === 'refus') {
        return {
          body,
          applied: [],
          violations: [],
          refused: `budget exceeded: ~${b.estimatedTokens} estimated tokens > cap ${ctx.config.budgetTokensPerTask}`,
          budgetMode,
        };
      }
      if (b.body !== current) {
        current = b.body;
        applied.push({ name: 'budget', savedTokens: 0 });
      }
    } catch (e) {
      ctx.log({ type: 'transform_error', transform: 'budget', error: String(e) });
    }
  }

  const violations = checkPreservation(body, current);
  if (violations.length > 0) {
    return { body, applied: [], violations, budgetMode };
  }
  return { body: current, applied, violations: [], budgetMode };
}

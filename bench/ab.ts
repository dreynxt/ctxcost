

import { runPipeline } from '../src/proxy/pipeline.js';
import { estimateBodyTokens } from '../src/transform/util.js';
import type { PipelineContext, RequestBody, TransformFlags } from '../src/types.js';

const ALL_ON: TransformFlags = {
  pruneTools: true,
  dedupeReads: true,
  compressOutputs: true,
  compactReads: true,
  normalizePrefix: true,
  enforceFormat: true,
};
const ALL_OFF: TransformFlags = {
  pruneTools: false,
  dedupeReads: false,
  compressOutputs: false,
  compactReads: false,
  normalizePrefix: false,
  enforceFormat: false,
};

function makeTaskBody(taskIdx: number, turn: number, sessionId: string): RequestBody {
  const tools = Array.from({ length: 27 }, (_, j) => ({
    name: `Tool${j}`,
    description: `outil ${j} pour la tâche`.repeat(10),
    input_schema: { type: 'object' },
  }));
  const messages: RequestBody['messages'] = [
    { role: 'user', content: `tâche ${taskIdx}: implémenter la feature ${taskIdx} dans le module core` },
  ];

  const reads = [
    { path: 'src/core/a.ts', content: Array.from({ length: 200 }, (_, l) => `export const v${l} = compute(${l});`).join('\n') },
    { path: 'src/core/b.ts', content: Array.from({ length: 200 }, (_, l) => `function helper${l}() { return ${l}; }`).join('\n') },
    { path: 'src/core/c.ts', content: Array.from({ length: 200 }, (_, l) => `class Model${l} { id = ${l}; }`).join('\n') },
  ];
  for (let t = 0; t < 6; t++) {
    const r = reads[t % reads.length]!;
    const id = `tu_${sessionId}_${turn}_${t}`;
    messages.push({
      role: 'assistant',
      content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: r.path } }],
    });

    const isReread = turn > 0 && t % 2 === 0;
    messages.push({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: id,
          content: isReread ? r.content : `${r.content}\n// variante tour ${turn} ${t}`,
        },
      ],
    });
  }

  messages.push({
    role: 'assistant',
    content: [{ type: 'tool_use', id: `tu_${sessionId}_${turn}_test`, name: 'Bash', input: { command: 'npm test' } }],
  });
  messages.push({
    role: 'user',
    content: [
      {
        type: 'tool_result',
        tool_use_id: `tu_${sessionId}_${turn}_test`,
        content: Array.from({ length: 300 }, (_, l) => (l % 10 === 0 ? `FAIL test ${l}` : `ok test ${l}`)).join('\n'),
      },
    ],
  });
  return {
    model: 'claude-sonnet-4-5',
    max_tokens: 8192,
    stream: true,
    system: 'agent de code. '.repeat(80),
    tools,
    messages,
  };
}

function ctx(transforms: TransformFlags, sessionId: string, turn: number): PipelineContext {
  return {
    sessionId,
    project: 'ab-bench',
    turn,
    model: 'claude-sonnet-4-5',
    config: {
      port: 8787,
      upstream: 'http://localhost',
      transforms,
      budgetTokensPerTask: 10_000_000,
      excludedGlobs: [],
      logDir: '/tmp',
      bypass: false,
      shadow: false,
    },
    shadow: false,
    log: () => {},
  } as PipelineContext;
}

interface ArmStats {
  tasks: number;
  requests: number;
  inputTokens: number;
  outputTokensEst: number;
  savedTokens: number;
  latencyMs: number[];
  violations: number;
  applied: Record<string, number>;
}

async function runArm(transforms: TransformFlags): Promise<ArmStats> {
  const stats: ArmStats = {
    tasks: 15, requests: 0, inputTokens: 0, outputTokensEst: 0,
    savedTokens: 0, latencyMs: [], violations: 0, applied: {},
  };
  for (let rep = 0; rep < 3; rep++) {
    for (let task = 0; task < 15; task++) {
      const sessionId = `ab-${task}`;

      for (let turn = 1; turn <= 3; turn++) {
        const body = makeTaskBody(task, turn, sessionId);
        stats.inputTokens += estimateBodyTokens(body);
        const c = ctx(transforms, sessionId, turn);
        const t0 = performance.now();
        const res = await runPipeline(body, c);
        stats.latencyMs.push(performance.now() - t0);
        stats.requests++;
        stats.violations += res.violations.length;
        for (const a of res.applied) {
          stats.savedTokens += a.savedTokens;
          stats.applied[a.name] = (stats.applied[a.name] ?? 0) + 1;
        }
      }
    }
  }
  stats.latencyMs.sort((a, b) => a - b);
  return stats;
}

function summarize(name: string, s: ArmStats): void {
  const p95 = s.latencyMs[Math.floor(s.latencyMs.length * 0.95)] ?? 0;
  const reduction = s.inputTokens > 0 ? (s.savedTokens / s.inputTokens) * 100 : 0;
  console.log(`\n=== bras ${name} ===`);
  console.log(`requêtes: ${s.requests} (${s.tasks} tâches × 3 tours × 3 rép.)`);
  console.log(`tokens entrée estimés: ${s.inputTokens.toLocaleString()}`);
  console.log(`tokens évités estimés: ${s.savedTokens.toLocaleString()} (${reduction.toFixed(1)}%)`);
  console.log(`violations invariants: ${s.violations}`);
  console.log(`latence pipeline p95: ${p95.toFixed(1)} ms`);
  console.log(`transformations appliquées: ${JSON.stringify(s.applied)}`);
}

async function main(): Promise<void> {
  const json = process.argv.includes('--json');
  const off = await runArm(ALL_OFF);
  const on = await runArm(ALL_ON);
  summarize('OFF (relais seul)', off);
  summarize('ON (toutes transformations)', on);

  const reduction = on.inputTokens > 0 ? (on.savedTokens / on.inputTokens) * 100 : 0;
  const p95on = on.latencyMs[Math.floor(on.latencyMs.length * 0.95)] ?? 0;
  console.log(`\n=== verdict ===`);
  console.log(`réduction estimée des tokens d'entrée: ${reduction.toFixed(1)}%`);
  console.log(`p95 latence ajoutée: ${p95on.toFixed(1)} ms (${p95on < 150 ? 'OK' : 'ÉCHEC'} < 150 ms)`);
  console.log(`violations: ${on.violations} (${on.violations === 0 ? 'OK' : 'ÉCHEC'})`);

  if (json) {
    console.log(JSON.stringify({ off, on, reductionPct: reduction, p95on }, null, 2));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

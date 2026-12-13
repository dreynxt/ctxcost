
import { runPipeline } from '../src/proxy/pipeline.js';
import { estimateBodyTokens, estimateTokens } from '../src/transform/util.js';
import type { PipelineContext, RequestBody } from '../src/types.js';

function makeBody(i: number): RequestBody {
  const tools = Array.from({ length: 24 }, (_, j) => ({
    name: `Tool${j}`,
    description: `description of tool ${j} `.repeat(15),
    input_schema: { type: 'object', properties: { a: { type: 'string' } } },
  }));
  const messages: RequestBody['messages'] = [
    { role: 'user', content: `tâche numéro ${i} : corriger le module de parsing` },
  ];
  for (let t = 0; t < 8; t++) {
    messages.push({
      role: 'assistant',
      content: [
        { type: 'text', text: `tour ${t}` },
        { type: 'tool_use', id: `tu_${i}_${t}`, name: 'Read', input: { file_path: `src/file${t}.ts` } },
      ],
    });
    messages.push({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: `tu_${i}_${t}`,
          content: Array.from({ length: 120 }, (_, l) => `ligne ${l} de code source avec du contenu`).join('\n'),
        },
      ],
    });
  }
  return {
    model: 'claude-sonnet-4-5',
    max_tokens: 4096,
    stream: true,
    system: 'tu es un agent de code senior. '.repeat(60),
    tools,
    messages,
  };
}

function ctx(): PipelineContext {
  return {
    sessionId: `bench-${Math.random()}`,
    project: 'bench',
    turn: 1,
    model: 'claude-sonnet-4-5',
    config: {
      port: 8787,
      upstream: 'http://localhost',
      transforms: {
        pruneTools: true, dedupeReads: true, compressOutputs: true,
        compactReads: false, normalizePrefix: true, enforceFormat: true,
      },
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

async function main(): Promise<void> {
  const N = 50;
  const lat: number[] = [];
  let savedTotal = 0;
  let estTotal = 0;

  for (let i = 0; i < N; i++) {
    const body = makeBody(i);
    estTotal += estimateBodyTokens(body);
    const c = ctx();
    const t0 = performance.now();
    const res = await runPipeline(body, c);
    lat.push(performance.now() - t0);
    savedTotal += res.applied.reduce((a, x) => a + x.savedTokens, 0);
  }

  lat.sort((a, b) => a - b);
  const p50 = lat[Math.floor(lat.length / 2)]!;
  const p95 = lat[Math.floor(lat.length * 0.95)]!;
  const mean = lat.reduce((a, b) => a + b, 0) / lat.length;

  console.log(`requêtes: ${N}`);
  console.log(`tokens estimés entrée (total): ${estTotal.toLocaleString()}`);
  console.log(`tokens évités estimés (total): ${savedTotal.toLocaleString()}`);
  console.log(`latence pipeline — mean: ${mean.toFixed(1)} ms, p50: ${p50.toFixed(1)} ms, p95: ${p95.toFixed(1)} ms`);
  console.log(p95 < 150 ? 'OK p95 < 150 ms' : 'ÉCHEC p95 >= 150 ms');
  process.exit(p95 < 150 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

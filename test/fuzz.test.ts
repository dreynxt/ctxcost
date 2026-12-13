import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidRequest, checkPreservation } from '../src/proxy/invariants.js';
import { runPipeline } from '../src/proxy/pipeline.js';
import type { PipelineContext, RequestBody } from '../src/types.js';

function ctx(): PipelineContext {
  return {
    sessionId: 'fuzz',
    project: 'fuzz',
    turn: 1,
    model: 'm',
    config: {
      port: 1,
      upstream: 'http://localhost',
      transforms: {
        pruneTools: true, dedupeReads: true, compressOutputs: true,
        compactReads: true, normalizePrefix: true, enforceFormat: true,
      },
      budgetTokensPerTask: 100_000,
      excludedGlobs: [],
      logDir: '/tmp',
      bypass: false,
      shadow: false,
    },
    shadow: false,
    log: () => {},
  } as PipelineContext;
}

function* malformed(): Generator<unknown> {
  yield null;
  yield undefined;
  yield 42;
  yield 'string';
  yield [];
  yield {};
  yield { model: 123, messages: [] };
  yield { model: 'm', messages: 'not-array' };
  yield { model: 'm', messages: [null] };
  yield { model: 'm', messages: [{ role: 'user' }] };
  yield { model: 'm', messages: [{ role: 'user', content: 42 }] };
  yield { model: 'm', messages: [{ role: 'user', content: [null, 'x', 7] }] };
  yield { model: 'm', messages: [{ role: 'user', content: [{}] }] };
  yield { model: 'm', messages: [{ role: 'user', content: [{ type: 'tool_use' }] }] };
  yield { model: 'm', messages: [{ role: 'user', content: [{ type: 'tool_result' }] }] };
  yield { model: 'm', messages: [{ content: 'no role' }] };
  yield { model: 'm', messages: [{ role: 'user', content: 'ok' }], tools: 'not-array' };
  yield { model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(10000) }] }] };

  const deep: Record<string, unknown> = {};
  let cur = deep;
  for (let i = 0; i < 200; i++) {
    cur.next = {};
    cur = cur.next as Record<string, unknown>;
  }
  yield { model: 'm', messages: [{ role: 'user', content: 'x' }], extra: deep };
}

test('fuzz: isValidRequest never throws and runPipeline never rejects', async () => {
  for (const m of malformed()) {
    assert.doesNotThrow(() => isValidRequest(m));

    if (isValidRequest(m).ok) {
      const res = await runPipeline(m as RequestBody, ctx());
      assert.ok(res.body !== undefined);
    }
  }
});

test('fuzz: random mutations of a valid body stay safe', async () => {
  const base: RequestBody = {
    model: 'claude-sonnet-4-5',
    max_tokens: 100,
    stream: true,
    system: 'sys',
    tools: [{ name: 'Read' }, { name: 'Write' }],
    messages: [
      { role: 'user', content: 'hello' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'ok' },
          { type: 'tool_use', id: 'a', name: 'Read', input: { file_path: '/nope' } },
        ],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'data' }] },
    ],
  };

  let seed = 42;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

  for (let i = 0; i < 300; i++) {
    const mutant = JSON.parse(JSON.stringify(base)) as Record<string, unknown>;
    const ops = Math.floor(rand() * 4);
    for (let j = 0; j < ops; j++) {
      const keys = Object.keys(mutant);
      const k = keys[Math.floor(rand() * keys.length)]!;
      const r = rand();
      if (r < 0.3) delete mutant[k];
      else if (r < 0.6) mutant[k] = rand() < 0.5 ? null : Math.floor(rand() * 100);
      else if (r < 0.8) mutant[k] = 'corrupted';
      else mutant[k] = { nested: { deep: [1, 2, { x: 'y' }] } };
    }
    assert.doesNotThrow(() => isValidRequest(mutant));
    if (isValidRequest(mutant).ok) {
      const res = await runPipeline(mutant as RequestBody, ctx());

      if (res.violations.length === 0 && res.body !== mutant) {
        assert.deepEqual(checkPreservation(mutant, res.body), []);
      }
    }
  }
});

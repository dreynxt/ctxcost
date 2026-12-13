import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { compressToolResult } from '../src/transform/compress.js';
import { apply as normalizePrefix } from '../src/transform/prefix.js';
import type { ContentBlock, PipelineContext, RequestBody } from '../src/types.js';

const here = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures');

function ctx(): PipelineContext {
  return {
    sessionId: 'golden',
    project: 'golden',
    turn: 1,
    model: 'm',
    config: {} as PipelineContext['config'],
    shadow: false,
    log: () => {},
  };
}

test('golden: compressToolResult matches fixture', () => {
  const fx = JSON.parse(readFileSync(join(here, 'compress.json'), 'utf8')) as {
    input: ContentBlock;
    output: ContentBlock;
    saved: number;
  };
  const res = compressToolResult(fx.input);
  assert.deepEqual(res.block, fx.output);
  assert.equal(res.saved, fx.saved);
});

test('golden: normalizePrefix matches fixture', () => {
  const fx = JSON.parse(readFileSync(join(here, 'prefix.json'), 'utf8')) as {
    input: RequestBody;
    output: RequestBody;
  };
  const res = normalizePrefix(fx.input, ctx());
  assert.deepEqual(res.body, fx.output);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply as pruneTools } from '../src/transform/tools-prune.js';
import { apply as dedupeReads } from '../src/transform/dedupe.js';
import { apply as compressOutputs, compressToolResult } from '../src/transform/compress.js';
import { apply as compactReads } from '../src/transform/compact.js';
import { apply as normalizePrefix } from '../src/transform/prefix.js';
import { apply as enforceFormat } from '../src/transform/format.js';
import { checkPreservation } from '../src/proxy/invariants.js';
import type { PipelineContext, RequestBody, Tool } from '../src/types.js';
import type { IndexStore } from '../src/store/db.js';
import { ArtifactStore } from '../src/store/artifacts.js';
import { indexRepo } from '../src/index/indexer.js';
import { openStore } from '../src/store/db.js';

function ctx(over: Partial<PipelineContext> = {}): PipelineContext {
  return {
    sessionId: 'test-session',
    project: 'test',
    turn: 1,
    model: 'claude-sonnet-4-5',
    config: {
      port: 8787,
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
    ...over,
  } as PipelineContext;
}

function tools(n: number, used: string[] = []): Tool[] {
  const names = ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob', 'TodoWrite', 'WebFetch'];
  const arr: Tool[] = [];
  for (let i = 0; i < n; i++) {
    arr.push({ name: i < names.length ? names[i]! : `Tool${i}`, description: `tool ${i} `.repeat(20), input_schema: { type: 'object' } });
  }
  void used;
  return arr;
}

function bodyWithRead(path: string, content: string, id: string): RequestBody {
  return {
    model: 'claude-sonnet-4-5',
    max_tokens: 1024,
    stream: true,
    system: 'sys prompt',
    tools: tools(12),
    messages: [
      { role: 'user', content: 'read the file please' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'reading' },
          { type: 'tool_use', id, name: 'Read', input: { file_path: path } },
        ],
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, content }],
      },
    ],
  };
}

test('pruneTools keeps used tools, drops the rest, appends demand note', () => {
  const b = bodyWithRead('/tmp/x.ts', 'x', 't1');
  b.tools = tools(27);

  const msgs = b.messages!;
  (msgs[1]!.content as Record<string, unknown>[]).push({ type: 'tool_use', id: 't2', name: 'Write', input: {} });
  const out = pruneTools(b, ctx());
  const kept = out.body.tools ?? [];
  assert.ok(kept.length >= 8, `kept ${kept.length} < 8`);
  assert.ok(kept.length < 27);
  const names = kept.map((t) => t.name);
  assert.ok(names.includes('Read'));
  assert.ok(names.includes('Write'));
  const sysText = JSON.stringify(out.body.system);
  assert.ok(sysText.includes('Tools available on demand'));
  assert.deepEqual(checkPreservation(b, out.body), []);
});

test('pruneTools is deterministic and idempotent-ish (no crash on second pass)', () => {
  const b = bodyWithRead('/tmp/x.ts', 'x', 't1');
  b.tools = tools(30);
  const a = pruneTools(b, ctx());
  const b2 = pruneTools(a.body, ctx());

  assert.ok(Array.isArray(b2.body.tools));
});

function multiReadBody(dir: string, contents: string[]): RequestBody {
  const messages: RequestBody['messages'] = [{ role: 'user', content: 'read files' }];
  for (let i = 0; i < contents.length; i++) {
    const id = `tu_${i}`;
    messages.push({
      role: 'assistant',
      content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: join(dir, 'f.ts') } }],
    });
    messages.push({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content: contents[i]! }],
    });
  }
  return { model: 'm', max_tokens: 1, messages } as RequestBody;
}

test('dedupe replaces repeated identical reads with markers, keeps last', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-dedupe-'));
  const file = join(dir, 'f.ts');
  const content = 'line1\n'.repeat(50);
  writeFileSync(file, content);

  const c = ctx({ sessionId: 'dedupe-1' });
  const b = multiReadBody(dir, [content, content, content, content]);
  const out = dedupeReads(b, c);
  const results = (out.body.messages ?? []).flatMap((m) =>
    Array.isArray(m.content) ? (m.content as Record<string, unknown>[]) : [],
  ).filter((b2) => b2.type === 'tool_result');
  const texts = results.map((r) => String(r.content));
  const markers = texts.filter((t) => t.includes('[[unchanged:'));
  assert.equal(markers.length, 2);
  assert.ok(texts[3]!.includes('line1'));
  assert.deepEqual(checkPreservation(b, out.body), []);
});

test('dedupe keeps content when file changed on disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-dedupe2-'));
  const file = join(dir, 'f.ts');
  writeFileSync(file, 'version A\n'.repeat(30));
  const c = ctx({ sessionId: 'dedupe-2' });

  const b1 = multiReadBody(dir, ['version A\n'.repeat(30), 'version A\n'.repeat(30)]);
  dedupeReads(b1, c);

  writeFileSync(file, 'version B\n'.repeat(30));
  const b2 = multiReadBody(dir, ['version B\n'.repeat(30), 'version B\n'.repeat(30)]);
  const out = dedupeReads(b2, c);
  const texts = (out.body.messages ?? []).flatMap((m) =>
    Array.isArray(m.content) ? (m.content as Record<string, unknown>[]) : [],
  ).filter((b2) => b2.type === 'tool_result').map((r) => String(r.content));
  assert.ok(!texts.some((t) => t.includes('[[unchanged:')), 'no marker expected after modification');
});

function bigTestLog(): string {
  const lines: string[] = [];
  for (let i = 0; i < 400; i++) lines.push(`ok ${i} suite.spec.ts > test ${i}`);
  for (let f = 0; f < 30; f++) {
    lines.push(`FAIL suite.spec.ts > case ${f}`);
    lines.push(`  AssertionError: expected ${f} to equal ${f + 1}`);
    lines.push(`    at foo (src/a.ts:${f})`);
  }
  lines.push('Tests: 30 failed, 400 passed, 430 total');
  return lines.join('\n');
}

test('compress reduces huge test output, keeps FAIL lines and summary', () => {
  const log = bigTestLog();
  const block = { type: 'tool_result', tool_use_id: 'x', content: log };
  const res = compressToolResult(block);
  assert.ok(res.changed);
  const out = String(res.block.content);
  assert.ok(out.includes('FAIL suite.spec.ts > case 0'));
  assert.ok(out.includes('Tests: 30 failed'));
  assert.ok(out.includes('[truncated]'));
  assert.ok(res.saved > 1000);
});

test('compress is idempotent', () => {
  const log = bigTestLog();
  const block = { type: 'tool_result', tool_use_id: 'x', content: log };
  const once = compressToolResult(block);
  const twice = compressToolResult(once.block);
  assert.equal(twice.changed, false);
});

test('compress keeps small outputs untouched', () => {
  const block = { type: 'tool_result', tool_use_id: 'x', content: 'short output\nall good' };
  const res = compressToolResult(block);
  assert.equal(res.changed, false);
});

async function makeIndex(): Promise<{ store: IndexStore; artifacts: ArtifactStore; root: string }> {
  const root = mkdtempSync(join(tmpdir(), 'ctx-repo-'));
  const lines: string[] = [];
  for (let i = 0; i < 45; i++) {
    lines.push(`export function fn${i}(x: number): number { return x + ${i}; }`);
  }
  lines.push('export class Widget {');
  lines.push('  render(): string { return "w"; }');
  lines.push('}');
  writeFileSync(join(root, 'big.ts'), lines.join('\n'));
  const store = openStore(mkdtempSync(join(tmpdir(), 'ctx-db-')));
  const artifacts = new ArtifactStore(mkdtempSync(join(tmpdir(), 'ctx-art-')));
  await indexRepo(root, store, []);
  return { store, artifacts, root };
}

test('compact replaces first big read with skeleton, keeps later reads intact', async () => {
  const { store, artifacts, root } = await makeIndex();
  const file = join(root, 'big.ts');

  const content = 'x'.repeat(200) + '\n' + Array.from({ length: 2600 }, (_, i) => `line ${i} with some padding text to reach the monster threshold`).join('\n');
  const c = ctx({ sessionId: 'compact-1', index: store, artifacts });

  const b1 = bodyWithRead(file, content, 'c1');
  const out1 = compactReads(b1, c);
  const r1 = (out1.body.messages![2]!.content as Record<string, unknown>[])[0]!;
  const text1 = String(r1.content);
  assert.ok(text1.includes('fn0') || text1.includes('Widget'), 'skeleton expected');
  assert.ok(text1.includes('Full content available'));
  assert.ok(text1.length < content.length * 0.8, 'compacté');
  assert.deepEqual(checkPreservation(b1, out1.body), []);

  const b2 = bodyWithRead(file, content, 'c2');
  const out2 = compactReads(b2, c);
  const r2 = (out2.body.messages![2]!.content as Record<string, unknown>[])[0]!;
  assert.equal(String(r2.content), content);
  store.close();
});

test('normalizePrefix is deterministic and idempotent', () => {
  const b: RequestBody = {
    model: 'm',
    max_tokens: 1,
    system: [{ type: 'text', text: 'bbb' }, { type: 'text', text: 'aaa' }],
    tools: [
      { name: 'Zeta', description: 'z' },
      { name: 'Alpha', description: 'a' },
    ],
    messages: [{ role: 'user', content: 'hi' }],
  };
  const once = normalizePrefix(b, ctx());
  const twice = normalizePrefix(once.body, ctx());
  assert.equal(JSON.stringify(once.body), JSON.stringify(twice.body));
  const toolNames = (once.body.tools as { name: string }[]).map((t) => t.name);
  assert.deepEqual(toolNames, ['Alpha', 'Zeta']);
  const lastTool = (once.body.tools as Record<string, unknown>[]).at(-1)!;
  assert.ok(lastTool.cache_control);
  assert.deepEqual(checkPreservation(b, once.body), []);
});

test('enforceFormat appends note once', () => {
  const b = bodyWithRead('/tmp/x', 'y', 'f1');

  b.tools = (b.tools ?? []).filter((t) => !/edit|write|create/i.test(t.name ?? ''));
  const out1 = enforceFormat(b, ctx());
  const lastMsg = out1.body.messages!.at(-1)!;
  const content = JSON.stringify(lastMsg.content);
  assert.ok(content.includes('unified patch'));
  const out2 = enforceFormat(out1.body, ctx());
  const content2 = JSON.stringify(out2.body.messages!.at(-1)!.content);
  assert.equal((content2.match(/unified patch/g) ?? []).length, 1);
});

test('enforceFormat skips when edit tools present (régression patch-texte)', () => {
  const b = bodyWithRead('/tmp/x', 'y', 'f1');
  const out = enforceFormat(b, ctx());
  assert.equal(out.body, b);
  assert.equal(out.savedTokens, 0);
});

test('enforceFormat applies when apply_patch tool present', () => {
  const b = bodyWithRead('/tmp/x', 'y', 'f1');
  b.tools = [{ name: 'apply_patch', description: 'p', input_schema: { type: 'object' } }];
  const out = enforceFormat(b, ctx());
  assert.ok(JSON.stringify(out.body.messages!.at(-1)!.content).includes('unified patch'));
});

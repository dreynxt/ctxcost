#!/usr/bin/env node
// End-to-end smoke test: mock Anthropic upstream + real ctxcost proxy.
// No API key, no cost. Usage: node scripts/smoke.mjs
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const cli = join(root, 'dist', 'src', 'cli.js');
const home = mkdtempSync(join(tmpdir(), 'ctxcost-smoke-'));
const cfgDir = join(home, '.ctxcost');
mkdirSync(cfgDir, { recursive: true });
writeFileSync(
  join(cfgDir, 'config.json'),
  JSON.stringify({
    transforms: {
      pruneTools: true,
      dedupeReads: true,
      compressOutputs: true,
      compactReads: true,
      normalizePrefix: true,
      enforceFormat: true,
    },
  }),
);

const repoFile = join(home, 'big.ts');
writeFileSync(repoFile, Array.from({ length: 400 }, (_, i) => `export const value${i} = ${i};`).join('\n'));

const USAGE = {
  input_tokens: 1200,
  output_tokens: 60,
  cache_read_input_tokens: 90_000,
  cache_creation_input_tokens: 4_000,
};

const mock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'msg_mock',
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-5-5',
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        usage: USAGE,
      }),
    );
  });
});

await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const mockPort = mock.address().port;

const proxyPort = 18787;
const proxy = spawn('node', [cli, 'start', '--port', String(proxyPort), '--upstream', `http://127.0.0.1:${mockPort}`], {
  env: { ...process.env, HOME: home },
  stdio: ['ignore', 'pipe', 'pipe'],
});
proxy.stdout.on('data', (d) => process.stdout.write(d));
proxy.stderr.on('data', (d) => process.stderr.write(d));

await new Promise((r) => setTimeout(r, 1200));

const tools = Array.from({ length: 12 }, (_, i) => ({
  name: `tool_${i}`,
  description: `dummy tool number ${i} with a fairly long description to add tokens`,
  input_schema: { type: 'object', properties: { q: { type: 'string' } } },
}));

const fileContent = readFileSync(repoFile, 'utf8');
const readResult = {
  type: 'tool_result',
  tool_use_id: 'tu_1',
  content: fileContent,
};

async function send(turn) {
  const body = {
    model: 'claude-haiku-5-5',
    max_tokens: 64,
    system: 'You are a coding agent. Session smoke test.',
    tools,
    messages: [
      { role: 'user', content: `Turn ${turn}: inspect the repo and report.` },
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: repoFile } }],
      },
      { role: 'user', content: [readResult] },
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'tu_2', name: 'Read', input: { file_path: repoFile } }],
      },
      { role: 'user', content: [{ ...readResult, tool_use_id: 'tu_2' }] },
    ],
  };
  const res = await fetch(`http://127.0.0.1:${proxyPort}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-api-key': 'sk-ant-mock',
    },
    body: JSON.stringify(body),
  });
  await res.arrayBuffer();
}

console.log('\nSending 12 requests through the proxy...\n');
for (let i = 1; i <= 12; i++) {
  await send(i);
  await new Promise((r) => setTimeout(r, 150));
}

await new Promise((r) => setTimeout(r, 500));

const report = spawn('node', [cli, 'report'], { env: { ...process.env, HOME: home }, stdio: 'inherit' });
await new Promise((r) => report.on('exit', r));

proxy.kill();
mock.close();
rmSync(home, { recursive: true, force: true });
console.log('\nsmoke test done.');

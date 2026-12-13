#!/usr/bin/env node
// Real-traffic generator: sends real Anthropic API requests THROUGH the ctxcost proxy.
// Costs real money (a few cents). Requires: proxy running + ANTHROPIC_API_KEY.
//
// Usage:
//   node scripts/realtraffic.mjs                       # defaults: 7 bench repos x haiku+sonnet x 3 turns
//   node scripts/realtraffic.mjs --repos /path/a,/path/b --models claude-haiku-4-5 --turns 5
//   node scripts/realtraffic.mjs --proxy http://127.0.0.1:8787
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, extname } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};

const PROXY = opt('proxy', 'http://127.0.0.1:8787');
const TURNS = Number(opt('turns', '3'));
const MODELS = opt('models', 'claude-haiku-4-5,claude-sonnet-4-6').split(',');
const REPOS = opt('repos', '/tmp/ctx-repos/go-viper,/tmp/ctx-repos/py-requests,/tmp/ctx-repos/ts-axios,/tmp/ctx-repos/rs-serde,/tmp/ctx-repos/swift-alamofire,/tmp/ctx-repos/java-okhttp,/tmp/ctx-repos/kotlin-okio').split(',');

const API_KEY = process.env.ANTHROPIC_API_KEY;
if (!API_KEY) {
  console.error('ANTHROPIC_API_KEY not set — export it first.');
  process.exit(1);
}

const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.py', '.go', '.rs', '.swift', '.java', '.kt', '.rb', '.c', '.cpp', '.h']);
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'target', 'vendor', '__pycache__', '.build']);

function* walk(dir, depth = 0) {
  if (depth > 6) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (SKIP.has(e.name) || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p, depth + 1);
    else if (CODE_EXT.has(extname(e.name))) yield p;
  }
}

function pickFiles(repo, n) {
  const files = [];
  for (const f of walk(repo)) {
    try {
      const st = statSync(f);
      if (st.size > 60_000 || st.size < 800) continue;
      files.push(f);
      if (files.length >= n * 3) break;
    } catch {}
  }
  // deterministic spread across the list
  const step = Math.max(1, Math.floor(files.length / n));
  return Array.from({ length: Math.min(n, files.length) }, (_, i) => files[i * step]);
}

const TOOLS = [
  {
    name: 'Read',
    description: 'Read a file from the repository',
    input_schema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] },
  },
  {
    name: 'Grep',
    description: 'Search for a pattern in the repository',
    input_schema: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] },
  },
  {
    name: 'Bash',
    description: 'Run a shell command',
    input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
  },
];

async function callAPI(body) {
  const res = await fetch(`${PROXY}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-api-key': API_KEY,
    },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`API ${res.status}: ${JSON.stringify(json).slice(0, 200)}`);
  return json;
}

const textOf = (content) =>
  Array.isArray(content)
    ? content.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
    : String(content ?? '');

async function runSession(repo, model, files) {
  const messages = [];
  for (let t = 0; t < files.length; t++) {
    const rel = relative(repo, files[t]);
    const content = readFileSync(files[t], 'utf8');
    messages.push({ role: 'user', content: `Turn ${t + 1}: read ${rel} and tell me in one sentence what it does.` });
    messages.push({
      role: 'assistant',
      content: [{ type: 'tool_use', id: `tu_${t}`, name: 'Read', input: { file_path: files[t] } }],
    });
    messages.push({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: `tu_${t}`, content }],
    });
    const resp = await callAPI({
      model,
      max_tokens: 300,
      system: [
        {
          type: 'text',
          text: `You are a coding agent working in ${repo}. Answer briefly.`,
          cache_control: { type: 'ephemeral' },
        },
      ],
      tools: TOOLS.map((t, i) => (i === TOOLS.length - 1 ? { ...t, cache_control: { type: 'ephemeral' } } : t)),
      messages,
    });
    const reply = textOf(resp.content);
    messages.push({ role: 'assistant', content: reply });
    console.log(`  ${model} @ ${repo.split('/').pop()} t${t + 1}: ${reply.slice(0, 80).replace(/\n/g, ' ')}…`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

console.log(`proxy: ${PROXY}`);
console.log(`models: ${MODELS.join(', ')}`);
console.log(`repos: ${REPOS.length} · turns/session: ${TURNS}\n`);

for (const repo of REPOS) {
  const files = pickFiles(repo, TURNS);
  if (files.length === 0) {
    console.log(`skip ${repo} (no suitable files)`);
    continue;
  }
  for (const model of MODELS) {
    try {
      await runSession(repo, model, files);
    } catch (e) {
      console.log(`  ! ${model} @ ${repo}: ${e.message}`);
    }
  }
}

console.log('\nDone. Run `ctxcost report` to see the totals.');

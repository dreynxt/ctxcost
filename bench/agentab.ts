

import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync, cpSync, statSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { runPipeline } from '../src/proxy/pipeline.js';
import { costOf } from '../src/measure/cost.js';
import { openStore } from '../src/store/db.js';
import { ArtifactStore } from '../src/store/artifacts.js';
import { indexRepo } from '../src/index/indexer.js';
import type { PipelineContext, RequestBody } from '../src/types.js';

const API_KEY = process.env.ANTHROPIC_API_KEY ?? '';
const UPSTREAM = 'https://api.anthropic.com';
const BUDGET_USD = Number(process.env.AB_BUDGET ?? 4.5);
const MAX_TURNS = Number(process.env.MAX_TURNS ?? 12);

const arg = (name: string, dflt: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1]! : dflt;
};
const MODEL = arg('model', 'claude-haiku-5-5');
const TASK_FILTER = arg('tasks', '');

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}
interface ApiResult {
  content: { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }[];
  usage?: Usage;
  stop_reason?: string;
}

async function apiCall(body: Record<string, unknown>): Promise<ApiResult> {
  const res = await fetch(`${UPSTREAM}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({ ...body, stream: false }),
  });
  if (!res.ok) throw new Error(`API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as ApiResult;
}

const REPO_SRC = '/tmp/ctx-repos';

interface Bug {
  path: string;
  find: string;
  replace: string;
}

interface Task {
  id: string;
  repo: string;
  bug?: Bug;
  prompt: string;
  quality: (repoDir: string, finalText: string) => { ok: boolean; note: string };
}

function read(repoDir: string, rel: string): string {
  try {
    return readFileSync(join(repoDir, rel), 'utf8');
  } catch {
    return '';
  }
}

function qFileContains(path: string, re: RegExp, absent?: RegExp) {
  return (repoDir: string, _t: string) => {
    const c = read(repoDir, path);
    const ok = re.test(c) && (!absent || !absent.test(c));
    return { ok, note: ok ? 'critère fichier satisfait' : `fichier ${path} ne satisfait pas le critère` };
  };
}

function qTextContains(...needles: string[]) {
  return (_d: string, text: string) => {
    const ok = needles.every((n) => text.toLowerCase().includes(n.toLowerCase()));
    return { ok, note: ok ? 'réponse contient les éléments attendus' : `réponse incomplète: attendu ${needles.join(', ')}` };
  };
}

const TASKS: Task[] = [

  {
    id: 'axios-mergeconfig-bug',
    repo: 'ts-axios',
    bug: {
      path: 'lib/core/mergeConfig.js',
      find: '  return source;\n}',
      replace: '  return target;\n}',
    },
    prompt:
      'Users report a regression: per-request axios config options no longer override instance defaults — e.g. a `params` object or header set on a single request is ignored in favour of the defaults. There is a bug in lib/core/mergeConfig.js. Find it and fix it.',
    quality: qFileContains('lib/core/mergeConfig.js', /return source;\s*\}/, /return target;\s*\}/),
  },
  {
    id: 'axios-interceptors-explain',
    repo: 'ts-axios',
    prompt:
      'Explain the order in which axios runs request and response interceptors, and which config flag changes the request-interceptor ordering. Cite the relevant code locations (file + function names).',
    quality: (d, t) => {
      const ok = /interceptor/i.test(t) && /lifo|last|first|order/i.test(t) && /transitional/i.test(t);
      return { ok, note: ok ? 'explication complète' : `réponse incomplète: ${t.slice(0, 120)}` };
    },
  },

  {
    id: 'requests-adapter-bug',
    repo: 'py-requests',
    bug: {
      path: 'src/requests/sessions.py',
      find: 'if url.lower().startswith(prefix.lower()):',
      replace: 'if url.startswith(prefix.lower()):',
    },
    prompt:
      'There is a bug in src/requests/sessions.py: `Session.get_adapter` fails to find an adapter when the request URL has an uppercase scheme or host (e.g. "HTTP://EXAMPLE.COM"), raising InvalidSchema even though a matching adapter exists. Find and fix the bug.',
    quality: (d, _t) => {
      const c = read(d, 'src/requests/sessions.py');
      const buggy = /url\.startswith\(prefix\.lower\(\)\)/.test(c);
      const fixed = /url\.lower\(\)\.startswith|url_lower\.startswith/.test(c);
      const ok = !buggy && fixed;
      return { ok, note: ok ? 'critère fichier satisfait' : `sessions.py non corrigé (buggy=${buggy} fixed=${fixed})` };
    },
  },
  {
    id: 'requests-env-explain',
    repo: 'py-requests',
    prompt:
      'Explain how requests decides whether to trust environment variables for proxies and TLS verification. Which env vars are read (CA bundle, no_proxy), where in the code, and what `Session.trust_env` controls. Cite file and function names.',
    quality: (d, t) => {
      const ok = /trust_env/i.test(t) && /CA_BUNDLE|CURL_CA_BUNDLE|REQUESTS_CA_BUNDLE/i.test(t) && /merge_environment_settings|get_environ_proxies|sessions\.py/i.test(t);
      return { ok, note: ok ? 'explication complète' : `réponse incomplète: ${t.slice(0, 120)}` };
    },
  },

  {
    id: 'viper-get-bug',
    repo: 'go-viper',
    bug: {
      path: 'viper.go',
      find: 'func (v *Viper) Get(key string) any {\n\tlcaseKey := strings.ToLower(key)',
      replace: 'func (v *Viper) Get(key string) any {\n\tlcaseKey := key',
    },
    prompt:
      'There is a bug in viper.go: `Viper.Get` is no longer case-insensitive — `v.Get("app.port")` and `v.Get("APP.PORT")` return different results, and keys set via `Set("App.Port", ...)` cannot be retrieved with a different case. Viper keys are documented as case-insensitive. Find and fix the bug.',
    quality: (d, _t) => {
      const c = read(d, 'viper.go');
      const ok = /ToLower\(key\)/.test(c) && !/lcaseKey := key\b/.test(c);
      return { ok, note: ok ? 'critère fichier satisfait' : 'viper.go non corrigé' };
    },
  },
  {
    id: 'viper-precedence-explain',
    repo: 'go-viper',
    prompt:
      'Explain the precedence order Viper uses when resolving a key in `find` (viper.go): Set() overrides, pflags, env vars, config, KV store, defaults. Cite the code sections that implement each level.',
    quality: (d, t) => {
      const ok = /override|set\(\)/i.test(t) && /flag|pflag/i.test(t) && /env/i.test(t) && /config|default/i.test(t) && /find|viper\.go/i.test(t);
      return { ok, note: ok ? 'explication complète' : `réponse incomplète: ${t.slice(0, 120)}` };
    },
  },

  {
    id: 'serde-sizehint-bug',
    repo: 'rs-serde',
    bug: {
      path: 'serde_core/src/private/size_hint.rs',
      find: 'MAX_PREALLOC_BYTES / mem::size_of::<Element>()',
      replace: 'MAX_PREALLOC_BYTES * mem::size_of::<Element>()',
    },
    prompt:
      'There is a bug in serde_core/src/private/size_hint.rs: the `cautious` function, which caps how many elements serde pre-allocates when deserializing into a Vec, computes a wildly wrong bound and can cause huge allocations or overflow. Find and fix the bug.',
    quality: (d, _t) => {
      const c = read(d, 'serde_core/src/private/size_hint.rs');
      const ok = !/MAX_PREALLOC_BYTES \* mem::size_of/.test(c) && /size_of::<Element>/.test(c);
      return { ok, note: ok ? 'critère fichier satisfait' : 'size_hint.rs non corrigé' };
    },
  },
  {
    id: 'serde-mapaccess-explain',
    repo: 'rs-serde',
    prompt:
      'In serde_core/src/de/value.rs, explain how `MapDeserializer` can deserialize the same data both as a map and as a sequence. What is `PairDeserializer` for and how does `next_entry_seed` differ from `next_key_seed`/`next_value_seed`?',
    quality: (d, t) => {
      const ok = /MapDeserializer/i.test(t) && /PairDeserializer|pair/i.test(t) && /seq|sequence/i.test(t);
      return { ok, note: ok ? 'explication complète' : `réponse incomplète: ${t.slice(0, 120)}` };
    },
  },

  {
    id: 'alamofire-delete-bug',
    repo: 'swift-alamofire',
    bug: {
      path: 'Source/Core/ParameterEncoder.swift',
      find: 'case .methodDependent: [.get, .head, .delete].contains(method)',
      replace: 'case .methodDependent: [.get, .head].contains(method)',
    },
    prompt:
      'There is a bug in Source/Core/ParameterEncoder.swift: with the default URLEncodedFormParameterEncoder, DELETE requests incorrectly send their parameters in the HTTP body instead of the URL query string. The documented behaviour is that .get, .head and .delete encode parameters in the URL. Find and fix the bug.',
    quality: (d, _t) => {
      const c = read(d, 'Source/Core/ParameterEncoder.swift');
      const ok = /\.get,\s*\.head,\s*\.delete/.test(c) && /contains\(method\)/.test(c);
      return { ok, note: ok ? 'critère fichier satisfait' : 'ParameterEncoder.swift non corrigé' };
    },
  },
  {
    id: 'alamofire-retry-explain',
    repo: 'swift-alamofire',
    prompt:
      'Explain how Alamofire implements request retry via `RequestInterceptor`: where interception happens in the request lifecycle, what `adapt` and `retry` do, and which Session/Request types are involved. Cite file names.',
    quality: (d, t) => {
      const ok = /interceptor/i.test(t) && /retry|adapt/i.test(t) && /session|request/i.test(t);
      return { ok, note: ok ? 'explication complète' : `réponse incomplète: ${t.slice(0, 120)}` };
    },
  },

  {
    id: 'okhttp-port-bug',
    repo: 'java-okhttp',
    bug: {
      path: 'okhttp/src/commonJvmAndroid/kotlin/okhttp3/HttpUrl.kt',
      find: '"https" -> 443',
      replace: '"https" -> 444',
    },
    prompt:
      'There is a bug in okhttp/src/commonJvmAndroid/kotlin/okhttp3/HttpUrl.kt: `HttpUrl.parse("https://example.com")` reports port 444 instead of 443, and `HttpUrl.Builder` mishandles default ports after a scheme change. The `defaultPort` function returns the wrong value for https. Find and fix the bug.',
    quality: qFileContains('okhttp/src/commonJvmAndroid/kotlin/okhttp3/HttpUrl.kt', /"https" -> 443/),
  },
  {
    id: 'okhttp-url-explain',
    repo: 'java-okhttp',
    prompt:
      'Explain how okhttp3.HttpUrl parses a URL string: percent-encoding of path segments and query, hostname canonicalization (IDNA, percent-decode then re-encode), and how default ports are handled. Cite the relevant functions in HttpUrl.kt.',
    quality: (d, t) => {
      const ok = /canonicalize|percent|encod/i.test(t) && /port|443|80/i.test(t) && /HttpUrl/i.test(t);
      return { ok, note: ok ? 'explication complète' : `réponse incomplète: ${t.slice(0, 120)}` };
    },
  },

  {
    id: 'okio-rangeequals-bug',
    repo: 'kotlin-okio',
    bug: {
      path: 'okio/src/commonMain/kotlin/okio/internal/Buffer.kt',
      find: '  var i = bytesOffset\n  while (i < bytesLimit) {',
      replace: '  var i = bytesOffset\n  while (i < bytesOffset) {',
    },
    prompt:
      'There is a bug in okio/src/commonMain/kotlin/okio/internal/Buffer.kt: the `rangeEquals` function always returns true, even when the compared bytes differ — `Buffer.rangeEquals` and anything built on it (e.g. indexOf scans) misbehave. Find and fix the bug.',
    quality: (d, _t) => {
      const c = read(d, 'okio/src/commonMain/kotlin/okio/internal/Buffer.kt');
      const ok = !/i < bytesOffset/.test(c) && /rangeEquals/.test(c);
      return { ok, note: ok ? 'critère fichier satisfait' : 'Buffer.kt non corrigé' };
    },
  },
  {
    id: 'okio-buffer-explain',
    repo: 'kotlin-okio',
    prompt:
      'Explain okio\'s Buffer/Segment architecture: what a Segment is, what `pos` and `limit` mean, and how `readUtf8`/`readByteArray` consume data across segment boundaries. Cite the relevant files.',
    quality: (d, t) => {
      const ok = /segment/i.test(t) && /pos|position/i.test(t) && /limit/i.test(t) && /buffer/i.test(t);
      return { ok, note: ok ? 'explication complète' : `réponse incomplète: ${t.slice(0, 120)}` };
    },
  },

  {
    id: 'okhttp-callchain-endurance',
    repo: 'java-okhttp',
    prompt:
      'Trace a full okhttp request lifecycle: starting from `OkHttpClient.newCall(request).execute()`, list the application interceptors, bridge interceptors, cache, connect, call-server and network interceptors in order, and describe what each layer adds (headers, cookies, connection pooling, retries). Cite the relevant files for each layer.',
    quality: (_d, t) => {
      const ok =
        /RealCall|Interceptor/i.test(t) &&
        /bridge|cache|connect|retry|socket|connection/i.test(t) &&
        t.length > 400;
      return { ok, note: ok ? 'chaîne documentée' : `incomplet: ${t.slice(0, 120)}` };
    },
  },
];

function execTool(name: string, input: Record<string, unknown>, repoDir: string): string {
  const fp = typeof input.file_path === 'string' ? input.file_path : '';
  const rel = fp.startsWith(repoDir) ? fp.slice(repoDir.length + 1) : fp;
  const abs = join(repoDir, rel);
  try {
    if (name === 'Read') {
      return readFileSync(abs, 'utf8').split('\n').map((l, i) => `${i + 1}\t${l}`).join('\n');
    }
    if (name === 'Write') {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, String(input.content ?? ''));
      return 'File written successfully.';
    }
    if (name === 'Edit') {
      const cur = readFileSync(abs, 'utf8');
      const oldS = String(input.old_string ?? '');
      const newS = String(input.new_string ?? '');
      if (!cur.includes(oldS)) return 'Error: old_string not found in file.';
      writeFileSync(abs, cur.replace(oldS, newS));
      return 'The file has been updated.';
    }
    if (name === 'Glob') {
      const pat = String(input.pattern ?? '*').replace(/\*/g, '');
      const hits: string[] = [];
      const walk = (d: string) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          if (e.name === '.git' || e.name === 'node_modules') continue;
          const f = join(d, e.name);
          if (e.isDirectory()) walk(f);
          else if (e.name.includes(pat)) hits.push(relative(repoDir, f));
        }
      };
      walk(repoDir);
      return hits.slice(0, 100).join('\n') || 'no matches';
    }
    if (name === 'Grep') {
      const pat = String(input.pattern ?? '');
      const hits: string[] = [];
      const walk = (d: string) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          if (e.name === '.git' || e.name === 'node_modules') continue;
          const f = join(d, e.name);
          if (e.isDirectory()) walk(f);
          else {
            try {
              if (statSync(f).size > 512 * 1024) continue;
              const lines = readFileSync(f, 'utf8').split('\n');
              lines.forEach((l, i) => {
                if (l.includes(pat)) hits.push(`${relative(repoDir, f)}:${i + 1}:${l.trim()}`);
              });
            } catch {
            }
          }
        }
      };
      walk(repoDir);
      return hits.slice(0, 100).join('\n') || 'no matches';
    }
    if (name === 'Bash') return '$ ' + String(input.command ?? '') + '\n(ok)';
    return `Error: tool ${name} not available in this harness.`;
  } catch (e) {
    return `Error: ${(e as Error).message}`;
  }
}

let store: ReturnType<typeof openStore>;
let artifacts: ArtifactStore;
const turnsBySession = new Map<string, number>();

function makeCtx(sessionId: string, transforms: boolean): PipelineContext {
  const turn = (turnsBySession.get(sessionId) ?? 0) + 1;
  turnsBySession.set(sessionId, turn);
  return {
    sessionId,
    project: 'agentab',
    turn,
    model: MODEL,
    config: {
      port: 8787,
      upstream: UPSTREAM,
      transforms: {
        pruneTools: transforms,
        dedupeReads: transforms,
        compressOutputs: transforms,
        compactReads: transforms,
        normalizePrefix: transforms,
        enforceFormat: transforms,
      },
      budgetTokensPerTask: 10_000_000,
      excludedGlobs: [],
      logDir: '/tmp',
      bypass: !transforms,
      shadow: false,
    },
    shadow: false,
    index: store,
    artifacts,
    log: () => {},
  } as PipelineContext;
}

function richTools() {
  const names = [
    'Read', 'Write', 'Edit', 'MultiEdit', 'Bash', 'Glob', 'Grep', 'LS',
    'TodoWrite', 'WebFetch', 'WebSearch', 'NotebookEdit', 'Task',
    'BashOutput', 'KillShell', 'AskUserQuestion', 'Skill',
    'EnterPlanMode', 'ExitPlanMode', 'ListMcpResources', 'ReadMcpResource',
    'ToolA', 'ToolB', 'ToolC', 'ToolD', 'ToolE', 'ToolF',
  ];
  const desc =
    ' This tool interacts with the environment and returns structured output. '.repeat(40) +
    ' Always prefer it over guessing; results truncate at 30000 chars. '.repeat(10);
  return names.map((n) => ({
    name: n,
    description: `${n}.${desc}`,
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Absolute path' },
        content: { type: 'string' },
        old_string: { type: 'string' },
        new_string: { type: 'string' },
        command: { type: 'string' },
        pattern: { type: 'string' },
        path: { type: 'string' },
      },
    },
  }));
}

interface ArmResult {
  arm: 'off' | 'on';
  task: string;
  model: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  costUSD: number;
  appliedTransforms: Record<string, number>;
  qualityOk: boolean;
  qualityNote: string;
  finalText: string;
  error?: string;
}

let spentUSD = 0;
const results: ArmResult[] = [];

async function runArm(task: Task, transforms: boolean, armName: 'off' | 'on'): Promise<ArmResult> {

  const repoDir = join(tmpdir(), `ctx-ab-${MODEL.replace(/[^a-z0-9]/g, '')}-${task.id}`);
  const src = join(REPO_SRC, task.repo);
  if (!existsSync(repoDir)) {
    cpSync(src, repoDir, { recursive: true });
  } else {
    try {
      execSync('git reset --hard -q HEAD && git clean -fdxq', { cwd: repoDir, stdio: 'pipe' });
    } catch {
      rmSync(repoDir, { recursive: true, force: true });
      cpSync(src, repoDir, { recursive: true });
    }
  }
  if (task.bug) {
    const abs = join(repoDir, task.bug.path);
    const cur = readFileSync(abs, 'utf8');
    if (!cur.includes(task.bug.find)) throw new Error(`bug find introuvable: ${task.bug.path}`);
    writeFileSync(abs, cur.replace(task.bug.find, task.bug.replace));
  }
  await indexRepo(repoDir, store, []);

  const tools = richTools();
  const messages: { role: string; content: unknown }[] = [{ role: 'user', content: task.prompt }];
  const applied: Record<string, number> = {};
  let input = 0, output = 0, cacheRead = 0, cacheWrite = 0;
  let turns = 0;
  let finalText = '';

  let armCost = 0;
  for (let t = 0; t < MAX_TURNS; t++) {
    turns++;
    const body = {
      model: MODEL,
      max_tokens: 2048,
      stream: false,
      system:
        'You are a coding assistant working inside a real open-source repository clone. Use the tools to inspect and modify files. Be concise and prefer Edit over Write for existing files.',
      tools,
      messages,
    };

    const ctx = makeCtx(`${armName}-${task.id}`, transforms);
    const res = await runPipeline(body as unknown as RequestBody, ctx);
    for (const a of res.applied) applied[a.name] = (applied[a.name] ?? 0) + 1;

    const api = await apiCall(res.body as unknown as Record<string, unknown>);
    const u = api.usage ?? {};
    input += u.input_tokens ?? 0;
    output += u.output_tokens ?? 0;
    cacheRead += u.cache_read_input_tokens ?? 0;
    cacheWrite += u.cache_creation_input_tokens ?? 0;

    messages.push({ role: 'assistant', content: api.content });
    const toolUses = api.content.filter((b) => b.type === 'tool_use');
    if (toolUses.length === 0 || api.stop_reason === 'end_turn') {
      finalText = api.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      break;
    }
    const resultsBlocks = toolUses.map((tu) => ({
      type: 'tool_result',
      tool_use_id: tu.id,
      content: execTool(String(tu.name), tu.input ?? {}, repoDir),
    }));
    messages.push({ role: 'user', content: resultsBlocks });

    armCost = costOf(MODEL, {
      input_tokens: input, output_tokens: output,
      cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite,
    });
    if (spentUSD + armCost > BUDGET_USD) {
      console.log('  ⚠ budget atteint');
      break;
    }
  }

  const q = task.quality(repoDir, finalText);
  const costUSD = costOf(MODEL, {
    input_tokens: input, output_tokens: output,
    cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite,
  });
  spentUSD += costUSD;

  return {
    arm: armName, task: task.id, model: MODEL, turns,
    inputTokens: input, outputTokens: output,
    cacheRead, cacheWrite, costUSD,
    appliedTransforms: applied,
    qualityOk: q.ok, qualityNote: q.note,
    finalText: finalText.slice(0, 800),
  };
}

async function main(): Promise<void> {
  if (!API_KEY) {
    console.error('ANTHROPIC_API_KEY requise');
    process.exit(1);
  }
  store = openStore(join(tmpdir(), 'ctx-ab-db'));
  artifacts = new ArtifactStore(join(tmpdir(), 'ctx-ab-artifacts'));

  const selected = TASK_FILTER
    ? TASKS.filter((t) => TASK_FILTER.split(',').includes(t.id))
    : TASKS;

  for (const task of selected) {
    for (const on of [false, true]) {
      if (spentUSD > BUDGET_USD) {
        console.log('budget global atteint, arrêt');
        break;
      }
      const armName = on ? 'ON' : 'OFF';
      process.stdout.write(`[${MODEL}] ${task.id} / ${armName} ... `);
      try {
        const r = await runArm(task, on, on ? 'on' : 'off');
        results.push(r);
        console.log(
          `${r.turns}t in=${r.inputTokens} out=${r.outputTokens} cacheR=${r.cacheRead} ` +
          `$${r.costUSD.toFixed(4)} q=${r.qualityOk ? 'OK' : 'KO'} (${r.qualityNote})`,
        );
      } catch (e) {
        const msg = (e as Error).message.slice(0, 160);
        console.log(`ERREUR ${msg}`);
        results.push({
          arm: on ? 'on' : 'off', task: task.id, model: MODEL, turns: 0,
          inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0,
          costUSD: 0, appliedTransforms: {}, qualityOk: false,
          qualityNote: 'erreur: ' + msg, finalText: '', error: msg,
        });
      }
    }
  }
  store.close();

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const outFile = join('bench', `results-${MODEL.replace(/[^a-z0-9]/g, '')}-${ts}.json`);
  writeFileSync(outFile, JSON.stringify({ model: MODEL, budget: BUDGET_USD, spentUSD, results }, null, 2));
  console.log(`\nrapport: ${outFile} — dépensé ~$${spentUSD.toFixed(3)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

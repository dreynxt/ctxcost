

import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { runPipeline } from '../src/proxy/pipeline.js';
import { estimateBodyTokens } from '../src/transform/util.js';
import { costOf } from '../src/measure/cost.js';
import { openStore } from '../src/store/db.js';
import { ArtifactStore } from '../src/store/artifacts.js';
import { indexRepo } from '../src/index/indexer.js';
import type { PipelineContext, RequestBody } from '../src/types.js';

const REPO = process.argv[2] && !process.argv[2]!.startsWith('--')
  ? process.argv[2]!
  : process.env.CTXCOST_BENCH_REPO ?? process.cwd();
const TASKS = (() => {
  const i = process.argv.indexOf('--tasks');
  return i >= 0 ? Number(process.argv[i + 1]) : 15;
})();
const NO_COMPACT = process.argv.includes('--nocompact');
const APICOUNT = process.argv.includes('--apicount');
const API_KEY = process.env.ANTHROPIC_API_KEY ?? '';
const UPSTREAM = 'https://api.anthropic.com';

async function countTokensApi(body: RequestBody): Promise<number | null> {
  if (!APICOUNT || !API_KEY) return null;
  try {
    const res = await fetch(`${UPSTREAM}/v1/messages/count_tokens`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: body.model,
        messages: body.messages,
        system: body.system,
        tools: body.tools,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { input_tokens?: number };
    return typeof j.input_tokens === 'number' ? j.input_tokens : null;
  } catch {
    return null;
  }
}
const TURNS_PER_TASK = 12;
const MODEL = 'claude-sonnet-5-5';
const OUTPUT_TOKENS_PER_TURN = 1500;
const LINES_MODIFIED_PER_TASK = 30;
const EUR_PER_USD = 0.92;

interface RepoFile {
  abs: string;
  rel: string;
  lines: string[];
}

function collectFiles(): RepoFile[] {
  const out = execSync(
    `find BankKit LocalSPMs -name '*.swift' -not -path '*/Tests/*' -not -path '*/.build/*' | xargs wc -l | awk '$1>200 && $1<1600 {print $2}'`,
    { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const files: RepoFile[] = [];
  for (const rel of out) {
    try {
      const abs = join(REPO, rel);
      const content = readFileSync(abs, 'utf8');
      files.push({ abs, rel, lines: content.split('\n') });
    } catch {
    }
  }
  return files;
}

function systemPrompt(): string {

  return [
    'You are Claude Code, Anthropic\'s official CLI for Claude.',
    'You are an interactive agent that helps users with software engineering tasks.',
    'Use the instructions below and the tools available to you to assist the user.',
    '',
    '# System',
    '- All text you output outside of tool use is displayed to the user.',
    '- You have access to tools for reading files, writing files, running commands.',
    '- When the user asks you to fix a bug, locate the relevant code first.',
    '- Prefer reading files over guessing their contents.',
    '- Be concise in explanations; focus on code changes.',
    '',
    '# Doing tasks',
    '- The user will primarily request you to perform software engineering tasks.',
    '- For each file read, you receive the full content with line numbers.',
    '- For edits, prefer the Edit tool with exact string replacement.',
    '- Run tests after making changes when a test command is available.',
    '- Break down complex tasks into steps and track them with TodoWrite.',
    '',
    '# Tone and style',
    '- Your responses should be short and concise.',
    '- When referencing code, use file_path:line_number format.',
    '- Do not add unnecessary preamble or postamble.',
    '',
    '# Environment',
    'Working directory: ' + REPO,
    'Platform: darwin',
    'You are powered by claude-sonnet-4-5.',
    'Assistant knowledge cutoff is January 2025.',
    '',
    'gitStatus: This is the git status at the start of the conversation.',
    'Current branch: develop',
    '',
    'Here is useful information about the environment:',
    '<env>',
    'Working directory: ' + REPO,
    'Is directory a git repo: Yes',
    'Platform: darwin',
    'OS Version: Darwin 25.4.0',
    'Today\'s date: 2026-12-13',
    '</env>',
    '',
    'IMPORTANT: Refuse to write code or explain code that may be used maliciously.',
    'IMPORTANT: You MUST use the Read tool before editing a file.',
    'IMPORTANT: Always use absolute paths when reading or writing files.',
    '',
    'Here are examples of good tool usage patterns for this codebase.',
    'Example 1: user asks to fix a crash → Read relevant files, identify root cause, Edit, run tests.',
    'Example 2: user asks to add a feature → explore structure with Glob/Grep, read files, implement, test.',
    '',
    'Available tools are listed below with their JSON schemas.',
    'Tool usage is subject to the following rules: parameters must match schema, ids must be unique.',
  ].join('\n');
}

function toolDefs(): { name: string; description: string; input_schema: Record<string, unknown> }[] {

  const names = [
    'Read', 'Write', 'Edit', 'MultiEdit', 'Bash', 'Glob', 'Grep', 'LS',
    'TodoWrite', 'WebFetch', 'WebSearch', 'NotebookEdit', 'Task',
    'BashOutput', 'KillShell', 'AskUserQuestion', 'Skill',
    'EnterPlanMode', 'ExitPlanMode', 'ListMcpResources', 'ReadMcpResource',
    'ToolA', 'ToolB', 'ToolC', 'ToolD', 'ToolE', 'ToolF',
  ];
  const longDesc =
    ' This tool allows the assistant to interact with the user\'s environment. ' +
    'It takes structured parameters and returns structured output. ' +
    'Detailed usage notes: always prefer this tool over guessing; ' +
    'results are truncated at 30000 characters; use offset/limit for large files; ' +
    'errors are returned as JSON with an error type field; ' +
    'the tool respects .gitignore and project conventions automatically. '.repeat(3);
  return names.map((n, i) => ({
    name: n,
    description: `${n} tool.${longDesc} Variant ${i}.`,
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Absolute path to the file' },
        content: { type: 'string', description: 'File content' },
        command: { type: 'string', description: 'Shell command' },
        pattern: { type: 'string', description: 'Search pattern' },
        path: { type: 'string', description: 'Directory path' },
      },
      required: ['file_path'],
    },
  }));
}

function grepOutput(seed: number): string {
  const lines: string[] = [];
  for (let i = 0; i < 220; i++) {
    lines.push(`BankKit/Features/Common/Feature${i % 12}/Sources/File${i}.swift:${(i % 90) + 10}:        let result${i} = service.fetch${i % 7}(param: value${i})`);
  }
  return lines.join('\n');
}

function testOutput(seed: number): string {
  const lines: string[] = ['> xcodebuild test -scheme BankKitTests', 'CompileSwift normal arm64', ''];
  for (let i = 0; i < 500; i++) {
    if (i % 25 === 0) {
      lines.push(`FAIL  Suite${i % 9} > testCase${i}() failed after 0.42s`);
      lines.push(`  XCTAssertEqual failed: ("nil") is not equal to ("value")`);
      lines.push(`    at BankKit/Features/Common/Feature${i % 12}/Sources/Interactor${i % 40}.swift:${i % 200 + 5}`);
    } else {
      lines.push(`Test Case '-[BankKitTests.Suite${i % 9} testCase${i}]' passed (0.0${i % 9}s).`);
    }
  }
  lines.push('Executed 500 tests, with 20 failures (0 unexpected) in 42.1s');
  return lines.join('\n');
}

interface Ctx {
  sessionId: string;
  turn: number;
}

function makeCtx(sessionId: string, turn: number): PipelineContext {
  return {
    sessionId,
    project: 'repo-réel',
    turn,
    model: MODEL,
    config: {
      port: 8787,
      upstream: 'http://localhost',
      transforms: {
        pruneTools: true, dedupeReads: true, compressOutputs: true,
        compactReads: !NO_COMPACT, normalizePrefix: true, enforceFormat: true,
      },
      budgetTokensPerTask: 10_000_000,
      excludedGlobs: [],
      logDir: '/tmp',
      bypass: false,
      shadow: false,
    },
    shadow: false,
    index: store,
    artifacts,
    log: () => {},
  } as PipelineContext;
}

let store: ReturnType<typeof openStore>;
let artifacts: ArtifactStore;
let toolList: ReturnType<typeof toolDefs>;
let sysPrompt: string;

let reqId = 0;
function toolUse(name: string, input: Record<string, unknown>) {
  return { type: 'tool_use', id: `tu_${++reqId}`, name, input };
}
function toolResult(id: string, content: string) {
  return { type: 'tool_result', tool_use_id: id, content };
}

async function runTask(
  taskIdx: number,
  files: RepoFile[],
): Promise<{ off: number; on: number; turns: number }> {
  const sessionId = `real-${taskIdx}`;
  const dir = files[taskIdx % files.length]!.rel.split('/').slice(0, -1).join('/');

  const pool = files.filter((f) => f.rel.startsWith(dir.split('/').slice(0, 3).join('/')));
  const chosen = (pool.length >= 6 ? pool : files)
    .filter((_, i) => i % Math.max(1, Math.floor((pool.length || files.length) / 8)) === taskIdx % 3)
    .slice(0, 8);
  const effective = chosen.length >= 4 ? chosen : files.slice(taskIdx * 7, taskIdx * 7 + 8);

  const messages: NonNullable<RequestBody['messages']> = [
    {
      role: 'user',
      content: `Fix the crash in ${effective[0]!.rel}. The app crashes when opening the detail screen from the list.`,
    },
  ];

  let offTokens = 0;
  let onTokens = 0;

  for (let turn = 1; turn <= TURNS_PER_TASK; turn++) {

    const assistantBlocks: Record<string, unknown>[] = [{ type: 'text', text: `Let me look at the code (turn ${turn}).` }];
    const userBlocks: Record<string, unknown>[] = [];

    const nExchanges = turn === 1 ? 3 : turn % 4 === 0 ? 2 : 1;
    for (let e = 0; e < nExchanges; e++) {
      const pick = effective[(turn * 3 + e * 2) % effective.length]!;
      const isReread = turn >= 8 && e === 0;
      const tu = toolUse('Read', { file_path: pick.abs });
      assistantBlocks.push(tu);
      const content = pick.lines.join('\n');
      userBlocks.push(toolResult(String(tu.id), content));
      void isReread;
    }

    if (turn === 4) {
      const tu = toolUse('Grep', { pattern: 'fetchBeneficiary', path: REPO });
      assistantBlocks.push(tu);
      userBlocks.push(toolResult(String(tu.id), grepOutput(taskIdx)));
    }
    if (turn === 7) {
      const tu = toolUse('Bash', { command: 'xcodebuild test -scheme BankKitTests' });
      assistantBlocks.push(tu);
      userBlocks.push(toolResult(String(tu.id), testOutput(taskIdx)));
    }
    if (turn === 10) {
      const pick = effective[1]!;
      const tu = toolUse('Edit', { file_path: pick.abs, old_string: 'TODO', new_string: 'FIXME' });
      assistantBlocks.push(tu);
      userBlocks.push(toolResult(String(tu.id), 'The file has been updated.'));
    }
    if (turn === TURNS_PER_TASK) {
      const tu = toolUse('Write', { file_path: join(REPO, 'fix.patch'), content: 'patch content' });
      assistantBlocks.push(tu);
      userBlocks.push(toolResult(String(tu.id), 'File written successfully.'));
    }

    messages.push({ role: 'assistant', content: assistantBlocks });
    messages.push({ role: 'user', content: userBlocks });

    const body: RequestBody = {
      model: MODEL,
      max_tokens: 8192,
      stream: true,
      system: sysPrompt,
      tools: toolList,
      messages,
    };

    const before = estimateBodyTokens(body);

    const c = makeCtx(sessionId, turn);
    const res = await runPipeline(body, c);
    if (APICOUNT) {
      const [bApi, aApi] = await Promise.all([countTokensApi(body), countTokensApi(res.body)]);
      if (bApi !== null && aApi !== null) {
        offTokens += bApi;
        onTokens += aApi;
      } else {
        offTokens += before;
        onTokens += estimateBodyTokens(res.body);
      }
    } else {
      offTokens += before;
      onTokens += estimateBodyTokens(res.body);
    }
  }

  return { off: offTokens, on: onTokens, turns: TURNS_PER_TASK };
}

async function main(): Promise<void> {
  console.log(`dépôt: ${REPO}`);
  console.log(`tâches: ${TASKS} × ${TURNS_PER_TASK} tours\n`);

  const files = collectFiles();
  console.log(`${files.length} fichiers swift éligibles (200-1600 lignes)`);

  const indexRoot = join(tmpdir(), 'repo-index-src');
  mkdirSync(indexRoot, { recursive: true });
  const sample = files.filter((_, i) => i % Math.ceil(files.length / 300) === 0).slice(0, 300);
  for (const f of sample) {
    const dest = join(indexRoot, f.rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(f.abs, dest);
  }
  store = openStore(join(tmpdir(), 'repo-index-db'));
  artifacts = new ArtifactStore(join(tmpdir(), 'repo-artifacts'));
  const idx = await indexRepo(indexRoot, store, []);
  console.log(`index: ${idx.files} fichiers, ${idx.symbols} symboles en ${idx.ms} ms\n`);

  toolList = toolDefs();
  sysPrompt = systemPrompt();

  let totalOff = 0;
  let totalOn = 0;
  const perTask: { i: number; off: number; on: number }[] = [];

  for (let t = 0; t < TASKS; t++) {
    const r = await runTask(t, files);
    totalOff += r.off;
    totalOn += r.on;
    perTask.push({ i: t, off: r.off, on: r.on });
    console.log(`tâche ${t + 1}/${TASKS}: ${(r.off / 1000).toFixed(0)}k → ${(r.on / 1000).toFixed(0)}k tokens (${((1 - r.on / r.off) * 100).toFixed(1)}%)`);
  }

  store.close();

  const saved = totalOff - totalOn;
  const pct = (saved / totalOff) * 100;
  const costOff = costOf(MODEL, { input_tokens: totalOff, output_tokens: OUTPUT_TOKENS_PER_TURN * TASKS * TURNS_PER_TASK });
  const costOn = costOf(MODEL, { input_tokens: totalOn, output_tokens: OUTPUT_TOKENS_PER_TURN * TASKS * TURNS_PER_TASK });
  const savedCost = costOff - costOn;

  console.log('\n================ MESURE RÉELLE (repo-réel) ================');
  console.log(`tâches simulées:      ${TASKS} × ${TURNS_PER_TASK} tours`);
  console.log(`tokens entrée OFF:    ${totalOff.toLocaleString()}`);
  console.log(`tokens entrée ON:     ${totalOn.toLocaleString()}`);
  console.log(`tokens économisés:    ${saved.toLocaleString()} (${pct.toFixed(1)}%)`);
  console.log(`coût OFF:             $${costOff.toFixed(2)}`);
  console.log(`coût ON:              $${costOn.toFixed(2)}`);
  console.log(`économie / tâche:     $${(savedCost / TASKS).toFixed(4)} (${(((savedCost / TASKS) * EUR_PER_USD)).toFixed(4)} €)`);
  const countMode = APICOUNT ? 'count_tokens API (exact)' : 'chars/3.5 (estimé)';
  console.log(`tokens / ligne mod.:  ${(totalOn / (TASKS * LINES_MODIFIED_PER_TASK)).toFixed(0)} (ON) vs ${(totalOff / (TASKS * LINES_MODIFIED_PER_TASK)).toFixed(0)} (OFF)`);
  console.log(`comptage:           ${countMode}`);

  console.log('\n--- projection 1 développeur (22 j/mois) ---');
  for (const perDay of [5, 10, 20, 40]) {
    const monthTasks = perDay * 22;
    const monthSavedUSD = (savedCost / TASKS) * monthTasks;
    console.log(`${perDay} tâches/jour → ${monthTasks} tâches/mois : économie $${monthSavedUSD.toFixed(2)} ≈ ${(monthSavedUSD * EUR_PER_USD).toFixed(2)} €`);
  }
  console.log(`\nHypothèses: tokens chars/3.5, sortie 1500 tok/tour, 30 lignes modifiées/tâche,`);
  console.log('Sonnet $3/$15 par M tokens, EUR/USD 0.92. Mesure sur fichiers réels repo-réel.');
  if (NO_COMPACT) console.log('(bras sans compaction)');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { connect } from 'node:net';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  CONFIG_DIR,
  CONFIG_PATH,
  ConfigError,
  defaultConfig,
  loadConfig,
  saveConfig,
  type AppConfig,
} from './config.js';
import { createProxyServer } from './proxy/server.js';
import { CircuitBreaker } from './proxy/breaker.js';
import { JsonlLogger, type RequestLogEntry } from './measure/logger.js';
import { costOf, priceOf } from './measure/cost.js';
import { openStore } from './store/db.js';
import { ArtifactStore } from './store/artifacts.js';
import { indexRepo } from './index/indexer.js';
import {
  FREE_MAX_REPOS,
  LICENSE_PATH,
  checkLicense,
  effectiveConfig,
  installLicense,
  removeLicense,
} from './license/license.js';
import { resolve } from 'node:path';

const USAGE = `ctxcost — local context interceptor for AI coding agents

Usage:
  ctxcost start [--port N] [--upstream URL] [--shadow]
  ctxcost doctor
  ctxcost report [--json]
  ctxcost index <path>
  ctxcost cap [tokens]
  ctxcost bypass [on|off]
  ctxcost license [install <file>|remove|status]
  ctxcost env
  ctxcost run <command> [args...]   start proxy if needed, then run agent with ANTHROPIC_BASE_URL set
  ctxcost setup                     auto-configure detected agents

Configuration: ${CONFIG_PATH}
`;

function parseArgs(argv: string[]): { flags: Map<string, string | true>; positional: string[] } {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq >= 0) {
        flags.set(a.slice(2, eq), a.slice(eq + 1));
      } else if (i + 1 < argv.length && !argv[i + 1]!.startsWith('--')) {
        flags.set(a.slice(2), argv[++i]!);
      } else {
        flags.set(a.slice(2), true);
      }
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

function loadConfigOrExit(): AppConfig {
  try {
    return loadConfig();
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(`config error: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}

const tty = process.stdout.isTTY === true;
const fmtUSD = (x: number): string =>
  '$' + (x < 0.001 ? x.toFixed(6) : x.toFixed(4)).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
const C = {
  dim: tty ? '\x1b[2m' : '',
  green: tty ? '\x1b[32m' : '',
  cyan: tty ? '\x1b[36m' : '',
  yellow: tty ? '\x1b[33m' : '',
  red: tty ? '\x1b[31m' : '',
  reset: tty ? '\x1b[0m' : '',
};

function livePrinter(): { onEntry: (e: RequestLogEntry) => void } {
  let spent = 0;
  let savedUSDTotal = 0;
  let count = 0;
  return {
    onEntry(e) {
      if (typeof e.input !== 'number') return;
      const short = e.model.replace(/^claude-/, '');
      if (e.refused) {
        console.log(`  ${C.cyan}${short}${C.reset}  ${C.red}refused${C.reset} — over your token cap (ctxcost cap)`);
        return;
      }
      if (e.violations && e.violations.length > 0) {
        console.log(`  ${C.cyan}${short}${C.reset}  sent without changes (safety check)`);
        return;
      }
      const cost = costOf(e.model, {
        input_tokens: e.input,
        output_tokens: e.output,
        cache_read_input_tokens: e.cacheRead,
        cache_creation_input_tokens: e.cacheWrite,
      });
      const saved = (e.applied ?? []).reduce((a, x) => a + (x.savedTokens ?? 0), 0);
      const savedUSD = (saved * priceOf(e.model).in) / 1e6;
      spent += cost;
      savedUSDTotal += savedUSD;
      count++;

      const savedPart = savedUSD > 0 ? `  ${C.green}saved ~${fmtUSD(savedUSD)}${C.reset}` : '';
      console.log(
        `  ${C.cyan}${short}${C.reset}  ${fmtUSD(cost)}${savedPart}  ${C.dim}${(e.ms / 1000).toFixed(1)}s${C.reset}`,
      );

      if (count % 10 === 0) {
        const pct = spent + savedUSDTotal > 0 ? (savedUSDTotal / (spent + savedUSDTotal)) * 100 : 0;
        console.log(
          `  ${C.dim}— ${count} requests · ${fmtUSD(spent)} spent · ~${fmtUSD(savedUSDTotal)} saved (${pct.toFixed(0)}%) —${C.reset}`,
        );
      }
    },
  };
}

async function cmdStart(flags: Map<string, string | true>): Promise<void> {
  const { config, notices } = effectiveConfig(loadConfigOrExit());
  const portFlag = flags.get('port');
  if (typeof portFlag === 'string') config.port = Number(portFlag);
  const upFlag = flags.get('upstream');
  if (typeof upFlag === 'string') config.upstream = upFlag.replace(/\/+$/, '');
  if (flags.has('shadow')) config.shadow = true;

  const live = livePrinter();
  const logger = new JsonlLogger(config.logDir, live.onEntry);
  const breaker = new CircuitBreaker();
  const store = openStore(CONFIG_DIR);
  const artifacts = new ArtifactStore(CONFIG_DIR);
  artifacts.purge();
  const server = createProxyServer({ config, logger, breaker, index: store, artifacts });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, '127.0.0.1', resolve);
  });

  console.log(`ctxcost listening on http://127.0.0.1:${config.port}`);
  console.log(`upstream: ${config.upstream}`);
  for (const n of notices) console.log(n);
  console.log(`logs: ${logger.path}`);
  console.log('');
  console.log('Point your agent at the proxy, e.g.:');
  console.log(`  ANTHROPIC_BASE_URL=http://127.0.0.1:${config.port}`);
  console.log('');
  console.log('Each request is logged live below. `ctxcost report` for totals.');

  const shutdown = () => {
    server.close(() => {
      store.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function checkPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = connect({ host: '127.0.0.1', port }, () => {
      srv.destroy();
      resolve(false);
    });
    srv.on('error', () => resolve(true));
    setTimeout(() => {
      srv.destroy();
      resolve(true);
    }, 1500);
  });
}

async function checkUpstream(upstream: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const u = new URL(upstream);
      const sock = connect({ host: u.hostname, port: Number(u.port) || 443 }, () => {
        sock.destroy();
        resolve(true);
      });
      sock.on('error', () => resolve(false));
      setTimeout(() => {
        sock.destroy();
        resolve(false);
      }, 3000);
    } catch {
      resolve(false);
    }
  });
}

function checkWritable(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    const probe = `${dir}/.doctor-probe`;
    writeFileSync(probe, 'ok');
    unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

async function cmdDoctor(): Promise<number> {
  let failures = 0;
  const ok = (label: string, pass: boolean, detail = '') => {
    if (!pass) failures++;
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  };

  let config: AppConfig;
  try {
    config = loadConfig();
    ok('config', true, CONFIG_PATH);
  } catch (e) {
    ok('config', false, e instanceof Error ? e.message : String(e));
    config = defaultConfig();
  }

  ok('port free', await checkPortFree(config.port), `127.0.0.1:${config.port}`);
  ok('upstream reachable', await checkUpstream(config.upstream), config.upstream);
  ok('API key', Boolean(process.env.ANTHROPIC_API_KEY), process.env.ANTHROPIC_API_KEY ? 'set' : 'ANTHROPIC_API_KEY not set');
  ok('log dir writable', checkWritable(config.logDir), config.logDir);
  ok('config dir writable', checkWritable(dirname(CONFIG_PATH)), dirname(CONFIG_PATH));

  const lic = checkLicense();
  ok(
    'license',
    lic.status !== 'invalid',
    lic.status === 'ok'
      ? `${lic.license.payload.plan} — ${lic.license.payload.sub}`
      : lic.status === 'invalid'
        ? lic.reason
        : 'none (free tier)',
  );

  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  return failures === 0 ? 0 : 1;
}

function readLog(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return [];
  const out: Record<string, unknown>[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
    }
  }
  return out;
}

interface AggRow {
  ts: string;
  session: string;
  project: string;
  turn: number;
  model: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  ms: number;
  applied: { name: string; savedTokens: number }[];
  violation: boolean;
  budgetMode?: string;
}

function cmdReport(json: boolean): void {
  const cfg = loadConfigOrExit();
  const lic = checkLicense();
  const tier = lic.status === 'ok' ? `license ${lic.license.payload.plan}` : 'free tier';
  const logPath = `${cfg.logDir}/requests.jsonl`;
  const rows = readLog(logPath) as unknown as AggRow[];

  let input = 0, cacheRead = 0, cacheWrite = 0, output = 0, ms = 0;
  let violations = 0, savedTokens = 0, refused = 0;
  const byModel = new Map<string, { cost: number; savedTokens: number; savedUSD: number }>();
  const sessions = new Set<string>();
  const latencies: number[] = [];

  const perSession = new Map<
    string,
    { turns: number; input: number; cacheRead: number; cacheWrite: number; output: number; cost: number; saved: number; maxTurn: number }
  >();
  const perTransform = new Map<string, { count: number; saved: number }>();
  const perBudgetMode = new Map<string, number>();

  const costOfRow = (r: AggRow) =>
    costOf(r.model, {
      input_tokens: r.input,
      output_tokens: r.output,
      cache_read_input_tokens: r.cacheRead,
      cache_creation_input_tokens: r.cacheWrite,
    });

  for (const r of rows) {
    input += r.input;
    cacheRead += r.cacheRead;
    cacheWrite += r.cacheWrite;
    output += r.output;
    ms += r.ms;
    latencies.push(r.ms);
    if (r.violation) violations++;
    if ((r as { refused?: string }).refused) refused++;
    const cost = costOfRow(r);
    const rowSaved = (r.applied ?? []).reduce((a, x) => a + (x.savedTokens ?? 0), 0);
    const bmEntry = byModel.get(r.model) ?? { cost: 0, savedTokens: 0, savedUSD: 0 };
    bmEntry.cost += cost;
    bmEntry.savedTokens += rowSaved;

    bmEntry.savedUSD += (rowSaved * priceOf(r.model).in) / 1e6;
    byModel.set(r.model, bmEntry);
    sessions.add(r.session);

    const sess = perSession.get(r.session) ?? {
      turns: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0, saved: 0, maxTurn: 0,
    };
    sess.turns++;
    sess.input += r.input;
    sess.cacheRead += r.cacheRead;
    sess.cacheWrite += r.cacheWrite;
    sess.output += r.output;
    sess.cost += cost;
    sess.maxTurn = Math.max(sess.maxTurn, r.turn);
    perSession.set(r.session, sess);

    for (const a of r.applied ?? []) {
      savedTokens += a.savedTokens;
      sess.saved += a.savedTokens;
      const t = perTransform.get(a.name) ?? { count: 0, saved: 0 };
      t.count++;
      t.saved += a.savedTokens;
      perTransform.set(a.name, t);
    }
    const bm = r.budgetMode ?? 'normal';
    perBudgetMode.set(bm, (perBudgetMode.get(bm) ?? 0) + 1);
  }

  const totalCost = [...byModel.values()].reduce((a, b) => a + b.cost, 0);
  const totalSavedUSD = [...byModel.values()].reduce((a, b) => a + b.savedUSD, 0);
  const withoutProxyUSD = totalCost + totalSavedUSD;
  const savedPct = withoutProxyUSD > 0 ? (totalSavedUSD / withoutProxyUSD) * 100 : 0;
  const firstTs = rows.length ? (rows[0] as { ts?: string }).ts : undefined;
  const lastTs = rows.length ? (rows[rows.length - 1] as { ts?: string }).ts : undefined;
  const cacheable = input + cacheRead + cacheWrite;
  const cacheHitRate = cacheable > 0 ? cacheRead / cacheable : 0;
  latencies.sort((a, b) => a - b);
  const p50 = latencies.length ? latencies[Math.floor(latencies.length / 2)]! : 0;
  const p95 = latencies.length ? latencies[Math.floor(latencies.length * 0.95)]! : 0;

  const sessionCosts = [...perSession.values()].map((s) => s.cost);
  const costPerTask = sessionCosts.length ? sessionCosts.reduce((a, b) => a + b, 0) / sessionCosts.length : 0;
  const tokensPerTurn = rows.length ? (input + cacheRead + cacheWrite + output) / rows.length : 0;

  const report = {
    tier,
    period: { from: firstTs ?? null, to: lastTs ?? null },
    requests: rows.length,
    sessions: sessions.size,
    input,
    cacheRead,
    cacheWrite,
    output,
    ms,
    latency: { p50ms: p50, p95ms: p95, meanMs: rows.length ? Math.round(ms / rows.length) : 0 },
    cacheHitRate,
    violations,
    refused,
    savedTokens,
    tokensPerTurn: Math.round(tokensPerTurn),
    costUSD: totalCost,
    costPerTaskUSD: costPerTask,
    estSavedUSD: totalSavedUSD,
    estSavedPct: savedPct,
    estCostWithoutTransformsUSD: withoutProxyUSD,
    byModel: Object.fromEntries(byModel),
    byTransform: Object.fromEntries(perTransform),
    byBudgetMode: Object.fromEntries(perBudgetMode),
    sessionsDetail: [...perSession.entries()].map(([id, s]) => ({
      session: id,
      turns: s.turns,
      costUSD: s.cost,
      tokens: s.input + s.cacheRead + s.cacheWrite + s.output,
      savedTokens: s.saved,
    })),
  };

  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`ctxcost report — ${tier}`);
  if (firstTs && lastTs) console.log(`period:            ${firstTs.slice(0, 10)} → ${lastTs.slice(0, 10)}`);
  console.log(`requests:          ${rows.length}`);
  console.log(`sessions (tasks):  ${sessions.size}`);
  console.log(`input tokens:      ${input.toLocaleString()}`);
  console.log(`cache read:        ${cacheRead.toLocaleString()} (${(cacheHitRate * 100).toFixed(1)}%)`);
  console.log(`cache write:       ${cacheWrite.toLocaleString()}`);
  console.log(`output tokens:     ${output.toLocaleString()}`);
  console.log(`tokens / turn:     ${Math.round(tokensPerTurn).toLocaleString()}`);
  console.log(`latency p50/p95:   ${p50} ms / ${p95} ms`);
  console.log(`violations:        ${violations}`);
  console.log(`budget refusals:   ${refused}`);
  console.log(`tokens saved:      ${savedTokens.toLocaleString()} (est.)`);
  console.log(`total cost:        $${totalCost.toFixed(4)}`);
  console.log(`saved (est.):      ~$${totalSavedUSD.toFixed(4)} (${savedPct.toFixed(1)}%)`);
  console.log(`without transforms: ~$${withoutProxyUSD.toFixed(4)} (est.)`);
  console.log(`cost / task:       $${costPerTask.toFixed(4)}`);
  if (byModel.size > 0) {
    console.log('by model:');
    for (const [m, v] of [...byModel.entries()].sort((a, b) => b[1].cost - a[1].cost)) {
      console.log(
        `  ${m.padEnd(20)} $${v.cost.toFixed(4)}  ~$${v.savedUSD.toFixed(4)} saved  ${v.savedTokens.toLocaleString()} tok`,
      );
    }
  }
  if (perTransform.size > 0) {
    console.log('by transform:');
    for (const [name, t] of [...perTransform.entries()].sort()) {
      console.log(`  ${name.padEnd(16)} ${t.count}×  ~${t.saved.toLocaleString()} tokens`);
    }
  }
  if (perBudgetMode.size > 1) {
    console.log('budget modes:      ' + [...perBudgetMode.entries()].map(([k, v]) => `${k}=${v}`).join(', '));
  }
}

async function cmdIndex(positional: string[]): Promise<void> {
  const target = positional[0] ?? process.cwd();
  const { config, licensed } = effectiveConfig(loadConfigOrExit());
  const store = openStore(CONFIG_DIR);
  try {
    if (!licensed) {
      const abs = resolve(target);
      const others = store.listRepos().filter((r) => r !== abs);
      if (others.length > 0) {
        console.error(
          `free tier: only ${FREE_MAX_REPOS} repo(s) may be indexed. Already indexed: ${others[0]}. ` +
            'Re-index this repo or install a license (ctxcost license install <file>).',
        );
        process.exit(1);
      }
    }
    const started = performance.now();
    const result = await indexRepo(target, store, config.excludedGlobs);
    console.log(
      `indexed ${result.root}: ${result.files} files, ${result.symbols} symbols ` +
        `(${result.changed} re-analyzed, ${result.unchanged} unchanged, ${result.removed} removed) in ${result.ms} ms`,
    );
    void started;
  } finally {
    store.close();
  }
}

function cmdCap(positional: string[]): void {
  const cfg = loadConfigOrExit();
  const show = () =>
    console.log(
      `budgetTokensPerTask: ${cfg.budgetTokensPerTask === 0 ? 'unlimited' : cfg.budgetTokensPerTask}`,
    );
  if (positional.length === 0) {
    show();
    return;
  }
  const n = Number(positional[0]);
  if (!Number.isFinite(n) || n < 0) {
    console.error('cap: expected a positive number of tokens, or 0 for unlimited');
    process.exit(1);
  }
  cfg.budgetTokensPerTask = Math.floor(n);
  saveConfig(cfg);
  show();
}

function cmdBypass(positional: string[]): void {
  const cfg = loadConfigOrExit();
  const arg = positional[0];
  if (arg === 'on') cfg.bypass = true;
  else if (arg === 'off') cfg.bypass = false;
  else if (arg !== undefined) {
    console.error('bypass: expected on|off');
    process.exit(1);
  }
  if (arg !== undefined) saveConfig(cfg);
  console.log(`bypass: ${cfg.bypass ? 'on' : 'off'}`);
}

function cmdLicense(positional: string[]): void {
  const [sub, arg] = positional;
  if (sub === 'install' && arg) {
    const check = installLicense(arg);
    if (check.status !== 'ok') {
      console.error(`license rejected: ${check.status === 'invalid' ? check.reason : 'file not found'}`);
      process.exit(1);
    }
    const p = check.license!.payload;
    console.log(`license installed: ${p.plan} — ${p.sub}, ${p.seats} seat(s)`);
    return;
  }
  if (sub === 'remove') {
    removeLicense();
    console.log('license removed — free tier active');
    return;
  }
  const check = checkLicense();
  if (check.status === 'ok') {
    const p = check.license.payload;
    const exp = p.exp === null ? 'perpetual' : new Date(p.exp).toISOString();
    console.log(`license: ${p.plan} — ${p.sub}`);
    console.log(`seats: ${p.seats} — expires: ${exp}${check.license.inGrace ? ' (GRACE)' : ''}`);
    console.log(`file: ${LICENSE_PATH}`);
  } else if (check.status === 'invalid') {
    console.log(`invalid license: ${check.reason}`);
    console.log('free tier active');
  } else {
    console.log('no license — free tier active');
    console.log(`expected at: ${LICENSE_PATH}`);
    console.log('install: ctxcost license install <file>');
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ensureProxy(config: AppConfig): Promise<void> {
  const up = !(await checkPortFree(config.port));
  if (up) return;
  console.log(`starting ctxcost proxy on 127.0.0.1:${config.port}…`);
  const self = process.argv[1]!;
  const child = spawn(process.execPath, [self, 'start'], { detached: true, stdio: 'ignore' });
  child.unref();
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    if (!(await checkPortFree(config.port))) return;
  }
  console.error('proxy did not start in time — run `ctxcost` in another terminal first');
  process.exit(1);
}

async function cmdRun(positional: string[]): Promise<void> {
  const [bin, ...args] = positional;
  if (!bin) {
    console.error('usage: ctxcost run <command> [args...]  (e.g. ctxcost run claude)');
    process.exit(1);
  }
  const { config } = effectiveConfig(loadConfigOrExit());
  await ensureProxy(config);
  const env = { ...process.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${config.port}` };
  const p = spawn(bin, args, { stdio: 'inherit', env });
  p.on('error', (e) => {
    console.error(`cannot run ${bin}: ${e.message}`);
    process.exit(1);
  });
  p.on('exit', (code) => process.exit(code ?? 0));
}

function cmdSetup(): void {
  const { config } = effectiveConfig(loadConfigOrExit());
  const url = `http://127.0.0.1:${config.port}`;
  const home = homedir();

  const claudeDir = join(home, '.claude');
  const claudeSettings = join(claudeDir, 'settings.json');
  if (existsSync(claudeDir) || existsSync(claudeSettings)) {
    let s: Record<string, unknown> = {};
    try {
      s = JSON.parse(readFileSync(claudeSettings, 'utf8')) as Record<string, unknown>;
    } catch {}
    const env = { ...((s.env as Record<string, string>) ?? {}), ANTHROPIC_BASE_URL: url };
    s.env = env;
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(claudeSettings, JSON.stringify(s, null, 2) + '\n');
    console.log(`Claude Code: set ANTHROPIC_BASE_URL=${url} in ${claudeSettings}`);
  } else {
    console.log('Claude Code: not detected (~/.claude missing) — run `ctxcost setup` again after installing it.');
  }

  console.log('');
  console.log('Other agents — set this env var (or use `ctxcost run <agent>`):');
  console.log(`  export ANTHROPIC_BASE_URL=${url}`);
  console.log('');
  console.log('Cursor / Windsurf: install the Cline or Continue extension inside the IDE');
  console.log('  and set its Anthropic base URL to ' + url);
  console.log('');
  console.log('Zero-config alternative: ctxcost run claude | ctxcost run aider | ctxcost run <any agent>');
}

async function main(): Promise<void> {
  let [cmd, ...rest] = process.argv.slice(2);

  if (cmd !== undefined && cmd.startsWith('--') && cmd !== '--help') {
    rest = [cmd, ...rest];
    cmd = undefined;
  }
  const { flags, positional } = parseArgs(rest);

  switch (cmd) {
    case 'start':
      return cmdStart(flags);
    case 'doctor': {
      const code = await cmdDoctor();
      process.exit(code);
    }
    case 'report':
      return cmdReport(flags.has('json'));
    case 'index':
      return cmdIndex(positional);
    case 'cap':
      return cmdCap(positional);
    case 'bypass':
      return cmdBypass(positional);
    case 'license':
      return cmdLicense(positional);
    case 'env': {
      const cfg = loadConfigOrExit();
      console.log(`export ANTHROPIC_BASE_URL=http://127.0.0.1:${cfg.port}`);
      return;
    }
    case 'run':
      return cmdRun(positional);
    case 'setup':
      return cmdSetup();
    case 'help':
    case '--help':
    case '-h':
      console.log(USAGE);
      return;
    case undefined:

      return cmdStart(flags);
    default:
      console.error(`unknown command: ${cmd}\n`);
      console.log(USAGE);
      process.exit(1);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});

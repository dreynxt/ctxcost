import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { TransformFlags } from './types.js';

export interface AppConfig {
  port: number;
  upstream: string;
  transforms: TransformFlags;
  budgetTokensPerTask: number;
  excludedGlobs: string[];
  logDir: string;
  bypass: boolean;
  shadow: boolean;
}

export const CONFIG_DIR = join(homedir(), '.ctxcost');
export const CONFIG_PATH = join(CONFIG_DIR, 'config.json');

export const DEFAULT_TRANSFORMS: TransformFlags = {
  pruneTools: true,
  dedupeReads: true,
  compressOutputs: false,
  compactReads: false,
  normalizePrefix: true,
  enforceFormat: false,
};

export function defaultConfig(): AppConfig {
  return {
    port: 8787,
    upstream: 'https://api.anthropic.com',
    transforms: { ...DEFAULT_TRANSFORMS },
    budgetTokensPerTask: 0,
    excludedGlobs: [],
    logDir: join(CONFIG_DIR, 'logs'),
    bypass: false,
    shadow: false,
  };
}

export class ConfigError extends Error {}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function reqBool(obj: Record<string, unknown>, key: string, path: string): boolean {
  const v = obj[key];
  if (typeof v !== 'boolean') throw new ConfigError(`${path}.${key} must be a boolean`);
  return v;
}

function optBool(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') throw new ConfigError(`config.${key} must be a boolean`);
  return v;
}

function optNum(obj: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
    throw new ConfigError(`config.${key} must be a number in [${min}, ${max}]`);
  }
  return v;
}

function optStr(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw new ConfigError(`config.${key} must be a string`);
  return v;
}

function optStrArray(obj: Record<string, unknown>, key: string): string[] | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
    throw new ConfigError(`config.${key} must be an array of strings`);
  }
  return v as string[];
}

export function validateConfig(raw: unknown): AppConfig {
  if (!isObj(raw)) throw new ConfigError('config must be a JSON object');
  const cfg = defaultConfig();

  const port = optNum(raw, 'port', 1, 65535);
  if (port !== undefined) cfg.port = port;

  const upstream = optStr(raw, 'upstream');
  if (upstream !== undefined) {
    try {
      const u = new URL(upstream);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('bad scheme');
    } catch {
      throw new ConfigError('config.upstream must be a valid http(s) URL');
    }
    cfg.upstream = upstream.replace(/\/+$/, '');
  }

  const t = raw.transforms;
  if (t !== undefined) {
    if (!isObj(t)) throw new ConfigError('config.transforms must be an object');
    for (const key of Object.keys(DEFAULT_TRANSFORMS) as (keyof TransformFlags)[]) {
      const v = t[key];
      if (v === undefined) continue;
      cfg.transforms[key] = reqBool(t, key, 'config.transforms');
    }
    for (const key of Object.keys(t)) {
      if (!(key in DEFAULT_TRANSFORMS)) {
        throw new ConfigError(`config.transforms.${key} is not a known transform`);
      }
    }
  }

  const budget = optNum(raw, 'budgetTokensPerTask', 0, 100_000_000);
  if (budget !== undefined) cfg.budgetTokensPerTask = budget;

  const globs = optStrArray(raw, 'excludedGlobs');
  if (globs !== undefined) cfg.excludedGlobs = globs;

  const logDir = optStr(raw, 'logDir');
  if (logDir !== undefined) cfg.logDir = logDir;

  const bypass = optBool(raw, 'bypass');
  if (bypass !== undefined) cfg.bypass = bypass;

  const shadow = optBool(raw, 'shadow');
  if (shadow !== undefined) cfg.shadow = shadow;

  return cfg;
}

export function loadConfig(path: string = CONFIG_PATH): AppConfig {
  if (!existsSync(path)) return defaultConfig();
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (e) {
    throw new ConfigError(`cannot read ${path}: ${(e as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new ConfigError(`invalid JSON in ${path}: ${(e as Error).message}`);
  }
  return validateConfig(parsed);
}

export function saveConfig(cfg: AppConfig, path: string = CONFIG_PATH): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(path, JSON.stringify(cfg, null, 2) + '\n');
}

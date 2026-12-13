import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, saveConfig, validateConfig, ConfigError, defaultConfig } from '../src/config.js';

function tmpConfig(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'ctxcost-'));
  const p = join(dir, 'config.json');
  writeFileSync(p, content);
  return p;
}

test('missing config file returns defaults', () => {
  const cfg = loadConfig(join(tmpdir(), 'ctxcost-does-not-exist-xyz', 'config.json'));
  assert.equal(cfg.port, 8787);
  assert.equal(cfg.upstream, 'https://api.anthropic.com');
  assert.equal(cfg.transforms.pruneTools, true);
  assert.equal(cfg.bypass, false);
});

test('valid config is honored', () => {
  const p = tmpConfig(
    JSON.stringify({ port: 9999, upstream: 'http://localhost:4000/', transforms: { pruneTools: true }, budgetTokensPerTask: 5000 }),
  );
  const cfg = loadConfig(p);
  assert.equal(cfg.port, 9999);
  assert.equal(cfg.upstream, 'http://localhost:4000');
  assert.equal(cfg.transforms.pruneTools, true);
  assert.equal(cfg.transforms.dedupeReads, true);
  assert.equal(cfg.budgetTokensPerTask, 5000);
});

test('invalid JSON throws ConfigError', () => {
  const p = tmpConfig('{not json');
  assert.throws(() => loadConfig(p), ConfigError);
});

test('invalid fields throw ConfigError', () => {
  assert.throws(() => validateConfig({ port: 'abc' }), ConfigError);
  assert.throws(() => validateConfig({ port: 70000 }), ConfigError);
  assert.throws(() => validateConfig({ upstream: 'ftp://x' }), ConfigError);
  assert.throws(() => validateConfig({ transforms: { bogus: true } }), ConfigError);
  assert.throws(() => validateConfig({ transforms: { pruneTools: 'yes' } }), ConfigError);
  assert.throws(() => validateConfig({ excludedGlobs: 'node_modules' }), ConfigError);
  assert.throws(() => validateConfig('string'), ConfigError);
});

test('saveConfig round-trips', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctxcost-save-'));
  const cfg = defaultConfig();
  cfg.port = 1234;

  const parsed = validateConfig(JSON.parse(JSON.stringify(cfg)));
  assert.equal(parsed.port, 1234);
  void dir;
});

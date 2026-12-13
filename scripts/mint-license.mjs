#!/usr/bin/env node
import { generateKeyPairSync, sign, createPrivateKey } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const KEY = join(homedir(), '.ctxcost', 'vendor-private.pem');

function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

const args = process.argv.slice(2);
const opt = {};
for (let i = 0; i < args.length; i++) {
  const k = args[i].replace(/^--/, '');
  if (i + 1 < args.length && !args[i + 1].startsWith('--')) opt[k] = args[++i];
  else opt[k] = true;
}

if (!opt.sub || !opt.plan) {
  console.error('usage: mint-license.mjs --sub <id> --plan <pro|team|enterprise> --seats <n> [--days <n>|--never] [--out <file>]');
  process.exit(1);
}
if (!existsSync(KEY)) {
  console.error(`clé privée introuvable : ${KEY}`);
  process.exit(1);
}

const now = Date.now();
const payload = {
  sub: opt.sub,
  plan: opt.plan,
  seats: Number(opt.seats ?? 1),
  iat: now,
  exp: opt.never ? null : now + Number(opt.days ?? 365) * 24 * 3600 * 1000,
};
const key = createPrivateKey(readFileSync(KEY, 'utf8'));
const sig = sign(null, Buffer.from(canonical(payload), 'utf8'), key).toString('base64');
const out = JSON.stringify({ payload, sig }, null, 2) + '\n';
if (opt.out) {
  writeFileSync(opt.out, out);
  console.log(`licence écrite : ${opt.out}`);
} else {
  process.stdout.write(out);
}

import { createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { readFileSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_DIR } from '../config.js';
import type { AppConfig } from '../config.js';
import type { TransformFlags } from '../types.js';
import { VENDOR_PUBLIC_KEY_B64 } from './pubkey.js';

export const LICENSE_PATH = join(CONFIG_DIR, 'license.json');
export const GRACE_MS = 7 * 24 * 3600 * 1000;

export interface LicensePayload {
  sub: string;
  plan: string;
  seats: number;
  iat: number;
  exp: number | null;
}

export interface License {
  payload: LicensePayload;
  inGrace: boolean;
}

export type LicenseCheck =
  | { status: 'none' }
  | { status: 'ok'; license: License }
  | { status: 'invalid'; reason: string };

function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(',')}}`;
}

function isPayload(v: unknown): v is LicensePayload {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.sub === 'string' &&
    typeof p.plan === 'string' &&
    typeof p.seats === 'number' &&
    typeof p.iat === 'number' &&
    (p.exp === null || typeof p.exp === 'number')
  );
}

export function verifyLicenseFile(path: string): LicenseCheck {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return { status: 'none' };
  }
  let parsed: { payload?: unknown; sig?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: 'invalid', reason: 'license JSON invalide' };
  }
  if (!isPayload(parsed.payload) || typeof parsed.sig !== 'string') {
    return { status: 'invalid', reason: 'format de licence invalide' };
  }
  try {
    const key = createPublicKey({
      key: Buffer.from(VENDOR_PUBLIC_KEY_B64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    const ok = cryptoVerify(
      null,
      Buffer.from(canonical(parsed.payload), 'utf8'),
      key,
      Buffer.from(parsed.sig, 'base64'),
    );
    if (!ok) return { status: 'invalid', reason: 'signature invalide' };
  } catch {
    return { status: 'invalid', reason: 'unreadable key or signature' };
  }

  const p = parsed.payload;
  if (p.exp !== null && Date.now() > p.exp + GRACE_MS) {
    return { status: 'invalid', reason: 'license expired (7-day grace period exceeded)' };
  }
  return { status: 'ok', license: { payload: p, inGrace: p.exp !== null && Date.now() > p.exp } };
}

export function checkLicense(): LicenseCheck {
  return verifyLicenseFile(LICENSE_PATH);
}

export function installLicense(src: string): LicenseCheck {
  const check = verifyLicenseFile(src);
  if (check.status !== 'ok') return check;
  mkdirSync(CONFIG_DIR, { recursive: true });
  copyFileSync(src, LICENSE_PATH);
  return check;
}

export function removeLicense(): void {
  rmSync(LICENSE_PATH, { force: true });
}

export const FREE_TRANSFORMS: (keyof TransformFlags)[] = [
  'pruneTools',
  'dedupeReads',
  'normalizePrefix',
];
export const PREMIUM_TRANSFORMS: (keyof TransformFlags)[] = [
  'compressOutputs',
  'compactReads',
  'enforceFormat',
];
export const FREE_MAX_REPOS = 1;

export interface EffectiveConfig {
  config: AppConfig;
  licensed: boolean;
  notices: string[];
}

export function effectiveConfig(cfg: AppConfig): EffectiveConfig {
  const check = checkLicense();
  if (check.status === 'ok') {
    const p = check.license.payload;
    const grace = check.license.inGrace ? ' (grace period)' : '';
    return {
      config: cfg,
      licensed: true,
      notices: [`license ${p.plan} — ${p.sub}, ${p.seats} seat(s)${grace}`],
    };
  }
  if (check.status === 'invalid') {

    return freeTier(cfg, [`invalid license: ${check.reason} — free tier applied`]);
  }
  return freeTier(cfg, []);
}

function freeTier(cfg: AppConfig, extra: string[]): EffectiveConfig {
  const transforms = { ...cfg.transforms };
  const disabled: string[] = [];
  for (const k of PREMIUM_TRANSFORMS) {
    if (transforms[k]) {
      transforms[k] = false;
      disabled.push(k);
    }
  }
  const enabled = FREE_TRANSFORMS.filter((k) => transforms[k]);
  const notices = [...extra];
  if (disabled.length > 0) {
    notices.push(
      `free tier: premium transforms disabled (${disabled.join(', ')}) — ` +
        `pick up to ${FREE_TRANSFORMS.length} of ${FREE_TRANSFORMS.join(', ')}`,
    );
  }
  if (enabled.length === 0) {
    notices.push(
      `free tier: no transforms active — enable up to ${FREE_TRANSFORMS.length} ` +
        `(${FREE_TRANSFORMS.join(', ')}) or install a license (ctxcost license install <file>)`,
    );
  }
  return { config: { ...cfg, transforms }, licensed: false, notices };
}

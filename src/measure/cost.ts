import type { Usage } from '../types.js';

export interface Price {
  in: number;
  out: number;
  crMult: number;
  cwMult: number;

  inHigh?: number;
  outHigh?: number;
  crHigh?: number;
}

export const PRICES: Record<string, Price> = {

  'claude-opus-5-5': { in: 4, out: 20, crMult: 0.05, cwMult: 1.25 },
  'claude-opus-5': { in: 5, out: 25, crMult: 0.1, cwMult: 1.25 },
  'claude-opus-4-8': { in: 5, out: 25, crMult: 0.1, cwMult: 1.25 },
  'claude-opus-4-7': { in: 5, out: 25, crMult: 0.1, cwMult: 1.25 },
  'claude-opus-4-6': { in: 5, out: 25, crMult: 0.1, cwMult: 1.25 },
  'claude-opus-4-5': { in: 5, out: 25, crMult: 0.1, cwMult: 1.25 },
  'claude-opus-4-1': { in: 15, out: 75, crMult: 0.1, cwMult: 1.25 },
  'claude-opus-4': { in: 15, out: 75, crMult: 0.1, cwMult: 1.25 },

  'claude-sonnet-5-5': { in: 2, out: 10, crMult: 0.05, cwMult: 1.25 },
  'claude-sonnet-5': { in: 2, out: 10, crMult: 0.1, cwMult: 1.25 },
  'claude-sonnet-4-6': { in: 3, out: 15, crMult: 0.1, cwMult: 1.25 },
  'claude-sonnet-4-5': { in: 3, out: 15, crMult: 0.1, cwMult: 1.25 },
  'claude-sonnet-4': { in: 3, out: 15, crMult: 0.1, cwMult: 1.25 },

  'claude-haiku-5-5': {
    in: 0.1, out: 0.5, crMult: 0.01, cwMult: 1.25,
    inHigh: 0.5, outHigh: 2.5, crHigh: 0.05,
  },
  'claude-haiku-4-5': { in: 1, out: 5, crMult: 0.1, cwMult: 1.25 },
  'claude-fable': { in: 8, out: 40, crMult: 0.025, cwMult: 1.25 },
};

const FALLBACK = { in: 3, out: 15, crMult: 0.1, cwMult: 1.25 };

export function priceOf(model: string): Price {
  const m = model.toLowerCase();
  for (const [k, v] of Object.entries(PRICES)) {
    if (m.includes(k)) return v;
  }
  return FALLBACK;
}

export function costOf(model: string, u: Usage): number {
  const p = priceOf(model);
  const input = u.input_tokens ?? 0;
  const output = u.output_tokens ?? 0;
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const cacheWrite = u.cache_creation_input_tokens ?? 0;

  const promptTokens = input + cacheRead + cacheWrite;
  const high = p.inHigh !== undefined && promptTokens > 100_000;
  const inPrice = high ? p.inHigh! : p.in;
  const outPrice = high ? p.outHigh! : p.out;
  const crPrice = (high ? p.crHigh ?? p.crMult : p.crMult) * inPrice;

  return (
    (input * inPrice + output * outPrice + cacheRead * crPrice + cacheWrite * inPrice * p.cwMult) / 1e6
  );
}

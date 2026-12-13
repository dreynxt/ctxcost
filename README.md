<p align="center">
  <b>English</b> · <a href="docs/i18n/README.fr.md">Français</a> · <a href="docs/i18n/README.es-ES.md">Español</a> · <a href="docs/i18n/README.de-DE.md">Deutsch</a> · <a href="docs/i18n/README.zh-CN.md">简体中文</a> · <a href="docs/i18n/README.ja-JP.md">日本語</a>
</p>

<p align="center">
  <b>ctxcost</b> — cut your Anthropic API bill <b>80–90%</b>.<br>
  <sub>Measured on the real API. Not estimated. Not promised.</sub>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/client-MIT-blue.svg" alt="client MIT"></a>
  <a href="LICENSE-ENGINE"><img src="https://img.shields.io/badge/engine-FSL--1.1--MIT-orange.svg" alt="engine FSL-1.1-MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg" alt="node >=20">
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey.svg" alt="platforms">
</p>

A localhost proxy between your AI coding agent and the Anthropic API.
It **measures everything** — always free — and optionally **rewrites requests**
to remove token waste: duplicate file reads, uncacheable prefixes, oversized
tool outputs. Deterministic transforms, hard safety invariants, zero telemetry.

```
your agent → 127.0.0.1:8787 (ctxcost) → api.anthropic.com
```

## Proof — real numbers, real API

Full methodology, per-task data and transcripts: **[REPORT.md](REPORT.md)**.

| | |
|---|---|
| input tokens sent upstream | **−89%** *(exact `count_tokens`)* |
| API cost per task | **−78% to −90%** by model |
| agent answer quality | **preserved** — 15 tasks × 3 models, every regression found → fixed → re-verified |
| longest session tested | 25 turns, 875-file repo → **−89% cost**, identical answer |
| proxy overhead | **p95 = 0.1 ms** |

The validation campaign itself found **3 real transform bugs** — the A/B
harness exists because "should be safe" is not a result.

## See it

```bash
$ ctxcost report
requests:          143
sessions (tasks):  12
input tokens:      412,003
cache read:        1,204,551 (74.3%)
cout total:        $0.87
cout / tâche:      $0.0725
par transformation:
  dedupe           89×  ~214,000 tokens
  prefix           143×  ~98,000 tokens
```

## Quickstart — one command

```bash
npx @polymerix-labs/ctxcost
```

That's it — the proxy starts on `127.0.0.1:8787`. Then point your agent at it:

```bash
ctxcost env                        # prints the export line for your shell
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
# ANTHROPIC_API_KEY unchanged — use your agent normally
```

ctxcost only sees traffic that goes through `ANTHROPIC_BASE_URL` — agents that call the Anthropic API directly. Agents with their own backend cannot be intercepted (no custom base URL on their side):

| Agent | Works? | How |
|---|---|---|
| Claude Code | yes | `ctxcost env` → paste in your shell, then `claude` |
| Aider, Cline, Continue, Roo Code, Kilo Code, OpenCode, custom scripts | yes | set `ANTHROPIC_BASE_URL` |
| Cursor | partial | native Claude traffic goes through Cursor's servers — install the **Cline** or **Continue** extension inside Cursor and point it at ctxcost |
| Windsurf | partial | same — Cascade can't be redirected; use **Cline/Continue** inside Windsurf |
| Devin | no | closed backend, no custom endpoint |

```bash
ctxcost report                    # what did it save?
ctxcost index ~/code/your-repo    # optional: smarter transforms
ctxcost start --shadow            # preview transforms WITHOUT applying them
ctxcost doctor                    # environment checks
```

## Who it's for

- Heavy users of **Claude Code / Anthropic API agents** on large repos —
  long sessions, many file reads, big tool outputs.
- Teams that want **per-task cost visibility** before optimizing anything.
- Anyone who wants a **measurement layer** with zero behavior change
  (`--shadow`, `bypass on`).

Not for you if: you want a hosted SaaS, non-Anthropic providers (yet),
or a GUI. This is a local proxy — nothing leaves your machine except the
requests your agent already sends.

## How it works

Fixed pipeline of pure, deterministic transforms — each toggleable in
`~/.ctxcost/config.json`:

| transform | what it does | tier |
|---|---|---|
| `pruneTools` | drops tool definitions the agent never calls | free |
| `dedupeReads` | collapses repeated file reads into a reference | free |
| `normalizePrefix` | stabilizes the prompt prefix → more cache hits | free |
| `compressOutputs` | truncates oversized tool results (head+tail) | pro |
| `compactReads` | replaces huge first-reads with symbol skeletons | pro |
| `enforceFormat` | constrains output format for patch-style agents | pro |
| `budget` | per-task token ceiling + degradation ladder | off by default (`ctxcost cap N`) |

**Free**: full measurement + up to 3 transforms + 1 indexed repo.
**Pro**: all transforms, multi-repo. Offline Ed25519 license
(`ctxcost license install <file>`) — no phone-home, 7-day grace.

## Safety model

A proxy that sees your code must be auditable. Guarantees:

- **Nothing leaves the machine** except the relayed request to the upstream
  you already use. No telemetry, no ctxcost backend exists.
- **Fail-open everywhere**: any transform error → original body relayed.
- **Invariants verified before emission**: paired `tool_use`/`tool_result` ids,
  images, `max_tokens`, `stream` — violation → original relayed.
- **400 ms pipeline budget** + circuit breaker (3 failures → 60 s bypass).
- **Client MIT / engine FSL-1.1-MIT** — read every line:
  [SECURITY.md](SECURITY.md) · `src/transform/LICENSE` · `src/index/LICENSE`

## Commands

| command | role |
|---|---|
| `start [--port N] [--upstream URL] [--shadow]` | run the proxy |
| `index <path>` | incremental repo index (symbols → SQLite) |
| `report [--json]` | tokens/turn, cache rate, cost/task, savings per transform |
| `cap [tokens]` | per-task budget ceiling |
| `bypass [on\|off]` | disable transforms (measure only) |
| `license [install <f>\|remove\|status]` | pro license |
| `env` | print the `ANTHROPIC_BASE_URL` export line |
| `run <cmd> [args]` | start proxy if needed, then run any agent with the env set |
| `setup` | auto-configure detected agents (Claude Code settings) |
| `doctor` | environment checks |

## Honest limits

- Savings scale with workload: heavy read loops benefit most; short
  single-shot prompts benefit little (measurement still works).
- `compress`/`compact` truncate tool outputs — the agent may re-read for
  full context; A/B data shows no quality loss, your mileage may vary.
- Anthropic Messages API only. Other providers: not yet.
- `report` costs use Anthropic's published pricing (verified Dec 2026) —
  your console invoice is the truth.

## Development

```bash
npm install && npm run build
npm test                # 29 tests: unit + properties + invariants + fuzz
npm run bench:latency   # proxy overhead
npm run bench:ab        # synthetic A/B campaign
```

`src/proxy` `src/measure` `src/store` `src/license` — MIT ·
`src/transform` `src/index` — FSL-1.1-MIT · `bench/` — the A/B harness
behind REPORT.md.

## License

MIT for the client — [LICENSE](LICENSE) ·
FSL-1.1-MIT for the transform/index engine — [LICENSE-ENGINE](LICENSE-ENGINE)
(readable, modifiable, converts to MIT 2 years after each release).

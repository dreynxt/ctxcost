<p align="center">
  <a href="../../README.md">English</a> · <a href="README.fr.md">Français</a> · <a href="README.es-ES.md">Español</a> · <a href="README.de-DE.md">Deutsch</a> · <b>简体中文</b> · <a href="README.ja-JP.md">日本語</a>
</p>

<p align="center">
  <b>ctxcost</b> — 将您的 Anthropic API 账单降低 <b>80–90%</b>。<br>
  <sub>在真实 API 上实测。非估算。非承诺。</sub>
</p>

<p align="center">
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/client-MIT-blue.svg" alt="client MIT"></a>
  <a href="../../LICENSE-ENGINE"><img src="https://img.shields.io/badge/engine-FSL--1.1--MIT-orange.svg" alt="engine FSL-1.1-MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg" alt="node >=20">
</p>

一个位于 AI 编程代理与 Anthropic API 之间的本地代理。
它**全程测量**——始终免费——并可选择性地**重写请求**以消除 token 浪费：
重复的文件读取、不可缓存的前缀、过大的工具输出。确定性变换、严格的安全
不变量、零遥测。

```
你的代理 → 127.0.0.1:8787 (ctxcost) → api.anthropic.com
```

## 实测数据 — 真实数字，真实 API

完整方法论、逐任务数据与转录：**[REPORT.md](../../REPORT.md)** *(英文)*。

| | |
|---|---|
| 上行输入 token | **−89%** *(精确 count_tokens 测量)* |
| 单任务 API 成本 | **−78% 至 −90%**（视模型而定） |
| 回答质量 | **保持** — 15 个任务 × 3 个模型，发现的每个回归都已定位、修复并复验 |
| 最长会话 | 875 文件仓库 25 轮 → **成本 −89%**，回答完全一致 |
| 代理额外延迟 | **p95 = 0.1 ms** |

验证活动本身发现了**3 个真实的变换 bug**——A/B 测试框架的存在正是因为
"应该是安全的"不是一个结论。

## 快速开始 — 一条命令

```bash
npx @polymerix-labs/ctxcost
```

就这样——代理在 `127.0.0.1:8787` 启动。然后把你的代理指向它：

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
# ANTHROPIC_API_KEY 不变 — 正常使用你的代理
```

```bash
ctxcost report                    # 节省了多少
ctxcost index ~/code/你的仓库      # 可选：更智能的变换
ctxcost start --shadow            # 预览变换（不应用）
ctxcost doctor                    # 环境检查
```

## 适合谁

- 在大型仓库上高强度使用 **Claude Code / Anthropic API 代理**的人——
  长会话、大量文件读取、大型工具输出。
- 想在优化前先获得**逐任务成本可见性**的团队。
- 想要**测量层**且不改变行为的人（`--shadow`、`bypass on`）。

不适合：想要托管 SaaS、非 Anthropic 提供商（暂不支持）或 GUI 的用户。
这是本地代理——除代理本来就要发送的请求外，没有任何数据离开你的机器。

## 工作原理

固定管道的纯确定性变换——每个都可在 `~/.ctxcost/config.json` 中单独开关：

| 变换 | 作用 | 层级 |
|---|---|---|
| `pruneTools` | 移除代理从不调用的工具定义 | 免费 |
| `dedupeReads` | 合并重复的文件读取 | 免费 |
| `normalizePrefix` | 稳定提示前缀 → 更多缓存命中 | 免费 |
| `compressOutputs` | 截断过大的工具输出（头+尾） | 专业版 |
| `compactReads` | 用符号骨架替换超大首次读取 | 专业版 |
| `enforceFormat` | 限制输出格式（patch 类代理） | 专业版 |
| `budget` | 单任务 token 上限 + 降级 | 默认关闭 (`ctxcost cap N`) |

**免费版**：完整测量 + 3 个变换 + 1 个已索引仓库。
**专业版**：全部变换、多仓库。离线 Ed25519 许可证
（`ctxcost license install <文件>`）——无回传，7 天宽限期。

## 安全模型

能看到你代码的代理必须可审计。保证：

- **没有任何数据离开机器**，除了转发到你本来就使用的上游的请求。
  无遥测，不存在 ctxcost 后端。
- **处处 fail-open**：任何变换错误 → 转发原始请求体。
- **发出前验证不变量**：配对的 `tool_use`/`tool_result` id、
  图片、`max_tokens`、`stream` — 违规 → 转发原始内容。
- **400ms 管道预算** + 熔断器（3 次失败 → 60 秒旁路）。
- **客户端 MIT / 引擎 FSL-1.1-MIT** — 每一行都可读：
  [SECURITY.md](../../SECURITY.md) · `src/transform/LICENSE` · `src/index/LICENSE`

## 命令

| 命令 | 作用 |
|---|---|
| `start [--port N] [--upstream URL] [--shadow]`（或直接 `ctxcost`） | 启动代理 |
| `index <path>` | 仓库增量索引（符号 → SQLite） |
| `report [--json]` | token/轮、缓存率、单任务成本、节省量 |
| `cap [tokens]` | 单任务预算上限 |
| `bypass [on\|off]` | 关闭变换（仅测量） |
| `license [install <f>\|remove\|status]` | 专业版许可证 |
| `doctor` | 环境检查 |

## 诚实的局限

- 节省取决于工作负载：密集读取循环受益最大；短单次提示收益较小
  （测量仍然有效）。
- `compress`/`compact` 会截断工具输出——代理可能需要重新读取获取完整
  上下文；A/B 数据未显示质量损失，但你的情况可能不同。
- 仅支持 Anthropic Messages API。其他提供商：暂不支持。
- `report` 成本使用 Anthropic 公布价格（2026 年 12 月核实）——
  你的控制台账单才是最终依据。

## 开发

```bash
npm install && npm run build
npm test                # 29 个测试：单元 + 属性 + 不变量 + fuzz
npm run bench:latency   # 代理开销
npm run bench:ab        # 合成 A/B 活动
```

`src/proxy` `src/measure` `src/store` `src/license` — MIT ·
`src/transform` `src/index` — FSL-1.1-MIT · `bench/` — REPORT.md 背后的
A/B 测试框架。

## 许可证

客户端 MIT — [LICENSE](../../LICENSE) ·
引擎 FSL-1.1-MIT — [LICENSE-ENGINE](../../LICENSE-ENGINE)
（可读、可改、每个版本发布 2 年后自动转为 MIT）。

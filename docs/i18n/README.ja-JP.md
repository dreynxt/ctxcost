<p align="center">
  <a href="../../README.md">English</a> · <a href="README.fr.md">Français</a> · <a href="README.es-ES.md">Español</a> · <a href="README.de-DE.md">Deutsch</a> · <a href="README.zh-CN.md">简体中文</a> · <b>日本語</b>
</p>

<p align="center">
  <b>ctxcost</b> — Anthropic API の請求を <b>80–90%</b> 削減。<br>
  <sub>実際の API で計測。推定ではなく。約束ではなく。</sub>
</p>

<p align="center">
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/client-MIT-blue.svg" alt="client MIT"></a>
  <a href="../../LICENSE-ENGINE"><img src="https://img.shields.io/badge/engine-FSL--1.1--MIT-orange.svg" alt="engine FSL-1.1-MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg" alt="node >=20">
</p>

AI コーディングエージェントと Anthropic API の間に置くローカルプロキシ。
**すべてを計測**——常に無料——し、必要に応じてリクエストを**書き換えて**
トークンの浪費を除去します：重複するファイル読み取り、キャッシュ不可の
プレフィックス、過大なツール出力。決定論的な変換、厳格な安全不変条件、
テレメトリゼロ。

```
エージェント → 127.0.0.1:8787 (ctxcost) → api.anthropic.com
```

## 実証 — 実数値、実 API

完全な方法論、タスク別データ、トランスクリプト：**[REPORT.md](../../REPORT.md)** *(英語)*。

| | |
|---|---|
| 送信された入力トークン | **−89%** *(正確な count_tokens 計測)* |
| タスクあたりの API コスト | モデルにより **−78%〜−90%** |
| 回答品質 | **維持** — 15 タスク × 3 モデル、発見されたすべてのリグレッションを修正・再検証 |
| 最長セッション | 875 ファイルのリポジトリで 25 ターン → **コスト −89%**、回答は同一 |
| プロキシの追加レイテンシ | **p95 = 0.1 ms** |

検証キャンペーン自体が**3 つの実際の変換バグ**を発見しました——
「安全なはず」は結果ではない、というのが A/B ハーネスの存在理由です。

## クイックスタート — ワンコマンド

```bash
npx @polymerix-labs/ctxcost
```

これだけ——プロキシが `127.0.0.1:8787` で起動します。エージェントを向けるだけ：

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
# ANTHROPIC_API_KEY はそのまま — 普通にエージェントを使う
```

```bash
ctxcost report                    # 節約額の確認
ctxcost index ~/code/your-repo    # オプション：より賢い変換
ctxcost start --shadow            # 変換を適用せずプレビュー
ctxcost doctor                    # 環境チェック
```

## 対象ユーザー

- 大規模リポジトリで **Claude Code / Anthropic API エージェント**を
  ヘビーに使う人——長いセッション、多数のファイル読み取り、大きなツール出力。
- 最適化の前に**タスク別コストの可視化**が欲しいチーム。
- 動作を変えずに**計測レイヤー**だけ欲しい人（`--shadow`、`bypass on`）。

向いていない人：ホスト型 SaaS、Anthropic 以外のプロバイダー（未対応）、
GUI が欲しい人。これはローカルプロキシ——エージェントが既に送るリクエスト
以外、マシンから何も出ません。

## 仕組み

純粋で決定論的な変換の固定パイプライン——各変換は
`~/.ctxcost/config.json` で個別に切替可能：

| 変換 | 効果 | ティア |
|---|---|---|
| `pruneTools` | 呼ばれないツール定義を削除 | 無料 |
| `dedupeReads` | 重複するファイル読み取りを統合 | 無料 |
| `normalizePrefix` | プレフィックスを安定化 → キャッシュヒット増 | 無料 |
| `compressOutputs` | 過大なツール出力を切り詰め（先頭+末尾） | プロ |
| `compactReads` | 巨大な初回読み取りをシンボル骨格に置換 | プロ |
| `enforceFormat` | 出力フォーマットを制約（パッチ系エージェント） | プロ |
| `budget` | タスク別トークン上限 + 段階的劣化 | デフォルト無効 (`ctxcost cap N`) |

**無料**：完全な計測 + 3 変換 + インデックス済みリポジトリ 1 つ。
**プロ**：全変換、マルチリポジトリ。オフライン Ed25519 ライセンス
（`ctxcost license install <ファイル>`）——外部通信なし、7 日の猶予期間。

## セキュリティモデル

コードを見るプロキシは監査可能でなければなりません。保証：

- **マシンから何も出ない**——既に使っているアップストリームへの転送
  リクエストを除く。テレメトリなし、ctxcost のバックエンドは存在しない。
- **すべて fail-open**：変換エラー → 元のボディをそのまま転送。
- **送信前に不変条件を検証**：ペアの `tool_use`/`tool_result` id、
  画像、`max_tokens`、`stream` — 違反 → 元を転送。
- **400ms パイプライン予算** + サーキットブレーカー（3 回失敗 → 60 秒バイパス）。
- **クライアント MIT / エンジン FSL-1.1-MIT** — 全行を読めます：
  [SECURITY.md](../../SECURITY.md) · `src/transform/LICENSE` · `src/index/LICENSE`

## コマンド

| コマンド | 役割 |
|---|---|
| `start [--port N] [--upstream URL] [--shadow]`（または `ctxcost` のみ） | プロキシ起動 |
| `index <path>` | リポジトリの増分インデックス（シンボル → SQLite） |
| `report [--json]` | トークン/ターン、キャッシュ率、タスク別コスト、節約量 |
| `cap [tokens]` | タスク別予算上限 |
| `bypass [on\|off]` | 変換を無効化（計測のみ） |
| `license [install <f>\|remove\|status]` | プロライセンス |
| `doctor` | 環境チェック |

## 正直な限界

- 節約量はワークロード依存：読み取り集約型ループが最も恩恵を受け、
  短い単発プロンプトはほとんど変わらない（計測は有効）。
- `compress`/`compact` はツール出力を切り詰めます——完全なコンテキストには
  エージェントが再読み取りする場合があります。A/B データでは品質低下は
  見られませんが、ケースにより異なります。
- Anthropic Messages API のみ。他プロバイダー：未対応。
- `report` のコストは Anthropic 公表価格（2026 年 12 月検証）を使用——
  コンソールの請求が最終的な真実です。

## 開発

```bash
npm install && npm run build
npm test                # 29 テスト：単体 + プロパティ + 不変条件 + fuzz
npm run bench:latency   # プロキシのオーバーヘッド
npm run bench:ab        # 合成 A/B キャンペーン
```

`src/proxy` `src/measure` `src/store` `src/license` — MIT ·
`src/transform` `src/index` — FSL-1.1-MIT · `bench/` — REPORT.md を支える
A/B ハーネス。

## ライセンス

クライアントは MIT — [LICENSE](../../LICENSE) ·
エンジンは FSL-1.1-MIT — [LICENSE-ENGINE](../../LICENSE-ENGINE)
（読み取り・改変可能、各バージョン公開から 2 年後に MIT へ移行）。

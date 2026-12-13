<p align="center">
  <a href="../../README.md">English</a> · <a href="README.fr.md">Français</a> · <a href="README.es-ES.md">Español</a> · <b>Deutsch</b> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja-JP.md">日本語</a>
</p>

<p align="center">
  <b>ctxcost</b> — senken Sie Ihre Anthropic-API-Rechnung um <b>80–90 %</b>.<br>
  <sub>An der echten API gemessen. Nicht geschätzt. Nicht versprochen.</sub>
</p>

<p align="center">
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/client-MIT-blue.svg" alt="client MIT"></a>
  <a href="../../LICENSE-ENGINE"><img src="https://img.shields.io/badge/engine-FSL--1.1--MIT-orange.svg" alt="engine FSL-1.1-MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg" alt="node >=20">
</p>

Ein lokaler Proxy zwischen Ihrem KI-Coding-Agenten und der Anthropic API.
Er **misst alles** — immer kostenlos — und **schreibt optional Requests um**,
um Token-Verschwendung zu entfernen: doppelte Datei-Lesevorgänge,
nicht cachebare Präfixe, zu große Tool-Ausgaben. Deterministische
Transformationen, strenge Sicherheitsinvarianten, null Telemetrie.

```
Ihr Agent → 127.0.0.1:8787 (ctxcost) → api.anthropic.com
```

## Der Beweis — echte Zahlen, echte API

Vollständige Methodik, Daten pro Aufgabe und Transkripte: **[REPORT.md](../../REPORT.md)** *(auf Englisch)*.

| | |
|---|---|
| gesendete Input-Tokens | **−89 %** *(exakte count_tokens-Messung)* |
| API-Kosten pro Aufgabe | **−78 % bis −90 %** je nach Modell |
| Antwortqualität | **erhalten** — 15 Aufgaben × 3 Modelle, jede gefundene Regression → behoben → erneut verifiziert |
| längste Session | 25 Runden, 875-Dateien-Repo → **−89 % Kosten**, identische Antwort |
| Proxy-Overhead | **p95 = 0,1 ms** |

Die Validierungskampagne fand **3 echte Transform-Bugs** — das A/B-Harness
existiert, weil „sollte sicher sein" kein Ergebnis ist.

## Schnellstart — ein Befehl

```bash
npx @polymerix-labs/ctxcost
```

Das ist alles — der Proxy startet auf `127.0.0.1:8787`. Dann Agent umbiegen:

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
# ANTHROPIC_API_KEY unverändert — Agent normal weiter nutzen
```

```bash
ctxcost report                    # was hat es gespart?
ctxcost index ~/code/ihr-repo     # optional: smartere Transformationen
ctxcost start --shadow            # VORSCHAU ohne Anwendung
ctxcost doctor                    # Umgebungschecks
```

## Für wen

- Intensive Nutzer von **Claude Code / Anthropic-API-Agenten** auf großen
  Repos — lange Sessions, viele Lesevorgänge, große Tool-Ausgaben.
- Teams, die **Kosten pro Aufgabe** sehen wollen, bevor sie optimieren.
- Alle, die eine **Mesebene** ohne Verhaltensänderung wollen
  (`--shadow`, `bypass on`).

Nichts für Sie, wenn: Sie einen gehosteten SaaS wollen, andere Provider als
Anthropic (noch nicht) oder eine GUI. Das ist ein lokaler Proxy — nichts
verlässt Ihren Rechner außer den Requests, die Ihr Agent ohnehin sendet.

## Wie es funktioniert

Feste Pipeline reiner, deterministischer Transformationen — jede einzeln
schaltbar in `~/.ctxcost/config.json`:

| Transformation | Effekt | Tier |
|---|---|---|
| `pruneTools` | entfernt nie aufgerufene Tool-Definitionen | free |
| `dedupeReads` | dedupliziert wiederholte Datei-Lesevorgänge | free |
| `normalizePrefix` | stabilisiert Präfix → mehr Cache-Hits | free |
| `compressOutputs` | kürzt große Tool-Ausgaben (Kopf+Ende) | pro |
| `compactReads` | ersetzt riesige Erst-Lesevorgänge durch Skelette | pro |
| `enforceFormat` | beschränkt Ausgabeformat (Patch-Agenten) | pro |
| `budget` | Token-Decke pro Aufgabe + Degradation | standardmäßig aus (`ctxcost cap N`) |

**Free**: volle Messung + 3 Transformationen + 1 indexiertes Repo.
**Pro**: alle Transformationen, Multi-Repo. Offline-Ed25519-Lizenz
(`ctxcost license install <datei>`) — kein Rückruf, 7 Tage Gnadenfrist.

## Sicherheitsmodell

Ein Proxy, der Ihren Code sieht, muss auditierbar sein. Garantien:

- **Nichts verlässt den Rechner** außer dem weitergeleiteten Request an den
  Upstream, den Sie ohnehin nutzen. Keine Telemetrie, kein ctxcost-Backend.
- **Fail-open überall**: jeder Transform-Fehler → Original-Body weitergeleitet.
- **Invarianten vor dem Senden geprüft**: gepaarte `tool_use`/`tool_result`-IDs,
  Bilder, `max_tokens`, `stream` — Verstoß → Original weitergeleitet.
- **400-ms-Pipeline-Budget** + Circuit Breaker (3 Fehler → 60 s Bypass).
- **Client MIT / Engine FSL-1.1-MIT** — jede Zeile lesbar:
  [SECURITY.md](../../SECURITY.md) · `src/transform/LICENSE` · `src/index/LICENSE`

## Befehle

| Befehl | Funktion |
|---|---|
| `start [--port N] [--upstream URL] [--shadow]` (oder `ctxcost` allein) | Proxy starten |
| `index <path>` | inkrementelle Repo-Indizierung (Symbole → SQLite) |
| `report [--json]` | Tokens/Runde, Cache-Rate, Kosten/Aufgabe, Ersparnisse |
| `cap [tokens]` | Budget-Decke pro Aufgabe |
| `bypass [on\|off]` | Transformationen aus (nur Messen) |
| `license [install <f>\|remove\|status]` | Pro-Lizenz |
| `doctor` | Umgebungschecks |

## Ehrliche Grenzen

- Ersparnis hängt von der Last ab: intensive Lese-Schleifen profitieren am
  meisten; kurze Single-Shot-Prompts kaum (Messung läuft trotzdem).
- `compress`/`compact` kürzen Tool-Ausgaben — der Agent kann für vollen
  Kontext nachlesen; A/B-Daten zeigen keine Qualitätsverluste, Ihr Fall kann
  variieren.
- Nur Anthropic Messages API. Andere Provider: noch nicht.
- `report`-Kosten nutzen Anthropics veröffentlichte Preise (verifiziert
  Dez. 2026) — Ihre Konsolenrechnung ist maßgeblich.

## Entwicklung

```bash
npm install && npm run build
npm test                # 29 Tests: Unit + Property + Invarianten + Fuzz
npm run bench:latency   # Proxy-Overhead
npm run bench:ab        # synthetische A/B-Kampagne
```

`src/proxy` `src/measure` `src/store` `src/license` — MIT ·
`src/transform` `src/index` — FSL-1.1-MIT · `bench/` — das A/B-Harness
hinter REPORT.md.

## Lizenz

MIT für den Client — [LICENSE](../../LICENSE) ·
FSL-1.1-MIT für die Engine — [LICENSE-ENGINE](../../LICENSE-ENGINE)
(lesbar, modifizierbar, wird 2 Jahre nach jeder Version zu MIT).

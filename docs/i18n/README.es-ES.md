<p align="center">
  <a href="../../README.md">English</a> · <a href="README.fr.md">Français</a> · <b>Español</b> · <a href="README.de-DE.md">Deutsch</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja-JP.md">日本語</a>
</p>

<p align="center">
  <b>ctxcost</b> — reduce tu factura de la API de Anthropic un <b>80–90 %</b>.<br>
  <sub>Medido en la API real. No estimado. No prometido.</sub>
</p>

<p align="center">
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/client-MIT-blue.svg" alt="client MIT"></a>
  <a href="../../LICENSE-ENGINE"><img src="https://img.shields.io/badge/engine-FSL--1.1--MIT-orange.svg" alt="engine FSL-1.1-MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg" alt="node >=20">
</p>

Un proxy local entre tu agente de código IA y la API de Anthropic.
**Mide todo** — siempre gratis — y opcionalmente **reescribe las peticiones**
para eliminar el desperdicio de tokens: lecturas de archivos duplicadas,
prefijos no cacheables, salidas de herramientas demasiado grandes.
Transformaciones deterministas, invariantes de seguridad estrictos, cero telemetría.

```
tu agente → 127.0.0.1:8787 (ctxcost) → api.anthropic.com
```

## La prueba — cifras reales, API real

Metodología completa, datos por tarea y transcripts: **[REPORT.md](../../REPORT.md)** *(en inglés)*.

| | |
|---|---|
| tokens de entrada enviados | **−89 %** *(count_tokens exacto)* |
| coste API por tarea | **−78 % a −90 %** según el modelo |
| calidad de las respuestas | **preservada** — 15 tareas × 3 modelos, cada regresión encontrada → corregida → reverificada |
| sesión más larga | 25 turnos, repo de 875 archivos → **−89 % de coste**, respuesta idéntica |
| latencia añadida por el proxy | **p95 = 0,1 ms** |

La campaña de validación encontró **3 bugs reales** en las transformaciones —
el harness A/B existe porque «debería ser seguro» no es un resultado.

## Inicio — un comando

```bash
npx @polymerix-labs/ctxcost
```

Eso es todo — el proxy arranca en `127.0.0.1:8787`. Luego apunta tu agente:

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
# ANTHROPIC_API_KEY sin cambios — usa tu agente con normalidad
```

```bash
ctxcost report                    # lo que ahorró
ctxcost index ~/code/tu-repo      # opcional: transformaciones más listas
ctxcost start --shadow            # previsualizar SIN aplicar
ctxcost doctor                    # comprobaciones de entorno
```

## Para quién

- Usuarios intensivos de **Claude Code / agentes API Anthropic** en repos
  grandes — sesiones largas, muchas lecturas, grandes salidas.
- Equipos que quieren **visibilidad de coste por tarea** antes de optimizar.
- Quien quiera una **capa de medición** sin cambio de comportamiento
  (`--shadow`, `bypass on`).

No es para ti si: quieres un SaaS alojado, otros providers que Anthropic
(aún no), o una GUI. Es un proxy local — nada sale de tu máquina salvo las
peticiones que tu agente ya envía.

## Cómo funciona

Pipeline fijo de transformaciones puras y deterministas — cada una activable
en `~/.ctxcost/config.json`:

| transformación | efecto | tier |
|---|---|---|
| `pruneTools` | elimina definiciones de herramientas nunca llamadas | gratis |
| `dedupeReads` | deduplica lecturas de archivos repetidas | gratis |
| `normalizePrefix` | estabiliza el prefijo → más cache hits | gratis |
| `compressOutputs` | trunca salidas grandes (cabeza+cola) | pro |
| `compactReads` | sustituye lecturas enormes por esqueletos | pro |
| `enforceFormat` | restringe el formato de salida (agentes patch) | pro |
| `budget` | techo de tokens por tarea + degradación | desactivado por defecto (`ctxcost cap N`) |

**Gratis**: medición completa + 3 transformaciones + 1 repo indexado.
**Pro**: todas las transformaciones, multi-repo. Licencia Ed25519 offline
(`ctxcost license install <archivo>`) — sin llamadas salientes, gracia 7 días.

## Modelo de seguridad

Un proxy que ve tu código debe ser auditable. Garantías:

- **Nada sale de la máquina** salvo la petición reenviada al upstream que ya
  usas. Sin telemetría, no existe backend de ctxcost.
- **Fail-open en todas partes**: error de transformación → cuerpo original.
- **Invariantes verificados antes de emitir**: ids `tool_use`/`tool_result`
  emparejados, imágenes, `max_tokens`, `stream` — violación → original.
- **Presupuesto pipeline 400 ms** + disyuntor (3 fallos → bypass 60 s).
- **Cliente MIT / motor FSL-1.1-MIT** — lee cada línea:
  [SECURITY.md](../../SECURITY.md) · `src/transform/LICENSE` · `src/index/LICENSE`

## Comandos

| comando | función |
|---|---|
| `start [--port N] [--upstream URL] [--shadow]` (o `ctxcost` solo) | lanza el proxy |
| `index <path>` | indexación incremental del repo (símbolos → SQLite) |
| `report [--json]` | tokens/turno, tasa de caché, coste/tarea, ahorros |
| `cap [tokens]` | techo de presupuesto por tarea |
| `bypass [on\|off]` | desactiva transformaciones (solo medición) |
| `license [install <f>\|remove\|status]` | licencia pro |
| `doctor` | comprobaciones de entorno |

## Límites honestos

- Los ahorros dependen de la carga: los bucles intensivos de lecturas se
  benefician más; los prompts cortos apenas (la medición funciona igual).
- `compress`/`compact` truncan salidas de herramientas — el agente puede
  releer para el contexto completo; los datos A/B no muestran pérdida de
  calidad, pero tu caso puede variar.
- Solo API Anthropic Messages. Otros providers: todavía no.
- Los costes de `report` usan las tarifas publicadas de Anthropic
  (verificadas dic. 2026) — tu factura de consola es la verdad.

## Desarrollo

```bash
npm install && npm run build
npm test                # 29 tests: unitarios + propiedades + invariantes + fuzz
npm run bench:latency   # overhead del proxy
npm run bench:ab        # campaña A/B sintética
```

`src/proxy` `src/measure` `src/store` `src/license` — MIT ·
`src/transform` `src/index` — FSL-1.1-MIT · `bench/` — el harness A/B
detrás de REPORT.md.

## Licencia

MIT para el cliente — [LICENSE](../../LICENSE) ·
FSL-1.1-MIT para el motor — [LICENSE-ENGINE](../../LICENSE-ENGINE)
(legible, modificable, pasa a MIT 2 años después de cada versión).

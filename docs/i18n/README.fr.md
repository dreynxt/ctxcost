<p align="center">
  <a href="../../README.md">English</a> · <b>Français</b> · <a href="README.es-ES.md">Español</a> · <a href="README.de-DE.md">Deutsch</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja-JP.md">日本語</a>
</p>

<p align="center">
  <b>ctxcost</b> — réduisez votre facture API Anthropic de <b>80–90 %</b>.<br>
  <sub>Mesuré sur la vraie API. Pas estimé. Pas promis.</sub>
</p>

<p align="center">
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/client-MIT-blue.svg" alt="client MIT"></a>
  <a href="../../LICENSE-ENGINE"><img src="https://img.shields.io/badge/engine-FSL--1.1--MIT-orange.svg" alt="engine FSL-1.1-MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg" alt="node >=20">
</p>

Un proxy local entre votre agent de code IA et l'API Anthropic.
Il **mesure tout** — toujours gratuit — et réécrit optionnellement les requêtes
pour supprimer le gaspillage de tokens : lectures de fichiers dupliquées,
préfixes non cachables, sorties d'outils trop volumineuses. Transformations
déterministes, invariants de sécurité stricts, zéro télémétrie.

```
votre agent → 127.0.0.1:8787 (ctxcost) → api.anthropic.com
```

## La preuve — vrais chiffres, vraie API

Méthodologie complète, données par tâche et transcripts : **[REPORT.md](../../REPORT.md)** *(en anglais)*.

| | |
|---|---|
| tokens d'entrée envoyés | **−89 %** *(count_tokens exact)* |
| coût API par tâche | **−78 % à −90 %** selon le modèle |
| qualité des réponses | **préservée** — 15 tâches × 3 modèles, chaque régression trouvée → corrigée → revérifiée |
| session la plus longue | 25 tours, repo de 875 fichiers → **−89 % de coût**, réponse identique |
| latence ajoutée par le proxy | **p95 = 0,1 ms** |

La campagne de validation a elle-même trouvé **3 vrais bugs** dans les
transformations — le harnais A/B existe parce que « ça devrait être sûr »
n'est pas un résultat.

## Démarrage — une commande

```bash
npx @polymerix-labs/ctxcost
```

C'est tout — le proxy démarre sur `127.0.0.1:8787`. Puis pointez votre agent :

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
# ANTHROPIC_API_KEY inchangée — utilisez votre agent normalement
```

```bash
ctxcost report                    # ce que ça a économisé
ctxcost index ~/code/votre-repo   # optionnel : transformations plus malines
ctxcost start --shadow            # prévisualiser SANS appliquer
ctxcost doctor                    # vérifications d'environnement
```

## Pour qui

- Utilisateurs intensifs de **Claude Code / agents API Anthropic** sur de gros
  dépôts — longues sessions, nombreuses lectures, grosses sorties d'outils.
- Équipes voulant une **visibilité coût par tâche** avant toute optimisation.
- Ceux qui veulent une **couche de mesure** sans changement de comportement
  (`--shadow`, `bypass on`).

Pas pour vous si : vous voulez un SaaS hébergé, d'autres providers que
Anthropic (pas encore), ou une GUI. C'est un proxy local — rien ne quitte
votre machine sauf les requêtes que votre agent envoie déjà.

## Comment ça marche

Pipeline fixe de transformations pures et déterministes — chacune activable
dans `~/.ctxcost/config.json` :

| transformation | effet | tier |
|---|---|---|
| `pruneTools` | retire les définitions d'outils jamais appelés | gratuit |
| `dedupeReads` | déduplique les lectures de fichiers répétées | gratuit |
| `normalizePrefix` | stabilise le préfixe → plus de cache hits | gratuit |
| `compressOutputs` | tronque les grosses sorties d'outils (tête+queue) | pro |
| `compactReads` | remplace les grosses lectures par des squelettes | pro |
| `enforceFormat` | contraint le format de sortie (agents à patch) | pro |
| `budget` | plafond de tokens par tâche + dégradation | inactif par défaut (`ctxcost cap N`) |

**Gratuit** : mesure complète + 3 transformations + 1 dépôt indexé.
**Pro** : toutes les transformations, multi-dépôts. Licence Ed25519 hors
ligne (`ctxcost license install <fichier>`) — aucun appel sortant, grâce 7 j.

## Modèle de sécurité

Un proxy qui voit votre code doit être auditable. Garanties :

- **Rien ne sort de la machine** sauf la requête relayée vers l'upstream
  que vous utilisez déjà. Pas de télémétrie, pas de backend ctxcost.
- **Fail-open partout** : toute erreur de transformation → corps original relayé.
- **Invariants vérifiés avant émission** : ids `tool_use`/`tool_result`
  appariés, images, `max_tokens`, `stream` — violation → original relayé.
- **Budget pipeline 400 ms** + disjoncteur (3 échecs → bypass 60 s).
- **Client MIT / moteur FSL-1.1-MIT** — lisez chaque ligne :
  [SECURITY.md](../../SECURITY.md) · `src/transform/LICENSE` · `src/index/LICENSE`

## Commandes

| commande | rôle |
|---|---|
| `start [--port N] [--upstream URL] [--shadow]` (ou `ctxcost` seul) | lance le proxy |
| `index <path>` | index incrémental du dépôt (symboles → SQLite) |
| `report [--json]` | tokens/tour, taux de cache, coût/tâche, économies |
| `cap [tokens]` | plafond de budget par tâche |
| `bypass [on\|off]` | coupe les transformations (mesure seule) |
| `license [install <f>\|remove\|status]` | licence pro |
| `doctor` | vérifications d'environnement |

## Limites honnêtes

- Les économies dépendent de la charge : les boucles de lectures intensives
  en profitent le plus ; les prompts courts en profitent peu (la mesure
  fonctionne quand même).
- `compress`/`compact` tronquent les sorties d'outils — l'agent peut relire
  pour le contexte complet ; les données A/B ne montrent pas de perte de
  qualité, mais votre cas peut varier.
- API Anthropic Messages uniquement. Autres providers : pas encore.
- Les coûts du `report` utilisent les tarifs Anthropic publiés (vérifiés
  déc. 2026) — votre facture console fait foi.

## Développement

```bash
npm install && npm run build
npm test                # 29 tests : unitaires + propriétés + invariants + fuzz
npm run bench:latency   # overhead du proxy
npm run bench:ab        # campagne A/B synthétique
```

`src/proxy` `src/measure` `src/store` `src/license` — MIT ·
`src/transform` `src/index` — FSL-1.1-MIT · `bench/` — le harnais A/B
derrière REPORT.md.

## Licence

MIT pour le client — [LICENSE](../../LICENSE) ·
FSL-1.1-MIT pour le moteur — [LICENSE-ENGINE](../../LICENSE-ENGINE)
(lisible, modifiable, convertit en MIT 2 ans après chaque version).

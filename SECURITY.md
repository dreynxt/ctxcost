# Sécurité & confidentialité — ctxcost

Un proxy qui intercepte du code doit répondre à une question avant toute adoption : **que devient le code qui passe ?** Cette page documente le modèle de menace et les garanties.

## Architecture

```
agent (Claude Code, etc.)
   │  HTTP localhost uniquement
   ▼
ctxcost — 127.0.0.1:8787
   │  transformations déterministes (aucun appel LLM)
   ▼
api.anthropic.com  (seul destinataire externe, déjà utilisé par l'agent)
```

## Ce qui sort de la machine

| donnée | destination | condition |
|---|---|---|
| Requêtes API du fournisseur | `api.anthropic.com` (ou `upstream` configuré) | toujours — c'est le relais normal |
| Métriques anonymes de benchmark | aucun | **jamais** — aucun envoi n'existe dans le code |
| Licence | vérifiée **hors ligne** (Ed25519) | aucun appel de validation |

**Aucun endpoint ctxcost n'existe.** Le proxy n'a pas de serveur sortant autre que le relais vers l'upstream déjà configuré. `grep -r "fetch\|http.request" src/` ne trouvera que le client upstream.

## Ce qui reste local

- `~/.ctxcost/index.db` — index SQLite des symboles (chemins, signatures, extraits courts)
- `~/.ctxcost/logs/requests.jsonl` — métriques par requête (tokens, latence, transforms appliqués ; **pas de contenu de prompt**)
- `~/.ctxcost/artifacts/` — cache d'artefacts, **purge TTL 24 h** au démarrage
- `~/.ctxcost/license.json` — jeton de licence
- État de session / fichiers compactés — mémoire processus + artefacts purgés

## Modes d'emploi sûrs

- `ctxcost start --shadow` : calcule ce que les transforms feraient **sans rien modifier** — pour évaluer avant d'activer.
- `ctxcost bypass on` : coupe toutes les transformations (mesure seule).
- `bypass` par défaut sur les requêtes contenant des marqueurs sensibles ? Non — mais les transforms sont **fail-open** : toute erreur → relais de l'original intact.

## Garanties du pipeline

- Invariants vérifiés avant émission : ids `tool_use`/`tool_result` appariés, images préservées, `max_tokens`/`stream` inchangés.
- Toute violation d'invariant → **relais du corps original** (jamais de corps altéré émis).
- Timeout pipeline 400 ms ; disjoncteur 3 échecs → bypass 60 s.
- `ANTHROPIC_API_KEY` et autres en-têtes transmis tels quels, jamais journalisés (le logger n'écrit que des métriques).

## Limites connues

- Le proxy voit le **contenu des prompts** en mémoire (il doit les réécrire). C'est inhérent au fonctionnement ; le code source est dans ce dépôt, auditable.
- `excludedGlobs` dans `~/.ctxcost/config.json` permet d'exclure des chemins de l'indexation.
- Les transformations `compress`/`compact` tronquent des sorties d'outils — la restitution se fait côté agent ; documenter pour les audits.

## Signalement

Issues de sécurité : à traiter en privé via GitHub Security Advisories sur le dépôt.

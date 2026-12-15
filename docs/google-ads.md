# Google Ads Search — campagne pilotée par le catalogue

Le vendeur ne change rien à ses habitudes: il gère ses annonces dans LesPAC. Le
module lit la copie Supabase du catalogue et tient à jour **une** campagne Google
Search (français, Québec, 4,93 $ CA/jour). Livré **désactivé**.

- [Version testée](#version-testée)
- [Ce qui est fait une seule fois](#mise-en-service-une-seule-fois-par-ladministrateur)
- [Passer de la simulation au pilote](#de-la-simulation-au-pilote)
- [Arrêt d'urgence](#arrêt-durgence) · [Diagnostic](#diagnostic) · [Retour arrière](#retour-arrière)
- [Limites connues](#limites-connues)

## Version testée

Vérifié le **2026-12-14** dans la documentation et le document de découverte
officiels. Extrait utilisé par les tests:
`tests/fixtures/google-ads-discovery-v26.json`.

| Sujet | Constat | Source |
|---|---|---|
| Version API | **v26** (v26.3 du 2026-12-09); retrait prévu novembre 2027. v23 retirée en février 2027 | [sunset-dates](https://developers.google.com/google-ads/api/docs/sunset-dates) |
| Jeton développeur | **Aboli le 2026-09-09**. L'accès dépend du projet Google Cloud; l'en-tête est ignoré | [developer-token](https://developers.google.com/google-ads/api/docs/api-policy/developer-token) |
| Niveaux d'accès | Test (comptes de test), Explorer (2 880 opérations/jour en production), Basic (15 000), Standard | [access-levels](https://developers.google.com/google-ads/api/docs/access-levels) |
| Routes | `POST /v26/customers/{id}/googleAds:search` et `:mutate` | découverte v26 |
| RSA | 3–15 titres ≤ 30 car., 2–4 descriptions ≤ 90, chemins ≤ 15 | [system-limits](https://developers.google.com/google-ads/api/docs/best-practices/system-limits) |
| Capacité | 3 annonces RSA activées par groupe | [limites du compte](https://support.google.com/google-ads/answer/6372658) |
| Québec (ciblage); français (annonces, non imposé) | `geoTargetConstants/20123` / `languageConstants/1002` (alerte si une autre langue est ciblée) | [geotargets](https://developers.google.com/google-ads/api/data/geotargets), [codes](https://developers.google.com/google-ads/api/data/codes-formats) |
| Budget | jour: jusqu'à 2 × la moyenne; mois: 30,4 × la moyenne | [limites de dépense](https://support.google.com/google-ads/answer/10486637?hl=fr) |

**Écart par rapport à la mission:** `GOOGLE_ADS_DEVELOPER_TOKEN` reste accepté mais
n'est plus requis.

Changer de version: `GOOGLE_ADS_API_VERSION`, puis `pnpm ads:validate`.

## Comment ça marche

```
catalog_vehicle + catalog_sync ──► état désiré ──► écart avec Google ──► plan ──► garde-fou ──► API
        (lecture seule)            (selection,      (plan.ts, décisions           (gateway.ts)
                                    textes)          locales respectées)
```

- Processus séparé `pacman-google-ads` (cycle de 30 min). Ne touche ni au bot
  Facebook, ni au catalogue, ni aux feeds.
- **Pilote:** camions d'occasion Hino et Isuzu dont le modèle est reconnu dans le
  titre (Hino 155, 195, 238, 258, 268, 338, 358, L6, L7, L8, XL7, XL8; Isuzu NPR,
  NQR, NRR, FTR, FVR — les variantes HD/XD sont regroupées), avec photo, prix de
  5 000 à 500 000 $ et fiche publique servie.
- **Un groupe par modèle**, une annonce par camion, 3 activées au maximum (les
  autres attendent, par ancienneté). Mots-clés exacts et expressions seulement,
  dont le **nom de modèle seul** (« hino 195 »): c'est là qu'est le volume
  (voir `docs/google-ads-mots-cles.md`). Les exclusions de campagne écartent
  pièces, manuels, fiches techniques, neuf, location, emploi et jouets.
- **Un groupe « camions cube »** pour les requêtes génériques (« camion cube 20
  pieds »): une annonce sans marque ni prix vers la page filtrée
  `/vehicule/camions-cube`. Il existe tant qu'un camion cube usagé (« fourgon »,
  « cube » ou « box » dans le titre) est en ligne et que la page répond avec son
  marqueur; il est suspendu sinon. Les paramètres de l'annonce suivent le
  visiteur jusqu'à la fiche (jamais le `gclid`). Désactivable:
  `GOOGLE_ADS_GENERIC_GROUP=false`.
- Les textes viennent de gabarits. Le titre LesPAC sert à reconnaître le modèle et
  la longueur du fourgon; titre et description ne sont jamais recopiés.
- Chaque groupe et annonce porte le paramètre d'URL personnalisé `pm` (marque de
  propriété). Une ressource sans marque ni trace locale n'est jamais touchée.
- **Jamais:** créer une campagne, modifier un budget, activer la campagne,
  supprimer quoi que ce soit.
- **Vos gestes à la main sont respectés:** pause, suppression ou texte modifié
  dans Google Ads ne sont pas défaits. Seule exception: une annonce au texte
  modifié dont le **prix affiché** n'est plus bon est suspendue.
- Un modèle corrigé sur LesPAC suspend l'ancienne annonce et en crée une dans le
  bon groupe.

### Protections

| Situation | Réaction |
|---|---|
| Synchro périmée, en échec, vide ou lue pendant un cycle | Tout est gelé; une alerte par incident |
| Fiche avérée retirée pendant un gel | Isolée: annonce suspendue tout de suite. En masse: après 2 h |
| Baisse ≥ 40 % (base ≥ 5) | Gel jusqu'à confirmation par un second cycle distinct |
| Fiche en 5xx/timeout ou photo disparue | Annonce conservée, suspendue après 24 h |
| Panne du catalogue observée > 24 h (mode live) | Pause de la campagne, reprise explicite |
| Dépense du mois ≥ 80 % / ≥ 95 % de 150 $ | Alerte / pause de la campagne jusqu'au mois suivant |
| Budget gonflé ou partagé, Display, zone ou enchères changées | Créations et activations bloquées; pause si risque de dépense |
| Réponse Google perdue | Relecture avant toute nouvelle création (10 min) |

## Modes

| `GOOGLE_ADS_MODE` | Effet |
|---|---|
| `off` (défaut) | Aucune communication Google, aucun changement |
| `plan` | Simulation; lecture réelle seulement avec `ads:plan --real`; aucune écriture ni courriel |
| `validate` | Lectures + `validateOnly`; aucune écriture |
| `stage` | Crée les éléments gérés **en pause** |
| `live` | Synchronise; active seulement avec `GOOGLE_ADS_ALLOW_ENABLE=true` et après `ads:activate` |
| `pause` | Met la campagne en pause et bloque la reprise |

Une valeur inconnue est refusée.

## Commandes

Chaque commande compile d'abord le worker. Sur le serveur, cela réécrit aussi
`worker/dist/` à partir du code présent: les lancer depuis la branche déployée.

| Commande | Écrit? |
|---|---|
| `pnpm ads:plan --fixture` (`--json`, `--second-pass`) | non, aucun réseau |
| `pnpm ads:plan --real` | non |
| `pnpm ads:validate` | non |
| `pnpm ads:stage --confirm-campaign <id>` | oui, en pause (mode `stage` ou `live` exigé) |
| `pnpm ads:sync --once --confirm-campaign <id>` | selon le mode |
| `pnpm ads:activate --confirm-campaign <id>` | oui, active les enfants |
| `pnpm ads:pause --confirm-campaign <id>` | pause la campagne (quel que soit le mode) |
| `pnpm ads:resume --confirm-campaign <id>` | lève le blocage local; n'active rien |
| `pnpm ads:report --preview --fixture` / `--preview` | non |
| `pnpm ads:report --send --confirm-campaign <id>` | envoie le courriel |

## Variables

Dans `.env.local` seulement. Aucune en `NEXT_PUBLIC_`. Ne jamais coller un jeton
dans une conversation, un courriel ou le dépôt.

| Variable | Rôle |
|---|---|
| `GOOGLE_ADS_MODE`, `GOOGLE_ADS_ALLOW_ENABLE` | Voir ci-dessus |
| `GOOGLE_ADS_API_VERSION` | Défaut `v26` |
| `GOOGLE_ADS_CUSTOMER_ID` / `_CAMPAIGN_ID` | Compte client et campagne dédiée |
| `GOOGLE_ADS_LOGIN_CUSTOMER_ID` | Compte gestionnaire, si l'accès passe par lui |
| `GOOGLE_ADS_CLIENT_ID` / `_CLIENT_SECRET` / `_REFRESH_TOKEN` | OAuth |
| `GOOGLE_ADS_DEVELOPER_TOKEN` | Facultatif, ignoré par Google |
| `GOOGLE_ADS_REPORT_TO` | Destinataire interne (rapport et alertes), aucun CC |
| `GOOGLE_ADS_PRICE_IN_ADS` | `false`: le prix reste sur la fiche |
| `GOOGLE_ADS_GENERIC_GROUP` | `true`: groupe « camions cube » vers la page filtrée |
| `GOOGLE_ADS_CPC_CEILING_CAD` | 2.50; doit égaler le plafond de la campagne |
| `GOOGLE_ADS_MONTHLY_CAP_CAD` | 150 |
| `GOOGLE_ADS_MAKES`, `_INTERVAL_SEC`, `_MAX_OPS_PER_RUN`, `_MAX_OPS_PER_DAY`, `_MAX_DOUBT_HOURS` | Hino,Isuzu · 1800 · 60 · 500 · 24 |
| `GOOGLE_ADS_MEASUREMENT`, `_CONVERSION_ID`, `_LEAD_LABEL`, `_PHONE_LABEL`, `_RETENTION_DAYS` | Mesure (désactivée) · 180 |

`GOOGLE_ADS_PUBLIC_ORIGIN` (défaut `https://feeds.hinochicoutimi.com`): origine
des URL finales. **Pas** `FEED_ORIGIN`: celle-ci vaut `https://camion-hino.ca/stock`,
qui redirige (301) vers un autre domaine, ce que Google Ads refuse.

Réglages existants réutilisés: `DEALER_NAME`, `DEALER_CITY`,
`CATALOG_SYNC_INTERVAL_SEC`, Supabase et `GRAPH_*`.

## Mise en service (une seule fois, par l'administrateur)

### 1. Accès à l'API

1. Créer (ou choisir) un projet Google Cloud et y activer **Google Ads API**
   (donne l'accès « Test »).
2. Sur la page « Google Ads API Overview » du projet, demander l'accès
   **Explorer** (production, 2 880 opérations/jour). Le module en consomme environ
   350 à 500 par jour. Demander **Basic** si le quota est atteint.
3. Écran de consentement OAuth: le publier « En production » (en mode « Test », le
   jeton de rafraîchissement expire au bout de 7 jours).
4. Créer un identifiant client OAuth de type « Application Web » avec l'URI de
   redirection `https://developers.google.com/oauthplayground`.
5. Dans [OAuth Playground](https://developers.google.com/oauthplayground):
   roue dentée → « Use your own OAuth credentials »; portée
   `https://www.googleapis.com/auth/adwords`; se connecter avec un compte qui a
   accès au compte Ads; « Exchange authorization code »; copier le
   `refresh_token` directement dans `.env.local`.

**Compte gestionnaire:** facultatif. S'il est utilisé, lier le compte client et
mettre son numéro dans `GOOGLE_ADS_LOGIN_CUSTOMER_ID`.

**Compte de test (recommandé d'abord):** créer un compte gestionnaire de test puis
un client de test. Il accepte `validate` et `stage`, ne diffuse rien et ses
statistiques sont vides.

**Rotation des secrets:** nouveau secret ou jeton → mettre à jour `.env.local` →
`pm2 restart pacman-google-ads` → révoquer l'ancien. Le jeton d'accès se
renouvelle seul.

### 2. Base de données

Appliquer `supabase/migrations/20261214120000_google_ads.sql` (MCP
`apply_migration` ou éditeur SQL). Additive: 9 tables et 2 fonctions, accès
`service_role` seulement; les droits de `lead` ne changent pas.

### 3. Campagne (à la main, vide et en pause)

Le plus sûr est **Google Ads Editor**, qui permet une campagne sans groupe. Dans
l'interface Web, si l'assistant impose un groupe, mettre la campagne en pause puis
**supprimer** ce groupe.

- Compte en **CAD** (vérifier aussi son fuseau: il sert au calcul des coûts).
- Type **Recherche**, sans « AI Max », sans requête large, sans assets automatiques.
- Réseaux: **décocher** partenaires de recherche et Display.
- Lieu: **Québec** seulement, option « Présence » (pas « présence ou intérêt »).
- Langue: non vérifiée par le code (non bloquant); contenu des annonces, mots-clés et pages en français.
- Budget: **nouveau budget non partagé, 4,93 $/jour**.
- Enchères: **Maximiser les clics**, CPC max **2,50 $** (valider d'abord dans le
  planificateur de mots-clés).
- Publicité politique UE: « Non ».
- Statut: **En pause**. Aucune date de fin, aucune règle automatisée, aucune
  application automatique des recommandations.

Noter l'ID de campagne (colonne « ID de campagne ») et le numéro de compte.
Marquage automatique (auto-tagging) activé au niveau du compte. Le module
n'emploie aucune liste d'exclusions partagée; vérifier qu'aucune autre campagne ne
vise les mêmes requêtes.

### 4. Conversions et consentement (avant `GOOGLE_ADS_MEASUREMENT=true`)

1. Créer deux actions de conversion « Site Web » avec balise:
   « Demande formulaire » (principale, **une** par clic) et « Clic téléphone »
   (**secondaire**). Reporter `AW-…` et les deux libellés.
2. Ne pas importer les mêmes conversions hors ligne ni depuis GA4 (double compte).
   Laisser les « conversions améliorées » désactivées.
3. **Loi 25 — à valider avec un conseiller juridique avant d'activer:** bannière
   d'acceptation (déjà fournie, désactivée par défaut, refus aussi facile que
   l'accord), politique de confidentialité à jour (Google, communication hors
   Québec et évaluation requise, durée de 180 jours), responsable désigné.

Fonctionnement: la bannière n'apparaît qu'à un visiteur arrivé d'une annonce.
Sans accord: aucune balise, aucune trace, le formulaire fonctionne pareil. Avec
accord: balise Google, identifiants de campagne/groupe/annonce liés à la demande
**insérée**, une conversion par demande (`transaction_id` opaque). Ni `gclid`, ni
coordonnées, ni message ne sont enregistrés par la mesure. Purge automatique.

### 5. Déploiement

La fiche publique doit être déployée **avant** tout `stage`: le module y lit
`data-vehicle-status`. Sans ce marqueur, chaque fiche est « douteuse » et rien
n'est créé.

```bash
cd /home/hino1/pacman
git merge feat/google-ads-search      # après revue
pnpm build && pm2 reload pacman
pnpm catalog:build && pm2 restart pacman-catalog-sync
curl -s https://feeds.hinochicoutimi.com/vehicule/<id> | grep -o 'data-vehicle-status="[a-z]*"'
curl -s https://feeds.hinochicoutimi.com/vehicule/camions-cube | grep -o 'data-vehicle-status="[a-z]*"'
```

Si le tunnel public filtre les chemins, `/vehicule/camions-cube` doit être
autorisé comme `/vehicule/<id>` (sinon le groupe « camions cube » n'est
simplement pas créé).

Aucune nouvelle dépendance. Le tunnel public n'a aucune route à ajouter (les
événements passent par des Server Actions de la fiche).

## De la simulation au pilote

1. `pnpm ads:plan --fixture` puis `--fixture --second-pass` (hors ligne).
2. Remplir `.env.local`, `GOOGLE_ADS_MODE=plan` → `pnpm ads:plan --real`. Lire les
   exclusions.
3. `GOOGLE_ADS_MODE=validate` → `pnpm ads:validate` (idéalement d'abord sur un
   compte de test). Corriger tout refus avant d'aller plus loin.
4. `GOOGLE_ADS_MODE=stage` → `pnpm ads:stage --confirm-campaign <id>`.
   Dans Google Ads: contrôler textes, URL finales (cliquer), mots-clés,
   exclusions. Relancer: « 0 opération ».
5. `GOOGLE_ADS_MODE=live`, `GOOGLE_ADS_ALLOW_ENABLE=true` →
   `pnpm ads:activate --confirm-campaign <id>` (la campagne doit être **en pause**).
6. **Seule action qui engage de la dépense:** activer la campagne dans Google Ads.
7. `pm2 start ecosystem.google-ads.config.cjs && pm2 save`.

## Vérification après démarrage

- `pm2 logs pacman-google-ads`: une ligne par cycle, `erreurs=0`.
- Google Ads: annonces « Éligible » (examen sous 1 à 2 jours ouvrables), coût du
  jour, termes de recherche.
- Ouvrir une URL finale: bonne fiche, paramètres `utm_…` présents.
- ```sql
  select started_at, status, counts, error from google_ads_runs order by started_at desc limit 10;
  select resource_type, business_key, observed_status, pause_reason, manual_hold from google_ads_resources;
  ```
- Lundi 8 h (America/Toronto): rapport reçu. Aperçu avant: `pnpm ads:report --preview`.

## Arrêt d'urgence

> **Arrêter le processus (`pm2 stop`) ou passer en mode `off` n'arrête PAS les
> dépenses.** Les annonces publiées continuent de tourner.

1. **Le plus sûr:** dans Google Ads (Web ou application mobile), mettre la
   campagne en **pause**. Cette pause est toujours respectée.
2. Ou `pnpm ads:pause --confirm-campaign <id>` — lit, pause, relit pour confirmer
   et bloque la reprise. Si la confirmation manque, faire le geste 1.

La pause manuelle est **obligatoire** quand le processus est arrêté, le serveur
hors ligne, l'API Google inaccessible ou l'accès révoqué: aucune protection
automatique ne peut alors agir, et une annonce de camion retiré continuerait
jusqu'à votre intervention.

Reprise: corriger la cause → `pnpm ads:resume --confirm-campaign <id>` → activer
la campagne à la main.

## Diagnostic

| Symptôme | Cause probable / action |
|---|---|
| `GOOGLE_ADS_MODE=off: …` | Normal tant que le mode n'est pas changé |
| `OAuth 400 invalid_grant` | Jeton révoqué ou expiré: en refaire un (étape 1.5) |
| `CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION` | Projet en accès Test: demander Explorer |
| `USER_PERMISSION_DENIED` | `GOOGLE_ADS_LOGIN_CUSTOMER_ID` absent ou erroné |
| `RESOURCE_EXHAUSTED` | Quota: attendre; demander Basic |
| Toutes les fiches « marqueur de fiche absent » | Page non déployée (étape 5) |
| « catalogue: synchronisation périmée » | `pm2 logs pacman-catalog-sync` |
| « la campagne n'est pas dédiée » | Un groupe non créé par le module existe: le supprimer |
| « campagne non conforme » | Le détail est dans l'alerte et `ads:plan --real` |
| Conflit « suspendue manuellement » | Réactiver l'annonce dans Google Ads lève la retenue |
| Annonce « supprimée: non recréée » | Voulu. Pour la recréer: supprimer sa ligne dans `google_ads_resources` |
| Rapport jamais reçu après un plantage | Supprimer la ligne sans `sent_at` dans `google_ads_reports` |

## Retour arrière

1. Pause de la campagne dans Google Ads.
2. `pm2 delete pacman-google-ads && pm2 save`, `GOOGLE_ADS_MODE=off`,
   `GOOGLE_ADS_MEASUREMENT=false`.
3. `git revert` de la fusion, `pnpm build && pm2 reload pacman`,
   `pnpm catalog:build && pm2 restart pacman-catalog-sync`.
4. Facultatif (détruit l'historique, pas les demandes):
   `supabase/rollback/20261214120000_google_ads_down.sql`.

Les groupes et annonces restent dans Google Ads, en pause avec la campagne.

## Rapport et résultats

Lundi 8 h, semaine précédente (lundi–dimanche), une seule fois, rattrapé après un
redémarrage. Les demandes et clics téléphoniques locaux (avec consentement) et les
conversions Google sont deux mesures distinctes. Un clic `tel:` n'est pas un appel;
les « appels mesurés » exigent un suivi d'appels Google, non configuré ici. Aucune
vente n'est déduite d'un retrait, d'un formulaire ou d'un appel.

## Réglages faits à la main sur le compte (2026-12-15)

Le module ne gère ni l'un ni l'autre; il ne les modifiera ni ne les supprimera.

- **Nom de l'entreprise** (asset `BUSINESS_NAME`, « Centre du Camion Hino »), lié à la
  campagne 24640284139 par `googleAds:mutate` (asset texte + `campaignAsset`).
  Asset `customers/5064544830/assets/1463648293`. À changer dans Google Ads
  (Assets → Nom de l'entreprise). Aucun logo n'est ajouté.
- **Budget quotidien** passé de 9,86 $ à 4,93 $ (`campaignBudget`
  `customers/5064544830/campaignBudgets/16179796218`, `amount_micros` = 4 930 000),
  en même temps que `DAILY_BUDGET_MICROS` et `GOOGLE_ADS_MONTHLY_CAP_CAD=150`.
  Changer l'un sans l'autre bloque la synchronisation (budget non conforme).
- **Langue:** la vérification de langue de la campagne n'existe plus (le module
  n'envoie jamais de critère de langue). La campagne cible toutes les langues.

## Limites connues

- **Rien n'a été exécuté contre Google Ads** (aucun identifiant). Routes et champs
  sont vérifiés contre le schéma officiel, mais le comportement réel reste à
  confirmer par `ads:validate` puis `ads:stage`, surtout: noms temporaires,
  `updateMask` en camelCase, paramètre `pm`, `metrics.phone_calls`.
- La surveillance des dépenses n'est pas un plafond bancaire: coûts retardés de
  quelques heures, journées à 2 × la moyenne possibles.
- Le retrait d'un camion atteint Google après la synchro LesPAC (15 min), le cycle
  Ads (30 min) et le cache de la fiche (15 min).
- Un quota épuisé ou un accès révoqué peut aussi empêcher les pauses.
- Une annonce retirée puis recréée sur LesPAC devient une nouvelle annonce Google.
- Un rapport interrompu en plein envoi n'est pas renvoyé (au plus une fois).
- Le journal `google_ads_operations` n'est pas purgé (volume faible).
- Plafond de CPC à 2,50 $: l'enchère « haut de page » haute des noms de modèle
  va jusqu'à 5–6 $ (planificateur). On accepte une part d'impressions partielle
  plutôt que de payer plus cher; à revoir après un mois de données.
- Le nom de modèle seul attire aussi des recherches d'information: surveiller
  les termes de recherche du rapport hebdomadaire et ajouter des exclusions.

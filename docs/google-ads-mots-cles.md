# Vérifier le volume de recherche avant de lancer

But: décider si Google Search vaut un essai, à partir de chiffres réels.
Liste: `docs/google-ads-exemples/mots-cles-a-verifier.csv` (42 termes).

## Marche à suivre (15 minutes)

1. Google Ads → Outils → **Planificateur de mots-clés** → « Obtenir le volume de
   recherche et les prévisions ».
2. Coller la première colonne du fichier (ou téléverser le CSV).
3. Réglages en haut de la page:
   - Lieu: **Québec** (refaire une fois avec **Saguenay–Lac-Saint-Jean**).
   - Langue: **français**, puis refaire en **anglais** pour les 3 termes anglais.
   - Réseau: **Google** (sans partenaires).
   - Période: **12 derniers mois**.
4. Onglet « Données historiques »: noter pour chaque terme la recherche mensuelle
   moyenne et l'enchère « haut de page » (fourchette haute).
5. Télécharger le résultat (CSV) et me le transmettre: je fais l'analyse.

Note: sans dépense active, Google affiche des fourchettes (0–10, 10–100,
100–1 k) plutôt que des chiffres exacts. C'est suffisant pour décider.

## Règle de décision proposée

| Constat (Québec, français) | Décision |
|---|---|
| Termes « modèle en stock » + « marque » ≥ 300 recherches/mois au total | Lancer l'essai de 3 mois |
| Entre 100 et 300 | Lancer, mais ajouter les termes génériques (exige une page filtrée « camions cube ») |
| < 100, génériques compris | Ne pas lancer; mettre l'effort sur Kijiji/AutoTrader |
| Enchère haut de page > 2,50 $ sur les termes utiles | Relever le plafond de CPC ou réduire la liste |

Critère de succès de l'essai: coût par demande < 100 $, ou au moins une vente
reliée à Google en 3 mois.

## À savoir

- Le module n'utilise aujourd'hui que les termes « usagé » et « à vendre » par
  modèle (colonne « oui »). Les autres servent à mesurer le marché.
- « Modèle seul » (ex. « isuzu npr ») attire aussi pièces et mécanique: utile pour
  jauger l'intérêt, risqué comme mot-clé.
- « Concessionnaire hino » vise surtout la fiche d'entreprise Google (gratuite).

## Résultat du 2026-12-15 (planificateur, Québec, toutes langues, déc. 2025 – nov. 2026)

« — » = moins de 10 recherches ou aucune donnée.

| Groupe | Recherches/mois | Enchère haut de page (haute) |
|---|---|---|
| Mots-clés du module (« usagé », « à vendre » par modèle) | ~20 (hino 195 à vendre 10, isuzu npr à vendre 10, le reste —) | 5,12 $ |
| Modèles seuls: hino 195 / isuzu npr / isuzu nrr | 210 / 170 / 210 | 6,10 / 2,29 / 5,17 $ |
| Marque: camion hino/isuzu usagé/à vendre, concessionnaire hino | 80 | 2,05 $ |
| Génériques: camion cube 20 pieds / 16 pieds / à vendre / commercial usagé | 140 / 70 / 30 / 30 | 2,58 / 2,29 / 1,46 / 2,33 $ |
| Local (Chicoutimi, Saguenay) | ~10 | — |
| Anglais | ~20 | — |

Conclusion: avec les mots-clés actuels du module, ~20 recherches/mois: la campagne
ne dépenserait presque rien. Le volume réel est sur les noms de modèle seuls
(~590/mois, intention mélangée: pièces, fiches techniques, neuf) et sur
« camion cube 16/20 pieds » (~210/mois, exige une page filtrée).

**Décision (2026-12-15): option 1.** Le module cible maintenant le nom de modèle
seul (exact + expression) avec des exclusions serrées, et un groupe « camions
cube » mène à la nouvelle page `/vehicule/camions-cube`. Volume visé: environ
800 recherches/mois au Québec. Plafond de CPC gardé à 2,50 $.

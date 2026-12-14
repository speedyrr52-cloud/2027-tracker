# 2027 Tracker

Suivi des sondages de la présidentielle 2027.

## Ouvrir la plateforme (PC ou Mac)

Double-cliquez sur **`index.html`** : la page s'ouvre dans votre navigateur (Chrome, Edge, Firefox ou Safari).
Il n'y a rien à installer. Il faut seulement une connexion Internet.

Pour le partager ou l'emporter sur un Mac, copiez le dossier `2027-tracker` en entier (clé USB, OneDrive, AirDrop…).

## D'où viennent les chiffres

La page lit en direct la liste Wikipédia
« Liste de sondages sur l'élection présidentielle française de 2027 ».
Cette liste recense les sondages des instituts reconnus : Ifop, Elabe, Ipsos, Odoxa, Harris/Toluna, OpinionWay, Cluster17, YouGov, Verian…
Chaque sondage a un lien « Notice » vers sa notice officielle (souvent à la Commission des sondages).

## Mise à jour automatique

- À l'ouverture, la page vérifie si la liste a changé.
- Elle revérifie ensuite toutes les 30 minutes tant qu'elle reste ouverte, et à chaque retour sur l'onglet.
- Le bouton **Actualiser** force une vérification immédiate.
- Sans Internet, la page affiche les dernières données connues.

## Ce que vous voyez

1. **Dernier sondage publié** : chaque hypothèse testée (onglets « Hypothèse 1, 2… »).
2. **Moyenne des sondages** : la moyenne des 30 derniers jours, avec l'évolution par rapport aux 30 jours précédents.
3. **Évolution au 1er tour** : la moyenne mobile sur 30 jours de chaque candidat. Les points sont les sondages un par un. Un trait en pointillés signale une période où il y a eu peu de sondages.
4. **Suivi candidat par candidat** : un petit graphique par candidat, tous à la même échelle.
5. **Second tour** : chaque duel testé, avec son historique.
6. **Tous les sondages** : le tableau complet, avec les liens vers les sources.

Les filtres en haut de la page (période, instituts) s'appliquent à tout le tableau de bord.

## Fichiers

- `index.html` : la page
- `css/style.css` : l'apparence
- `js/parser.js` : la lecture des tableaux de la page Wikipédia
- `js/app.js` : les calculs, les graphiques et la mise à jour automatique

Si Wikipédia change la mise en forme de ses tableaux, le contenu de `js/parser.js` sera à adapter. Demandez-le simplement à Claude Code.

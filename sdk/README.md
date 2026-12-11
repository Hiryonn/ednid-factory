# SDK Ednid Factory

Ce dossier est la **source unique** des fichiers partagés par les logiciels Ednid Factory.
Les logiciels en gardent une copie (chacun reste autonome et se construit sans le launcher),
mais on ne modifie jamais ces copies : on corrige ici, puis on les met à jour d'une commande.

| Fichier | Où | Rôle |
| --- | --- | --- |
| `ednid-link.js` | processus principal | compte, thème, présence, Reprendre, Rejoindre, compteurs et succès |
| `ednid-ui.js` | page | applique le thème et l'accent du launcher, affiche le compte |
| `ednid-whatsnew.js` | page | notes de version riches et bandeau « Mise à jour installée » |
| `historique.js` | page | annuler / rétablir fait maison (éditeurs) |
| `ednid-presence.js` | processus principal | présence et succès seuls (logiciels non reliés au compte) |
| `ednid-crash.js` | processus principal | rapports de plantage anonymes (erreurs du processus principal et des pages), envoyés par le launcher dans `launcher_crashes` |
| `ednid-export.js`, `ednid-game.js` | éditeurs / jeux exportés | voir le README du launcher |

## Mettre à jour les logiciels

Dans `ednid-factory` :

```
npm run sdk              recopie les fichiers modifiés dans tous les logiciels
npm run sdk -- --check   montre ce qui n'est plus à jour, sans rien écrire
```

La liste des copies est dans `copies.json` (chemins relatifs à `Documents\GitHub`) :
ajoute une ligne pour brancher un nouveau logiciel. Les dépôts absents du PC sont sautés.

Si une copie a été modifiée directement dans un logiciel, le script ne l'écrase pas et le signale
avec `!` : reporte le correctif dans le fichier de `sdk/`, puis relance avec `npm run sdk -- --force`.
`copies-etat.json` garde l'empreinte de la dernière version écrite dans chaque copie : c'est ce qui
permet de repérer ces modifications. Il est mis à jour par le script, ne le modifie pas à la main.

Après une synchro, chaque logiciel concerné a un fichier modifié à commiter dans son propre dépôt.

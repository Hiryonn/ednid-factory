# Ednid Factory — Launcher

Launcher façon Steam pour installer, mettre à jour et lancer les logiciels Ednid Factory, ainsi que les jeux créés avec eux.

## Lancer le launcher

```bash
npm install
npm start
```

## Mises à jour automatiques du launcher

Le launcher vérifie tout seul (au démarrage puis toutes les heures) s'il existe une nouvelle version sur GitHub. Il la télécharge en arrière-plan, puis un bandeau bleu propose **Redémarrer maintenant**. S'il n'est pas redémarré, la mise à jour s'installe quand on le ferme.

### Première mise en place (une seule fois)

1. Installe [Git](https://git-scm.com) et [Node.js LTS](https://nodejs.org).
2. Sur GitHub, crée un dépôt **public** nommé `ednid-factory` (compte `Hiryonn`). Il doit être public pour que les launchers puissent télécharger les mises à jour sans mot de passe.
3. Dans ce dossier, ouvre un terminal et tape :

```bash
git init
git add -A
git commit -m "Ednid Factory 1.0.0"
git branch -M main
git remote add origin https://github.com/Hiryonn/ednid-factory.git
git push -u origin main
git tag v1.0.0
git push --tags
```

4. GitHub construit la version 1.0.0 et la publie dans *Releases* (environ 5 minutes, suivi dans l'onglet *Actions*). Télécharge `Ednid-Factory-Setup-1.0.0.exe` depuis la Release et installe-le : **c'est le dernier installateur que tu auras à lancer à la main.**

### Publier une mise à jour

Modifie le code, puis double-clique sur `publier-mise-a-jour.bat`. Il te demande le type de mise à jour et ce qui change, augmente le numéro de version, et envoie tout sur GitHub. GitHub construit et publie la nouvelle version, et tous les launchers installés se mettent à jour seuls.

> Le dépôt GitHub doit s'appeler `Hiryonn/ednid-factory`. Pour un autre nom, change `owner`/`repo` dans `build.publish` de `package.json` et le lien dans `publier-mise-a-jour.bat`.

### Construire un installateur à la main (optionnel)

Double-clique sur `creer-installateur.bat` : l'installateur arrive dans `dist`. Pratique pour tester, mais ce n'est plus nécessaire pour les mises à jour.

> Windows SmartScreen peut afficher « Windows a protégé votre ordinateur » car l'installateur n'est pas signé : clique sur *Informations complémentaires* → *Exécuter quand même*.

## Profils et amis

Le launcher utilise **le même compte et les mêmes amis qu'Ednid Chat** (même projet Supabase).

- Onglet **Amis** : connexion avec le compte Ednid Chat (ou création d'un compte), liste des amis avec leur statut et le logiciel qu'ils utilisent, demandes d'ami reçues et envoyées, ajout d'un ami par son nom d'utilisateur.
- Clique sur un ami pour voir **sa bibliothèque** : logiciels et jeux, temps d'utilisation, dernière session, et « Tu l'as aussi » / « Voir dans la boutique ».
- **Paramètres → Confidentialité** : bibliothèque visible par tes amis ou privée, et choix de montrer ou non le logiciel que tu utilises.
- Seuls le nom, la version et le temps d'utilisation sont partagés : jamais l'emplacement des fichiers sur ton PC.
- Sans compte, le launcher fonctionne normalement.

### Mise en place (une seule fois)

Dans le projet Supabase d'Ednid Chat : **SQL Editor → New query**, colle le contenu de `supabase/launcher.sql`, puis **Run**. Le script ajoute la table des bibliothèques et ses règles de sécurité, sans rien changer à Ednid Chat. Il peut être relancé sans risque.

La configuration Supabase (URL et clé publique) est dans `src/config.js`, la même que dans Ednid Chat. La bibliothèque `supabase-js` est copiée automatiquement dans `src/vendor/` par `npm install`.

## Icônes et images de fond

Quand un logiciel ou un jeu est ajouté (installé depuis la boutique, ajouté à la main ou exporté par un éditeur), le launcher :
- récupère l'icône du `.exe` en haute définition ;
- génère une image de fond à partir de cette icône (couleurs dominantes, halo, grande icône en filigrane).

Sur la page de chaque logiciel, la carte *Personnaliser* permet de choisir une autre image de fond ou une autre icône, ou de tout recréer à partir du logiciel.

## Ce qu'il fait

- **Bibliothèque** : deux rayons, *Logiciels* et *Jeux*, avec recherche et filtres.
- **Boutique** : lit le catalogue en ligne et installe en un clic (téléchargement avec progression, annulation, extraction).
- **Mises à jour** : si la version du catalogue est plus récente que celle installée, le bouton devient *Mettre à jour*.
- **Lancement** + **temps d'utilisation** et date de dernière session.
- **Jeux créés par tes éditeurs** : détectés automatiquement dans `Documents/Ednid Factory/Jeux`, avec le badge « Créé avec … ». La page d'un logiciel liste les jeux créés avec lui.
- **Ajout manuel** d'un jeu ou d'un logiciel (n'importe quel `.exe`).

## Publier un logiciel (ou un jeu) dans la boutique

1. Compile le logiciel. Deux formats possibles : un **zip** du dossier (l'exe à la racine du zip), ou directement le **.exe** si le logiciel tient en un seul fichier.
2. Publie le zip dans une *Release* GitHub du dépôt du logiciel.
3. Ajoute/modifie l'entrée dans `catalog.json` :

```json
{
  "id": "ednid-paint",
  "kind": "software",          // "software" ou "game"
  "name": "Ednid Paint",
  "tagline": "Retouche photo et dessin par calques",
  "description": "…",
  "version": "1.0.0",          // augmente-la pour déclencher une mise à jour
  "size": "120 Mo",
  "color": "#3b82f6",
  "icon": "🎨",
  "cover": "https://…/cover.png",     // optionnel
  "banner": "https://…/banner.png",   // optionnel
  "download": "https://github.com/Hiryonn/ednid-paint/releases/latest/download/Ednid-Paint.zip",
  "executable": "Ednid Paint.exe",
  "changelog": "…",
  "madeWith": "ednid-pokemon-studio"  // pour un jeu : le logiciel qui l'a créé
}
```

4. Envoie le changement sur GitHub (`git add -A`, `git commit -m "Catalogue"`, `git push`). Le launcher lit `catalog.json` directement dans le dépôt `Hiryonn/ednid-factory` (adresse `CATALOG_URL` en haut de `main.js`) : tous les launchers voient le nouveau logiciel au prochain démarrage, sans mise à jour du launcher. Indicateur en haut à droite : « En ligne » = catalogue GitHub chargé, « Hors ligne » = catalogue intégré utilisé.

Le catalogue est vide au départ : ajoute une entrée par logiciel dans le tableau `"apps"`.

## Exporter un jeu depuis un éditeur

Dans le processus principal Electron de tes éditeurs, copie `sdk/ednid-export.js` puis :

```js
const { exportToLauncher } = require('./ednid-export');
await exportToLauncher({
  buildDir: cheminDuBuild,
  name: 'Mon fangame',
  executable: 'Game.exe',
  madeWith: 'ednid-pokemon-studio',
  version: '0.1.0',
});
```

Le jeu apparaît aussitôt dans la bibliothèque du launcher. Sans le module, il suffit de mettre le jeu dans un sous-dossier de `Documents/Ednid Factory/Jeux` avec un fichier `ednid-game.json` (format visible dans *Paramètres*).

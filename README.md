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

Le launcher utilise **le même compte et les mêmes amis que Midcord** (même projet Supabase).

- Onglet **Amis** : connexion avec le compte Midcord (ou création d'un compte), liste des amis avec leur statut et le logiciel qu'ils utilisent, demandes d'ami reçues et envoyées, ajout d'un ami par son nom d'utilisateur.
- Clique sur un ami pour voir **sa bibliothèque** : logiciels et jeux, temps d'utilisation, dernière session, et « Tu l'as aussi » / « Voir dans la boutique ».
- **Paramètres → Confidentialité** : bibliothèque visible par tes amis ou privée, et choix de montrer ou non le logiciel que tu utilises.
- Seuls le nom, la version et le temps d'utilisation sont partagés : jamais l'emplacement des fichiers sur ton PC.
- Sans compte, le launcher fonctionne normalement.

### Mise en place (une seule fois)

Dans le projet Supabase de Midcord : **SQL Editor → New query**, colle le contenu de `supabase/launcher.sql`, puis **Run**. Le script ajoute la table des bibliothèques et ses règles de sécurité, sans rien changer à Midcord. Il peut être relancé sans risque.

La configuration Supabase (URL et clé publique) est dans `src/config.js`, la même que dans Midcord. La bibliothèque `supabase-js` est copiée automatiquement dans `src/vendor/` par `npm install`.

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

Tous les logiciels sont publiés de la même façon : un **zip du dossier complet** (`<Nom>-win.zip`, le `.exe` à la racine) dans une *Release* GitHub. C'est le seul format que le launcher installe.

### Une seule fois par dépôt

Copie `modeles/release.yml` dans le dépôt du logiciel, sous `.github/workflows/release.yml`.
- Logiciel Electron : rien d'autre à faire (nom et version lus dans `package.json`).
- Autre logiciel (ex. PhotoDraw en Go) : remplis `APP_NAME` en haut du fichier, mets la version dans un fichier `VERSION` et ajoute un script `ednid-build.ps1` qui remplit `dist/win-unpacked` (voir le dépôt PhotoEditor).

### À chaque version

1. Augmente la version (`package.json` ou `VERSION`), envoie sur GitHub.
2. Publie le tag `vX.Y.Z` (Release sur GitHub ou tag dans GitHub Desktop). Si le tag ne correspond pas à la version, la publication s'arrête avec un message clair.
3. Quand le zip est dans la Release (environ 5 minutes), mets le catalogue à jour :

   ```
   node scripts/maj-catalogue.js ednid-chat --changelog "Ce qui change"
   ```

   Le script remplit `version`, `download` (lien vers cette version précise) et `sha256`.
4. Envoie `catalog.json` sur GitHub. Tous les launchers voient la nouvelle version au prochain démarrage.

### Format d'une entrée de `catalog.json`

```json
{
  "id": "ednid-paint",                // minuscules, chiffres, tirets ; unique
  "kind": "software",                 // "software" ou "game"
  "name": "Ednid Paint",
  "tagline": "Retouche photo et dessin par calques",
  "description": "…",
  "version": "1.0.0",                 // X.Y.Z ; augmente-la pour déclencher une mise à jour
  "color": "#3b82f6",
  "download": "https://github.com/Hiryonn/ednid-paint/releases/download/v1.0.0/Ednid-Paint-win.zip",
  "executable": "Ednid Paint.exe",
  "sha256": "64 caractères hexadécimaux",
  "changelog": "…",
  "madeWith": "ednid-pokemon-studio"  // pour un jeu : le logiciel qui l'a créé
}
```

Obligatoires : `id`, `kind`, `name`, `version`, `download`, `executable`, `sha256`. Le lien doit viser une version précise (`/releases/download/vX.Y.Z/`), pas `latest` : sinon l'empreinte ne correspondrait plus dès la version suivante.

### Contrôle automatique

À chaque envoi de `catalog.json`, l'action **Catalogue** (onglet *Actions*) vérifie : JSON valide, champs obligatoires, identifiants uniques, numéros de version, lien qui répond et qui correspond à la version, empreinte SHA-256 identique à celle du fichier publié. En cas d'erreur, l'envoi est marqué en rouge et la ligne fautive est indiquée. Même contrôle sur ton PC : `node scripts/verifier-catalogue.js`.

Le launcher lit `catalog.json` directement dans le dépôt (adresse `CATALOG_URL` en haut de `main.js`). Indicateur en haut à droite : « En ligne » = catalogue GitHub chargé, « Hors ligne » = catalogue intégré utilisé.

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

# Ednid Factory — Launcher

Launcher façon Steam pour installer, mettre à jour et lancer les logiciels Ednid Factory, ainsi que les jeux créés avec eux.

## Lancer le launcher

```bash
npm install
npm start
```

## Créer l'installateur (.exe)

**Méthode simple (sur ton PC Windows)** : installe [Node.js LTS](https://nodejs.org), puis double-clique sur `creer-installateur.bat`. À la fin, le dossier `dist` s'ouvre avec `Ednid-Factory-Setup-1.0.0.exe`.

**Méthode automatique (GitHub)** : mets le projet dans un dépôt GitHub. À chaque push, l'onglet *Actions* construit l'installateur (à télécharger dans *Artifacts*). Pour le publier dans une Release :

```bash
git tag v1.0.0
git push origin v1.0.0
```

L'installateur est en français, permet de choisir le dossier d'installation, crée les raccourcis Bureau et menu Démarrer, ajoute un désinstalleur dans les Paramètres Windows et lance Ednid Factory à la fin.

Pour une nouvelle version : augmente `"version"` dans `package.json`. Pour changer l'icône : remplace `build/icon.ico` et `build/icon.png`.

> Windows SmartScreen peut afficher « Windows a protégé votre ordinateur » car l'installateur n'est pas signé : clique sur *Informations complémentaires* → *Exécuter quand même*.

## Ce qu'il fait

- **Bibliothèque** : deux rayons, *Logiciels* et *Jeux*, avec recherche et filtres.
- **Boutique** : lit le catalogue en ligne et installe en un clic (téléchargement avec progression, annulation, extraction).
- **Mises à jour** : si la version du catalogue est plus récente que celle installée, le bouton devient *Mettre à jour*.
- **Lancement** + **temps d'utilisation** et date de dernière session.
- **Jeux créés par tes éditeurs** : détectés automatiquement dans `Documents/Ednid Factory/Jeux`, avec le badge « Créé avec … ». La page d'un logiciel liste les jeux créés avec lui.
- **Ajout manuel** d'un jeu ou d'un logiciel (n'importe quel `.exe`).

## Publier un logiciel (ou un jeu) dans la boutique

1. Compile le logiciel, zippe le dossier (l'exe doit être à la racine du zip).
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

4. Le launcher lit le catalogue en ligne à l'adresse `CATALOG_URL` (en haut de `main.js`). Crée un dépôt GitHub `ednid-factory-catalog` contenant ce `catalog.json`, ou change l'URL. Sans connexion, il utilise le `catalog.json` fourni avec le launcher.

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

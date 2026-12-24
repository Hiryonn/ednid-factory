# Ednid Factory — Launcher

Launcher façon Steam pour installer, mettre à jour et lancer les logiciels Ednid Factory, ainsi que les jeux créés avec eux.

## Lancer le launcher

```bash
npm install
npm start
```

## Premier lancement guidé

Au tout premier démarrage, un écran d'accueil (`src/accueil.js`) propose trois étapes :
1. **Compte** : se connecter avec son compte Midcord ou en créer un (facultatif).
2. **Logiciels** : cases à cocher par packs, *Animés* (AniWatch, AniRate, AniQuizz), *Bureau* (Sheets, Writer, Notes), *Entre amis* (Midcord, Spot-On), puis les autres logiciels du catalogue. Les packs sont définis dans `PACKS`, en haut du fichier.
3. **Apparence** : thème sombre ou clair et couleur, appliqués tout de suite.

Toute la sélection s'installe en une fois avec **une seule barre de progression** (pondérée par la taille des logiciels), qui reste affichée en haut du launcher une fois l'accueil fermé, avec *Annuler* et *Réessayer*. Ceux qui utilisaient déjà le launcher ne voient pas cet écran (`settings.onboardingDone`) ; il se rouvre avec *Paramètres → Launcher → Revoir*.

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

## Sur Mac

GitHub construit aussi le launcher pour Mac (macOS 11 ou plus récent) : `Ednid-Factory-X.Y.Z-mac-arm64.dmg` (Apple Silicon) et `-mac-x64.dmg` (Intel). Ouvre le .dmg et glisse Ednid Factory dans Applications.

- **Sans compte développeur Apple** (99 $ par an), macOS bloque la première ouverture : Réglages Système → Confidentialité et sécurité → *Ouvrir quand même*. Le launcher annonce ses mises à jour, mais il faut les télécharger et les glisser dans Applications à la main.
- **Avec un compte**, ajoute les secrets décrits en haut de `.github/workflows/build.yml` : l'app est signée et notarisée, elle s'ouvre normalement et se met à jour toute seule.
- Les logiciels vont dans `~/Applications/Ednid Factory` et les jeux dans `~/Ednid Factory/Jeux` (pas dans Documents, qu'iCloud peut synchroniser). Leurs mises à jour restent automatiques.
- Pas de mises à jour légères ni de raccourcis bureau sur Mac. Les jeux exportés ou partagés en `.exe` ne s'y ouvrent pas.

Ce qui change d'un système à l'autre est dans `plateforme.js`. Test : `node scripts/test-mac.js` (complet sur un Mac, en partie sous Windows).

## Sur Android

Télécharge [`Ednid-Factory-1.13.0.apk`](https://github.com/Hiryonn/ednid-factory/releases/download/v1.13.0/Ednid-Factory-1.13.0.apk) (dernière version Android, lien aussi dans `android.json`) avec ton téléphone (Android 8 ou plus récent) et accepte l'installation d'applications inconnues. Les logiciels s'installent ensuite depuis la Boutique ; Android demande une confirmation pour chacun.

- Le launcher est dans `android/app`, la base commune des logiciels dans `android/coque`, et ce qui est propre à chaque logiciel dans le dossier `android/` de son dépôt.
- Construire un logiciel : `node scripts/android-app.js <dossier du logiciel>`. Le launcher et tous les logiciels doivent être signés avec la même clé (jamais dans un dépôt).
- Champ `timeTrophies` du catalogue (`true`, facultatif) : pour un logiciel rangé dans les jeux (`"kind": "game"`) qui n'a pas ses propres succès ; il garde les trophées de temps d'utilisation.
- Champ `android` du catalogue : version, `package`, lien du `.apk`, `sha256` et taille. Sans lui, le logiciel apparaît « Pas encore sur Android ». `android.json` annonce les mises à jour du launcher.
- Pas de temps de jeu, de succès ni de mise à jour en arrière-plan sur Android.

## Profils et amis

Le launcher utilise **le même compte et les mêmes amis que Midcord** (même projet Supabase).

- Onglet **Amis** : connexion avec le compte Midcord (ou création d'un compte), liste des amis avec leur statut et le logiciel qu'ils utilisent, demandes d'ami reçues et envoyées, ajout d'un ami par son nom d'utilisateur.
- Clique sur un ami pour voir **sa bibliothèque** : logiciels et jeux, temps d'utilisation, dernière session, et « Tu l'as aussi » / « Voir dans la boutique ».
- **Paramètres → Confidentialité** : bibliothèque visible par tes amis ou privée, et choix de montrer ou non le logiciel que tu utilises.
- Seuls le nom, la version et le temps d'utilisation sont partagés : jamais l'emplacement des fichiers sur ton PC.
- Sans compte, le launcher fonctionne normalement.

### Mise en place (une seule fois, et après chaque mise à jour de ce fichier)

Dans le projet Supabase de Midcord : **SQL Editor → New query**, colle le contenu de `supabase/launcher.sql`, puis **Run**. Le script ajoute les tables du launcher (bibliothèques, profils, activité, fil, partages) et leurs règles de sécurité, sans rien changer à Midcord. Il peut être relancé sans risque.

> Version 1.5 : il faut **relancer** `supabase/launcher.sql` pour créer les tables de la communauté. Tant que ce n'est pas fait, le launcher fonctionne mais l'onglet Activité affiche un avertissement.

> Version 1.7 : exécute aussi **`supabase/avis.sql`** (même méthode, une seule fois) pour les avis de tes amis. Sans lui, la carte « Avis de tes amis » indique simplement que la base n'est pas encore à jour.

> AniRate : exécute **`supabase/anirate.sql`** (même méthode, une seule fois) pour les listes d'animés en ligne (une liste par compte, visible par toi et tes amis). Sans lui, AniRate garde la liste sur le PC.
>
> GameRate : exécute **`supabase/gamerate.sql`** (même méthode, une seule fois) pour les listes de jeux en ligne. Sans lui, GameRate garde la liste sur le PC.

> Version 1.8 : **relance** `supabase/launcher.sql` pour créer les tables `launcher_challenges` (défis et classement entre amis) et `launcher_wrapped` (récap partagé dans Midcord).

## Saison : défis entre amis et Ednid Wrapped

Onglet **Saison** :
- **Défis limités dans le temps** (« 5 h d'écoute cette semaine », « 100 messages cette semaine », « Avent créatif »…). Les défis hebdomadaires repartent chaque lundi. Un défi réussi donne un badge de saison sur le profil et un message dans le fil des amis.
- **Classement entre amis** pour chaque défi et pour la saison (nombre de défis réussis). Il faut être connecté (onglet Amis).
- **Ednid Wrapped** : récap de l'année (temps par logiciel, morceaux les plus écoutés dans Spot-On, épisodes et animés terminés, images exportées dans PhotoDraw, messages envoyés dans Midcord). « Partager dans Midcord » copie un lien que Midcord affiche en carte, et « Copier en texte » donne une version texte.

Les compteurs sont gardés jour par jour (400 jours) dans `state.json`. Pour l'année en cours, les jours d'avant la version 1.8 sont remplacés par les totaux depuis tes débuts (indiqué sous le récap).

**Changer de saison ou de défis** : modifie `challenges.json` à la racine du dépôt et envoie-le. Le launcher le relit à chaque démarrage (copie intégrée si GitHub ne répond pas). Format :

```json
{
  "season": { "id": "hiver-2026", "name": "Saison d'hiver 2026", "start": "2026-12-01", "end": "2027-02-28", "color": "#38bdf8" },
  "challenges": [
    { "id": "ecoute-5h", "title": "5 h d'écoute cette semaine", "description": "…", "icon": "🎧",
      "metric": "stat:music_seconds", "unit": "hours", "goal": 18000, "repeat": "week" },
    { "id": "avent-creatif", "title": "Avent créatif", "icon": "🎄", "metric": "stat:photodraw_exports", "goal": 24,
      "start": "2026-12-01", "end": "2026-12-24" }
  ]
}
```

- `metric` : `stat:<compteur>` (voir « Compteurs connus » plus bas), `time:*` (secondes dans tous les logiciels), `time:<id>` (secondes dans un logiciel), `days` (jours avec au moins 5 min d'utilisation), `messages` (messages Midcord, compte nécessaire).
- `repeat: "week"` = du lundi au dimanche ; sinon `start`/`end` (par défaut, toute la saison). `unit: "hours"` affiche des heures pour un objectif en secondes.
- Ne change pas l'`id` d'un défi en cours : la progression et le classement en dépendent.

La page `docs/wrapped.html` sert de page d'accueil au lien partagé (à publier avec GitHub Pages : *Settings → Pages → Branch main, dossier /docs*). Midcord n'en a pas besoin pour afficher la carte.

## Boutique

- **Toujours à jour** : le catalogue est relu à chaque ouverture de la Boutique (au plus toutes les 20 s), toutes les heures, et avec le bouton **↻ Actualiser**. Une nouvelle version publiée apparaît sans redémarrer le launcher.
- **Pages des logiciels** : galerie de captures (clic pour agrandir), vidéo, configuration requise et historique des versions. Les captures sont rangées dans `media/boutique/` du dépôt.
- **Avis de tes amis** : une note de 1 à 5 étoiles et un petit mot (300 caractères) sur la page d'un logiciel ou d'un jeu du catalogue, comme les recommandations de Steam. Visibles par toi et tes amis seulement (règle imposée par la base). La note moyenne de tes amis s'affiche aussi sur les vignettes de la Boutique. Il faut avoir installé le logiciel pour donner son avis.
- **Bientôt disponible et liste de souhaits** : les logiciels et jeux annoncés (`upcoming` dans `catalog.json`) ont leur page avec captures et date de sortie prévue. *♡ Ajouter à ma liste de souhaits* : à la sortie, une notification Windows te prévient et il est retiré de la liste.

## Actualités

Onglet **Actualités** : tout ce qui sort, du plus récent au plus ancien, groupé par jour avec **l'heure de sortie** :
- les nouvelles versions d'**Ednid Factory** (ajoutées à `news.json` par `publier-mise-a-jour.bat`) ;
- les logiciels qui **arrivent** dans la Boutique et chacune de leurs **mises à jour** (lues dans `catalog.json`, avec le détail des changements) ;
- les **annonces** de `news.json`.

Filtres *Tout / Boutique / Ednid Factory / Annonces*, repère « Nouveau » depuis ta dernière visite (point bleu sur l'onglet). Les dates de `catalog.json` et de `news.json` contiennent l'heure (`2026-12-02T17:42:10Z`) ; une date seule (`2026-12-02`) reste acceptée.

## Mode développeur

L'onglet **Atelier** est visible par tous. *Paramètres → Développeur → Mode développeur* n'apparaît que pour le compte de Xarrin (GitHub Hiryonn) (table `launcher_developers`, `supabase/developpeur.sql`) et affiche l'onglet **Développeur** : valider ou refuser les publications de l'Atelier, ajouter ou supprimer des succès (temps d'utilisation, compteur du logiciel, ou succès envoyé par le logiciel) sur n'importe quel logiciel ou jeu. Le droit est vérifié par le serveur (règles d'accès Supabase et fonctions `launcher_is_developer`, `atelier_review`) : cocher la case ou modifier le launcher ne donne rien à un autre compte.

**Créateur** : chaque page affiche « par … », le propriétaire GitHub du dépôt qui publie le logiciel (tiré du lien de téléchargement ; un champ `creator` dans `catalog.json` le remplace si besoin).

## Communauté

- **Onglet Amis** : la liste de tes amis, puis « Partagé avec toi », ce que font tes amis **en ce moment** (avec **Rejoindre** pour les jeux qui le permettent), et le **fil d'activité** des 14 derniers jours : installations, sessions de plus de 5 min (« Sam a joué 1 h 20 à Mon fangame »), nouveaux jeux créés, succès.
- **Présence détaillée** : les logiciels peuvent dire ce que tu fais (« Édite la carte 3 », « Écoute Shadow is the Light », « Regarde Frieren S1 É4 »). Affiché dans le launcher et dans Midcord (liste d'amis, messages privés, membres, carte de profil).
- **Notifications Windows** : ami connecté, demande d'ami reçue ou acceptée, mise à jour disponible (logiciels et launcher), jeu partagé avec toi. Chaque type se coupe dans *Paramètres → Notifications*. Elles s'affichent quand le launcher est ouvert mais pas au premier plan ; au premier plan, c'est un simple message en bas.
- **Profil** : temps total, logiciels préférés, jeux créés, vitrine de 6 succès au choix (bouton *Choisir*), puis la bibliothèque. Clique sur ton nom en haut à droite pour le voir.
- **Partager** : bouton *↗ Partager* sur la page d'un logiciel ou d'un jeu, pour l'envoyer à un ami avec un petit mot.
- **Confidentialité** (*Paramètres*) : profil visible par tout le monde / tes amis / toi seul ; montrer ou non ce que tu fais, avec ou sans le détail ; publier ou non dans le fil ; et logiciel par logiciel : *Tout montrer*, *Nom seulement* ou *Masqué* (le logiciel n'apparaît alors nulle part). L'activité et le fil ne sont jamais visibles hors de tes amis : c'est la base de données qui l'impose.

Les liens `ednid-factory://join/<id>`, `ednid-factory://profile/<id>` et `ednid-factory://app/<id>` ouvrent le launcher (c'est ce qu'utilise Midcord pour *Rejoindre* et *Profil Ednid Factory*). Ils sont enregistrés par l'installateur et à chaque démarrage du launcher.

## Présence et succès dans tes logiciels

Mets `sdk/ednid-presence.js` dans le processus principal Electron du logiciel (via `sdk/copies.json` et `npm run sdk`, voir `sdk/README.md`) :

```js
const presence = require('./ednid-presence');
presence.setActivity({ details: 'Édite la carte 3', state: 'Projet : Mon fangame' });
presence.setActivity({ details: 'Écoute Shadow is the Light', startedAt: Date.now() });
presence.clearActivity();
presence.unlockAchievement({ id: 'premiere-carte', name: 'Cartographe', description: 'Créer sa première carte' });

// Jeu multijoueur : bouton « Rejoindre » chez tes amis
presence.setActivity({ details: 'Partie en ligne', state: '2 / 4 joueurs', join: { secret: 'salon-8f2a' } });
const secret = presence.joinSecret(process.argv); // reçu en --ednid-join=<secret> quand un ami clique sur Rejoindre
```

Le logiciel est reconnu par le chemin de son `.exe` (il doit être installé par le launcher, exporté dans le dossier des jeux, ou ajouté à la main). Sans launcher ouvert, les appels ne font rien.

Autre langage (PhotoDraw en Go…) : `POST http://127.0.0.1:47615/v1/activity` avec l'en-tête `Content-Type: application/json` et le corps `{ "exe": "<chemin complet du .exe>", "details": "…", "state": "…" }`. Mêmes routes pour `/v1/activity/clear` et `/v1/achievement` (`id`, `name`, `description`). Le port réel est dans `%APPDATA%\Ednid Factory\presence.json`. Renvoie l'activité toutes les 30 s environ : sans nouvelles, elle est effacée quand le logiciel se ferme. L'API n'écoute que sur ton PC et refuse les requêtes venant d'un navigateur.

## Relier un logiciel au launcher (compte, thème, Reprendre, succès Ednid)

Spot-On (Ednid Music), AniWatch, AniRate et PhotoDraw sont reliés au launcher quand il les lance :
- **Compte unique** : ils reconnaissent l'utilisateur connecté au launcher (nom et avatar affichés, pseudo des playlists d'Ednid Music), sans nouvelle connexion.
- **Thème et couleur d'accent communs** : *Paramètres → Apparence* (sombre ou clair, 6 couleurs ou celle de chaque logiciel). Appliqués en direct. Seul le français existe pour l'instant.
- **Reprendre** : sur l'accueil de la bibliothèque (vue en grille) et sur la page de chaque logiciel, le dernier élément ouvert (playlist ou morceau, épisode, projet PhotoDraw). Un clic relance le logiciel au bon endroit.
- **Succès Ednid** : « À l'écoute » (10 h de musique), « Mélomane » (100 h), « Marathon » (100 épisodes), « Otaku » (10 animés terminés), « Artiste » (50 images exportées dans PhotoDraw), « Premier jeu publié ». Ils s'ajoutent aux autres sur le profil, avec le temps de musique et les épisodes vus.

Pour un nouveau logiciel Electron :
1. Ajoute ses chemins dans `sdk/copies.json` puis lance `npm run sdk` : `ednid-link.js` arrive dans son dossier (ex. `src/`), `ednid-ui.js` dans sa page (voir `sdk/README.md`, ne modifie jamais ces copies). Dans le processus principal :
   ```js
   const ednidLink = require('./src/ednid-link');
   const ednid = ednidLink.bindElectron({ ipcMain, getWindow: () => win, nativeImage });
   app.on('second-instance', (_e, argv) => ednid.handleArgv(argv)); // avec app.requestSingleInstanceLock()
   ```
2. Dans le preload, expose `window.ednid` :
   ```js
   contextBridge.exposeInMainWorld('ednid', {
     prefs: () => ipcRenderer.invoke('ednid:prefs'),
     account: () => ipcRenderer.invoke('ednid:account'),
     presence: (a) => ipcRenderer.invoke('ednid:presence', a || null),
     resume: (r) => ipcRenderer.invoke('ednid:resume', r || null),
     stat: (key, n, item) => ipcRenderer.invoke('ednid:stat', key, n, item || null),
     takeResume: () => ipcRenderer.invoke('ednid:take-resume'),
     takeJoin: () => ipcRenderer.invoke('ednid:take-join'),
     on: (ch, cb) => ['prefs', 'account', 'resume-open', 'join'].includes(ch) && ipcRenderer.on('ednid:' + ch, (_e, d) => cb(d)),
   });
   ```
3. Dans la page, charge `ednid-ui.js` (copie de `sdk/`) puis `EdnidUI.init({ accentVars: ['--accent'], accountEl: … })`, et prévois `html[data-theme="light"] { … }` dans le CSS.
4. Appelle `ednid.presence({ details, state })`, `ednid.resume({ title, subtitle, imagePath | image, resume: 'jeton' })` et `ednid.stat('clé', n)`. Au clic sur « Reprendre », le logiciel reçoit `--ednid-resume=jeton` (au démarrage : `ednid.takeResume()`, déjà ouvert : `ednid.on('resume-open', …)`). Même principe pour « Rejoindre » chez un ami (`--ednid-join=secret`) : `ednid.takeJoin()` au démarrage, `ednid.on('join', …)` déjà ouvert.

Compteurs connus (succès Ednid, défis de la saison) : `music_seconds`, `anime_seconds`, `anime_episodes_completed`, `anime_series_completed`, `photodraw_exports`, `anirate_completed` (animés passés en « Terminé » dans AniRate), `gamerate_completed` (jeux finis dans GameRate).

Pour les tops d'Ednid Wrapped, passe aussi le nom de l'élément : `ednid.stat('music_seconds', 30, 'Titre — Artiste')` (Spot-On le fait déjà), `ednid.stat('anime_series_completed', 1, 'Nom de l'animé')`. Même chose en HTTP avec le champ `item` de `/v1/stat` (120 caractères au plus).

Sécurité : le jeton du compte n'est donné qu'aux logiciels **officiels du catalogue** lancés par le launcher (clé secrète `EDNID_LAUNCHER_KEY`, différente à chaque démarrage). Les jeux reçus par lien, de l'Atelier, exportés ou ajoutés à la main ne l'ont jamais. Autre langage : voir `PhotoEditor/desktop/ednid.go` (routes `/v1/preferences`, `/v1/account` avec l'en-tête `X-Ednid-Key`, `/v1/resume`, `/v1/stat`, décrites en tête de `local-api.js`).

La configuration Supabase (URL et clé publique) est dans `src/config.js`, la même que dans Midcord. La bibliothèque `supabase-js` est copiée automatiquement dans `src/vendor/` par `npm install`.

## Icônes et images de fond

Quand un logiciel ou un jeu est ajouté (installé depuis la boutique, ajouté à la main ou exporté par un éditeur), le launcher :
- récupère l'icône du `.exe` en haute définition ;
- génère une image de fond à partir de cette icône (couleurs dominantes, halo, grande icône en filigrane).

Sur la page de chaque logiciel, la carte *Personnaliser* permet de choisir une autre image de fond ou une autre icône, ou de tout recréer à partir du logiciel.

## Ce qu'il fait

- **Bibliothèque** : rayons *Favoris*, *Logiciels* et *Jeux*, avec recherche et filtres. Étoile ☆ sur la page d'un logiciel pour l'ajouter aux favoris ; carte *Collections* pour le ranger dans tes propres collections (« Jeux Fire Emblem », « Outils »…), à choisir ensuite en haut de la barre latérale. Tri par nom, dernier lancement ou temps passé. Bouton ▦ / ☰ : vue grille ou liste.
- **Lancement** (carte sur la page de chaque logiciel ou jeu installé) : options de lancement ajoutées à chaque fois (ex. `--projet "C:\Projets\mon-jeu"`, bouton *Fichier…* pour choisir un chemin), *Lancer en ouvrant un fichier…* pour une seule fois, raccourci sur le bureau, lancement au démarrage de Windows. Le raccourci passe par le launcher (`Ednid Factory.exe --lancer=<id>`) : le temps d'utilisation est compté et les options et mises à jour en attente sont appliquées. Paramètres → *Démarrage* : lancer Ednid Factory avec Windows (réduit dans la barre des tâches).
- **Boutique** : lit le catalogue en ligne et installe en un clic. Fil d'actualités en haut (`news.json`), bouton *Tout mettre à jour*. Chaque page a une galerie de captures, une vidéo, l'historique des versions, la taille du téléchargement, l'espace disque nécessaire et la configuration requise (si le catalogue les indique).
- **File de téléchargements** : les installations se font l'une après l'autre (indicateur en haut à droite). Un téléchargement coupé (Wi-Fi, mise en veille) reprend là où il s'était arrêté, même après un redémarrage. Pendant qu'un logiciel ou un jeu est ouvert, le débit est limité (2 Mo/s par défaut, réglable dans Paramètres → Téléchargements).
- **Mises à jour automatiques** : téléchargées en arrière-plan, installées tout de suite si le logiciel est fermé, sinon à sa fermeture (ou à son prochain lancement depuis le launcher). Réglage général dans Paramètres, et par logiciel sur sa page (carte *Mises à jour*). La pastille sur *Bibliothèque* compte les mises à jour disponibles. Le catalogue est relu toutes les heures.
- **Versions de test** : case « Recevoir les versions de test » sur la page d'un logiciel. Le launcher propose alors la pré-version du catalogue (champ `beta`) si elle est plus récente. Décocher la case propose de revenir à la version normale.
- **Lancement** + **temps d'utilisation** et date de dernière session.
- **Jeux créés par tes éditeurs** : détectés automatiquement dans `Documents/Ednid Factory/Jeux`, avec le badge « Créé avec … ». La page d'un logiciel liste les jeux créés avec lui.
- **Ajout manuel** d'un jeu ou d'un logiciel (n'importe quel `.exe`).

## Publier un logiciel (ou un jeu) dans la boutique

Tous les logiciels sont publiés de la même façon : un **zip du dossier complet** (`<Nom>-win.zip`, le `.exe` à la racine) dans une *Release* GitHub. C'est le seul format que le launcher installe.

### Une seule fois par dépôt

Copie `modeles/release.yml` dans le dépôt du logiciel, sous `.github/workflows/release.yml`.
- Logiciel Electron : rien d'autre à faire (nom et version lus dans `package.json`).
- Autre logiciel (ex. PhotoDraw en Go) : remplis `APP_NAME` en haut du fichier, mets la version dans un fichier `VERSION` et ajoute un script `ednid-build.ps1` qui remplit `dist/win-unpacked` (voir le dépôt PhotoEditor).

### À chaque version : `publier-logiciel.bat`

Double-clique sur `publier-logiciel.bat` dans le dossier du logiciel (le dossier `ednid-factory` doit être à côté, comme dans GitHub Desktop). Le script :

1. demande le type de version (correction, nouveautés, grosse version, **version de test**) et ce qui change ;
2. met la version à jour (`package.json` ou `VERSION`), enregistre et envoie le tag `vX.Y.Z` ;
3. attend que GitHub ait construit le zip et l'ait mis dans la Release (3 à 6 minutes) ;
4. met à jour l'entrée du catalogue (version, lien, SHA-256, date, taille, nouveautés, mise à jour légère ; l'ancienne version passe dans `history`), ajoute une actualité dans `news.json`, vérifie le tout et l'envoie.

**Notes de version riches** : avant de publier, écris les nouveautés dans `notes-de-version.md` (à la racine du dépôt du logiciel, copie le modèle d'`ednid-factory` la première fois) en Markdown : titres, gras, listes, liens et captures `![Légende](notes/capture.png)` (images dans le dossier `notes/` du dépôt). Le script les utilise à la place de la question « ce qui change », transforme les images en liens vers le tag publié, puis vide le fichier. Les notes s'affichent dans le bandeau « Mise à jour installée » au premier lancement de la nouvelle version (launcher et Midcord), dans la Boutique et dans les Actualités. Même chose pour le launcher avec `publier-mise-a-jour.bat`.

**Mises à jour légères** : avec la dernière version de `modeles/release.yml`, chaque Release contient aussi `<Nom>-files.json` (liste des fichiers et leurs empreintes) et, à partir de la deuxième version publiée ainsi, `<Nom>-patch-<ancienne version>.zip` avec seulement les fichiers modifiés (pour Midcord, surtout `app.asar` : quelques Mo au lieu de 113). Le catalogue le note dans `patch`. Le launcher prend ce paquet quand la version installée est exactement l'ancienne et que ses fichiers sont intacts ; il vérifie chaque fichier et revient au zip complet au moindre problème. Le paquet n'est pas publié s'il pèse plus de 60 % du zip complet.

Sans questions : `publier-logiciel.bat 1.2.0 "Ce qui change"` ou `publier-logiciel.bat correction "Ce qui change"`.

**Version de test** (choix 4, ou `publier-logiciel.bat test "Ce qui change"`) : publie `1.3.0-beta.1` (puis `-beta.2`…) comme pré-version GitHub et la range dans le champ `beta` du catalogue, sans toucher la version normale. Seuls ceux qui ont coché « Recevoir les versions de test » la reçoivent. La version normale suivante (choix 1 après une bêta = `1.3.0`) retire le champ `beta`. Il faut la dernière version de `modeles/release.yml` dans le dépôt du logiciel (elle accepte les numéros `-beta.N` et marque la Release comme pré-version).
Nécessite Node.js et Git (celui de GitHub Desktop convient). Si une étape échoue, le script dit où en est la publication et quoi faire.

Pour mettre seulement le catalogue à jour depuis une Release existante : `node scripts/maj-catalogue.js <id> [vX.Y.Z]` (une version `vX.Y.Z-beta.N` va dans `beta`).

### Version Mac d'un logiciel

Mets `MAC: 'oui'` en haut du `release.yml` du logiciel (copié de `modeles/release.yml`, logiciels Electron seulement). GitHub publie alors aussi `<Nom>-mac-arm64.zip` (Apple Silicon) et `<Nom>-mac-x64.zip` (Intel), et `publier-logiciel.bat` remplit le champ `mac` du catalogue. Si la construction Mac échoue, la version Windows sort quand même et les Mac gardent leur version précédente. Un logiciel sans champ `mac` apparaît « Pas encore sur Mac » dans la Boutique des Mac.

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
  "madeWith": "ednid-pokemon-studio", // pour un jeu : le logiciel qui l'a créé

  // Facultatif : page boutique
  "date": "2026-11-30",               // date de la version (rempli par publier-logiciel)
  "size": "112 Mo",                   // taille du téléchargement (rempli par publier-logiciel)
  "diskSpace": "350 Mo",              // espace disque nécessaire (vérifié avant d'installer)
  "screenshots": ["https://…/1.png", { "src": "https://…/2.png", "caption": "Salons vocaux" }],
  "video": "https://www.youtube.com/watch?v=…",   // YouTube, ou un fichier .mp4 / .webm en https
  "requirements": { "os": "Windows 10 ou 11 (64 bits)", "ram": "4 Go", "gpu": "…", "network": "Connexion Internet" },
  "history": [ { "version": "0.9.0", "date": "2026-11-20", "changelog": "…", "media": [] } ], // rempli par publier-logiciel
  "media": [ { "src": "https://…/capture.png", "caption": "…" } ], // captures des notes de version (notes-de-version.md)

  // Facultatif : mise à jour légère (rempli par publier-logiciel)
  "patch": { "from": "0.9.0", "download": "https://…/Ednid-Paint-patch-0.9.0.zip", "sha256": "…", "size": "4 Mo" },

  // Facultatif : version Mac (rempli par publier-logiciel) ; ignorée par les launchers Windows
  "mac": {
    "version": "1.0.0",
    "executable": "Ednid Paint.app",
    "arm64": { "download": "https://…/Ednid-Paint-mac-arm64.zip", "sha256": "…", "size": "110 Mo" },
    "x64": { "download": "https://…/Ednid-Paint-mac-x64.zip", "sha256": "…", "size": "115 Mo" }
  },

  // Facultatif : version de test (remplie par publier-logiciel, choix « version de test »)
  "beta": {
    "version": "1.1.0-beta.1",
    "download": "https://github.com/Hiryonn/ednid-paint/releases/download/v1.1.0-beta.1/Ednid-Paint-win.zip",
    "sha256": "…",
    "changelog": "…",
    "date": "2026-11-30"
  }
}
```

### Logiciels et jeux « à venir »

Annonce un logiciel ou un jeu avant sa sortie dans la liste `upcoming`, à côté de `apps` (les anciennes versions du launcher l'ignorent) :

```json
{
  "apps": [ … ],
  "upcoming": [
    {
      "id": "tactical-emblem",          // le même id servira dans "apps" à la sortie
      "kind": "game",
      "name": "Tactical Emblem",
      "tagline": "…",
      "description": "…",
      "expected": "2027-03",            // 2027-03-01, 2027-03 ou un texte : « Printemps 2027 »
      "color": "#b45309",
      "screenshots": [ … ], "video": "…", "requirements": { … }
    }
  ]
}
```

Pas de téléchargement : à la sortie, retire l'entrée de `upcoming` et ajoute-la à `apps` avec le **même `id`**. Les joueurs qui l'avaient dans leur liste de souhaits sont prévenus.

Obligatoires : `id`, `kind`, `name`, `version`, `download`, `executable`, `sha256`. Le lien doit viser une version précise (`/releases/download/vX.Y.Z/`), pas `latest` : sinon l'empreinte ne correspondrait plus dès la version suivante. Les captures et la vidéo doivent être en `https://` (par exemple des images ajoutées à une Release ou à un dossier `docs/` du dépôt, lien « raw »).

### Actualités : `news.json`

Le fil en haut de la Boutique est lu dans `news.json` du dépôt, comme le catalogue. `publier-logiciel.bat` y ajoute une actualité à chaque version normale. Pour une annonce, ajoute un élément en haut de la liste :

```json
{
  "items": [
    {
      "date": "2026-12-01",
      "type": "announce",               // update, new (nouveau logiciel), announce ou beta
      "title": "Soirée de test samedi",
      "text": "…",
      "app": "ednid-chat",              // facultatif : bouton « Voir Midcord »
      "link": "https://…"               // facultatif : bouton « En savoir plus »
    }
  ]
}
```

Les actualités plus récentes que la dernière visite de la Boutique sont marquées « Nouveau » (point bleu sur l'onglet).

### Contrôle automatique

À chaque envoi de `catalog.json` ou de `news.json`, l'action **Catalogue** (onglet *Actions*) vérifie : JSON valide, champs obligatoires, identifiants uniques, numéros de version, lien qui répond et qui correspond à la version (aussi pour la version de test), empreinte SHA-256 identique à celle du fichier publié, format des champs facultatifs et des actualités. En cas d'erreur, l'envoi est marqué en rouge et la ligne fautive est indiquée. Même contrôle sur ton PC : `node scripts/verifier-catalogue.js`.

Le launcher lit `catalog.json` directement dans le dépôt (adresse `CATALOG_URL` en haut de `main.js`). Indicateur en haut à droite : « En ligne » = catalogue GitHub chargé, « Hors ligne » = dernier catalogue enregistré ou catalogue intégré.

**Mode hors ligne** : le catalogue, les actualités et les défis sont gardés dans `%APPDATA%\Ednid Factory` (`catalog-cache.json`, `news-cache.json`, `challenges-cache.json`). Sans réseau, le launcher démarre tout de suite sur cette copie et affiche le bandeau « Hors ligne » avec sa date, et un bouton « Réessayer ». Les logiciels installés se lancent sans attendre (la synchronisation des sauvegardes dans le cloud est sautée), les installations et mises à jour reprennent au retour du réseau. Chaque requête abandonne au bout de 8 s.

## Maintenance des logiciels installés

Sur la page de chaque logiciel, la carte **Maintenance** propose :

- **Réparer** : compare les fichiers du logiciel à la liste enregistrée à l'installation (taille et SHA-256) et retélécharge seulement ceux qui manquent ou sont abîmés. Les fichiers créés par le logiciel (réglages, données) ne sont pas touchés. Pour une installation faite avant la version 1.2.0 du launcher (sans liste), Réparer réinstalle le logiciel.
- **Revenir à la version X** : après une mise à jour, l'ancienne version est gardée 7 jours dans `Logiciels\.precedent`. Un clic la remet en place ; la version abandonnée n'est plus proposée en mise à jour (bouton « Réinstaller la version … » si tu changes d'avis).
- **Journal** : installations, mises à jour, réparations, et surtout les erreurs : échec d'installation, exécutable introuvable, logiciel fermé avec un code d'erreur (traduit quand il est connu, par exemple « un fichier DLL est introuvable »). Bouton « Copier » pour l'envoyer à quelqu'un. Le journal est dans `%APPDATA%\Ednid Factory\journal.json`.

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

Options en plus de `exportToLauncher` : `saves` (dossier des sauvegardes, ex. `'%APPDATA%/MonFangame/Save'`, ou relatif au dossier du jeu), `achievements` (`[{ id, name, description, hidden }]`) et `atelier: true` (le launcher propose alors de publier le jeu dans l'Atelier).

### SDK des jeux : `sdk/ednid-game.js`

À intégrer **une fois** dans le moteur commun de tes éditeurs ; tous les jeux exportés en profitent ensuite.

```js
const ednid = require('./ednid-game');
ednid.unlock('chap1');                       // succès déclaré dans ednid-game.json
ednid.setPresence('Chapitre 3 — Le pont');   // les amis voient « Utilise Mon jeu — Chapitre 3 »
ednid.saveDir();                             // dossier de sauvegarde synchronisé (ou null)
```

Sans code : le **temps de jeu** et « joue à … » fonctionnent dès que le jeu est lancé par Ednid Factory (ou par son raccourci), et les **sauvegardes** déclarées avec `saves` sont envoyées en ligne à la fin de chaque partie et récupérées avant la suivante, sur n'importe quel PC (il faut être connecté à son compte Ednid Factory). Si une sauvegarde plus récente arrive d'un autre PC, celle de ce PC est gardée dans `%APPDATA%\Ednid Factory\sauvegardes` (5 copies).

## Partager un jeu et l'Atelier

- **Envoyer à un ami** (carte *Partager* d'un jeu exporté) : le launcher zippe le jeu et le publie en Release dans le dépôt public `ednid-jeux` de **ton** compte GitHub (créé tout seul), puis copie un lien `https://hiryonn.github.io/ednid-factory/jeu.html#…`. Ton ami clique : Ednid Factory s'ouvre (lien `ednidfactory://`) et le jeu apparaît dans sa bibliothèque, prêt à installer. Aussi : *+ Ajouter un jeu par lien* en bas de la barre latérale. Les liens ne sont acceptés que s'ils pointent vers une Release GitHub, avec l'empreinte SHA-256 du zip (vérifiée à l'installation).
- **Connexion GitHub** : une seule fois, avec un code à taper sur github.com (pas de mot de passe). Le jeton est chiffré par Windows. Il faut l'application OAuth d'Ednid Factory : `GITHUB_CLIENT_ID` en haut de `main.js` (github.com → Settings → Developer settings → OAuth Apps, *Enable Device Flow* coché).
- **Atelier** (onglet) : jeux **et logiciels** publiés par la communauté (`"kind": "software"` dans `ednid-game.json` pour un logiciel), avec leur créateur (propriétaire GitHub du dépôt `ednid-jeux`, calculé par le serveur). Chaque publication attend la validation d'un développeur avant d'être visible ; une publication refusée repart en validation à sa prochaine version. Filtres Jeux / Logiciels et par éditeur, tri (récents, mieux notés, plus joués), notes de 1 à 5, commentaires, nombre de joueurs. Publier : *Publier dans l'Atelier* sur la carte *Partager*. Tout est visible par tous ; chaque joueur peut **signaler** un jeu, qui est masqué à partir de 3 signalements. Hiryonn (modérateur) voit « À modérer » et peut masquer, remettre en ligne ou supprimer. Autres modérateurs : voir le début de `supabase/atelier.sql`.
- **Statistiques des créateurs** : sur la page de ton jeu dans l'Atelier (visible par toi seul) : installations, joueurs, temps moyen et total, versions installées. Elles sont calculées à partir des bibliothèques que le launcher envoie déjà pour les amis ; les bibliothèques réglées sur « privée » ne sont pas comptées.
- **Serveur** : exécuter dans le projet Supabase de Midcord `launcher.sql`, puis `developpeur.sql`, puis `atelier.sql` (tous relançables). Page des liens : GitHub Pages du dépôt, dossier `docs/`.

## Code signing policy (politique de signature du code)

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

*Signature gratuite fournie par SignPath.io, certificat de la SignPath Foundation. Une fois la signature en place, Windows (Smart App Control, SmartScreen) reconnaît le launcher et son installateur sans qu'il faille désactiver la protection.*

- **Auteurs et relecteurs (committers and reviewers)** : [Hiryonn](https://github.com/Hiryonn)
- **Approbateurs (approvers)** : [Hiryonn](https://github.com/Hiryonn)
- Seuls les fichiers construits par GitHub Actions à partir de ce dépôt public sont signés (workflow `.github/workflows/build.yml`), et chaque version est approuvée à la main avant signature.
- Ce que l'installateur change sur le PC : il installe le launcher dans le dossier choisi, crée les raccourcis Bureau et menu Démarrer, enregistre le lien `ednid-factory://` et ajoute une entrée de désinstallation dans *Paramètres → Applications*.

### Privacy policy (confidentialité)

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it, with these exceptions, which carry no personal data: checking for launcher updates and reading the catalogue, news and challenges from GitHub.

*En français* : sans compte, le launcher ne contacte que GitHub (mises à jour, catalogue, actualités, défis, téléchargement des logiciels que tu choisis d'installer). Si tu te connectes à ton compte Ednid (le même que Midcord), ton profil, tes amis, ta bibliothèque et ton activité sont enregistrés sur le serveur Supabase d'Ednid Factory, selon tes réglages de *Paramètres → Confidentialité*. Rien n'est vendu ni transmis à d'autres.

## Licence

Ednid Factory est un logiciel libre sous licence [MIT](LICENSE).

@echo off
chcp 65001 >nul
title Ednid Factory - Publier une mise à jour
cd /d "%~dp0"

echo.
echo  ==========================================
echo    Ednid Factory - Publier une mise à jour
echo  ==========================================
echo.

where git >nul 2>nul
if errorlevel 1 (
  echo  [ERREUR] Git n'est pas installé : https://git-scm.com
  pause
  exit /b 1
)
if not exist ".git" (
  echo  [ERREUR] Ce dossier n'est pas encore relié à GitHub.
  echo  Suis la section "Première mise en place" du README.
  pause
  exit /b 1
)

echo  Type de mise à jour :
echo    1 = correction        (1.0.0 -^> 1.0.1)
echo    2 = nouveautés        (1.0.0 -^> 1.1.0)
echo    3 = grosse version    (1.0.0 -^> 2.0.0)
set /p CHOIX=" Ton choix [1] : "
set "TYPE=patch"
if "%CHOIX%"=="2" set "TYPE=minor"
if "%CHOIX%"=="3" set "TYPE=major"

echo.
echo  Astuce : pour des notes mises en forme avec des captures, écris-les dans
echo  notes-de-version.md (images dans le dossier notes\) avant de lancer ce script.
set /p MSG=" Qu'est-ce qui change (une ligne) ? : "
if "%MSG%"=="" set "MSG=Mise à jour"

echo.
echo  [1/3] Enregistrement des modifications...
git add -A
git commit -q -m "%MSG%" >nul 2>nul

echo  [2/3] Nouveau numéro de version...
call npm version %TYPE% -m "Version %%s - %MSG%"
if errorlevel 1 (
  echo  [ERREUR] Impossible de changer la version.
  pause
  exit /b 1
)

rem Actualité « Ednid Factory X.Y.Z » dans l'onglet Actualités du launcher
call node scripts\actu-launcher.js "%MSG%"
git add news.json notes-de-version.md
git commit -q -m "Actualités : nouvelle version du launcher" >nul 2>nul

echo  [3/3] Envoi sur GitHub...
git push
if errorlevel 1 goto :pusherr
git push --tags
if errorlevel 1 goto :pusherr

echo.
echo  Envoyé ! GitHub construit la mise à jour (environ 5 minutes).
echo  Suivi : onglet "Actions" du dépôt. Ensuite, chaque launcher installé
echo  la télécharge tout seul et propose de redémarrer.
echo.
start https://github.com/Hiryonn/ednid-factory/actions
pause
exit /b 0

:pusherr
echo  [ERREUR] L'envoi sur GitHub a échoué (connexion ou droits).
pause
exit /b 1

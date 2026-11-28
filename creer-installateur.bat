@echo off
chcp 65001 >nul
title Ednid Factory - Création de l'installateur
cd /d "%~dp0"

echo.
echo  ==========================================
echo    Ednid Factory - Création de l'installateur
echo  ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo  [ERREUR] Node.js n'est pas installé.
  echo  Télécharge la version LTS sur https://nodejs.org puis relance ce fichier.
  echo.
  start https://nodejs.org
  pause
  exit /b 1
)

echo  [1/3] Installation des dépendances (première fois : quelques minutes)...
call npm install
if errorlevel 1 (
  echo  [ERREUR] npm install a échoué.
  pause
  exit /b 1
)

echo.
echo  [2/3] Préparation des outils Windows...
rem electron-builder n'arrive pas à extraire winCodeSign sans droits admin
rem (2 liens symboliques macOS inutiles). On l'extrait nous-mêmes en ignorant ces erreurs.
set "WCS_DIR=%LOCALAPPDATA%\electron-builder\Cache\winCodeSign"
set "WCS_VER=winCodeSign-2.6.0"
if exist "%WCS_DIR%\%WCS_VER%\rcedit-x64.exe" (
  echo  Déjà prêt.
) else (
  if not exist "%WCS_DIR%" mkdir "%WCS_DIR%"
  curl.exe -L -s -o "%WCS_DIR%\%WCS_VER%.7z" "https://github.com/electron-userland/electron-builder-binaries/releases/download/%WCS_VER%/%WCS_VER%.7z"
  if not exist "%WCS_DIR%\%WCS_VER%.7z" (
    echo  [ERREUR] Téléchargement de %WCS_VER% impossible.
    pause
    exit /b 1
  )
  "node_modules\7zip-bin\win\x64\7za.exe" x -y -bd "%WCS_DIR%\%WCS_VER%.7z" "-o%WCS_DIR%\%WCS_VER%" >nul 2>nul
  del "%WCS_DIR%\%WCS_VER%.7z" >nul 2>nul
  if not exist "%WCS_DIR%\%WCS_VER%\rcedit-x64.exe" (
    echo  [ERREUR] Extraction de %WCS_VER% impossible.
    pause
    exit /b 1
  )
  echo  OK.
)

echo.
echo  [3/3] Construction de l'installateur...
call npm run dist
if errorlevel 1 (
  echo  [ERREUR] La construction a échoué. Regarde les messages ci-dessus.
  pause
  exit /b 1
)

echo.
echo  Terminé ! L'installateur est dans le dossier "dist" :
dir /b dist\*.exe
echo.
start "" "%~dp0dist"
pause

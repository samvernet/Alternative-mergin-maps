@echo off
title Mergin Maps
cd /d "%~dp0"
echo.
echo   Mergin Maps demarre sur http://localhost:3000
echo   (fermez cette fenetre pour arreter l'app)
echo.
node server/index.js
pause

#!/bin/sh
cd "$(dirname "$0")"
echo ""
echo "  Mergin Maps démarre sur http://localhost:3000"
echo "  (Ctrl+C pour arrêter l'app)"
echo ""
node server/index.js

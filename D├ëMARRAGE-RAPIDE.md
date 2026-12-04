# 🚀 Démarrage rapide (sur votre ordinateur)

Vous n'avez **besoin ni d'Arena, ni d'aucun compte** : l'app tourne en local.

## Étape 1 — Installer Node.js (une seule fois)

Téléchargez **Node.js LTS** sur <https://nodejs.org> et installez-le (suivant → suivant → terminer).
Vérifiez : ouvrez un terminal (Windows : `Win+R` puis `cmd` ; Mac : application « Terminal ») et tapez :

```
node --version
```

Si une version `v18` ou supérieure s'affiche → c'est bon.

## Étape 2 — Lancer l'app

**Windows** : double-clic sur **`lancer.bat`**

**Mac / Linux** : dans un terminal, depuis le dossier décompressé :

```
chmod +x lancer.sh && ./lancer.sh
```

ou simplement :

```
node server/index.js
```

## Étape 3 — Ouvrir dans le navigateur

Allez sur : **<http://localhost:3000>

Inscrivez-vous, puis cliquez sur **« Projet d'exemple »** → la carte s'ouvre. 🗺️

> Pour arrêter l'app : fermez la fenêtre du terminal (`Ctrl+C` dedans).
> Pour la relancer : le même `lancer.bat` (ou `node server/index.js`).

## Tester la collaboration

1. Dans l'app : **Partager** → copiez le **code d'invitation**
2. Ouvrez un **2e onglet** du navigateur (ou un navigateur différent, ou le téléphone sur la même machine : `http://localhost:3000`)
3. Inscrivez un 2e compte → **Rejoindre** → collez le code
4. Dessinez dans les deux : **tout se synchronise en direct** ✨

## Les fichiers

| Fichier / dossier | Rôle |
|---|---|
| `lancer.bat` / `lancer.sh` | Démarre l'app (double-clic) |
| `server/` | Le serveur (API, temps réel, cartes) |
| `public/` | L'interface (page web) |
| `data/` | Vos données — créées au 1er lancement (à sauvegarder pour garder vos projets) |
| `README.md` | Documentation technique complète |

## Rien à installer de plus

Aucune dépendance npm : tout est embarqué (y compris Leaflet). Seul Node.js est requis.

---

### ☁️ Et pour y accéder de partout (sans ce dossier) ?

Voir la section « Déploiement » du `README.md` : dépôt GitHub + hébergement gratuit
(Render) → l'app devient une adresse web publique, accessible depuis n'importe où.

# 🗺️ Mergin Maps — reconstitution web

Une application de **collecte de données géolocalisées collaborative**, inspirée de [Mergin Maps](https://merginmaps.com) (l'outil de terrain basé sur QGIS). Zéro dépendance npm côté serveur, temps réel intégré.

## Démarrage

```bash
node server/index.js        # ou : npm start
# → http://localhost:3000
```

Requis : Node.js ≥ 18. Aucune installation de dépendances.

## Fonctionnalités

### 🗺️ Carte & collecte
- Carte interactive OpenStreetMap (tuiles proxifiées et mises en cache en local, repli « quadrillage » hors ligne)
- Dessin de **points, lignes et polygones** avec retour visuel (fantôme, sommets, double-clic pour terminer, `Entrée`, `Retour arrière` pour annuler)
- Édition des **sommets** par glisser-déposer, suppression, popups avec photos
- **Formulaires d'attributs personnalisables** par couche : texte, texte long, nombre, date, liste de choix, oui/non, champ requis
- **Photos** multiples par élément (JPEG/PNG/WebP/GIF, contrôle de format par signature)
- **Géolocalisation GPS** (bouton Ma position, raccourci `M`)
- Raccourcis clavier : `S` sélection, `P` point, `L` ligne, `G` polygone, `A` tout afficher, `Échap`

### 👥 Collaboration (temps réel)
- **Synchronisation SSE** : créations/modifications/suppressions propagées en direct à tous les connectés
- **Présence** : pastilles des collaborateurs en ligne dans la barre haute + marqueurs de position sur la carte
- **Fil d'activité** : qui a fait quoi, quand
- **Projets partagés** : invitation par pseudo (rôles **éditeur** / **lecteur**) ou **code d'invitation**
- **Gestion des conflits** : contrôle de version, bannière « modifié par un autre » avec choix écraser/recharger
- **Mode hors ligne** : les modifications sont appliquées localement, mises en file d'attente et rejouées à la reconnexion (indicateur d'état : synchronisé / en attente / hors ligne)

### 🏗️ Projet d'exemple
Bouton « Projet d'exemple » : couche de lieux d'intérêt, sentiers (lignes) et zone de travail (polygone) autour d'Hyères, avec données de démonstration.

## Architecture

```
mergin-maps/
├── server/               # Node.js pur — zéro dépendance
│   ├── index.js          # HTTP : statique, API, tuiles, uploads
│   └── lib/
│       ├── api.js        # REST + auth + projets + couches + features + photos
│       ├── db.js         # persistance JSON atomique (data/db.json)
│       ├── sse.js        # diffusion temps réel + présence
│       ├── tiles.js      # proxy OSM (cache disque + repli SVG)
│       └── util.js
├── public/
│   ├── index.html        # coque + jeu d'icônes SVG
│   ├── css/app.css
│   ├── js/
│   │   ├── main.js       # auth, liste des projets, routage
│   │   ├── api.js        # client HTTP + token
│   │   ├── store.js      # état global, SSE, file hors ligne, mutations
│   │   ├── map.js        # rendu Leaflet, présence, GPS, popups
│   │   ├── drawing.js    # outils de dessin
│   │   ├── form.js       # formulaire dynamique + photos + conflits
│   │   └── editor.js     # panneaux couches/activité, partage, réglages
│   └── vendor/           # Leaflet 1.9.4 (embarqué, pas de CDN)
└── data/                 # créé au premier lancement
    ├── db.json           # base (utilisateurs, projets, features…)
    ├── uploads/          # photos
    └── tilecache/        # tuiles OSM mises en cache
```

## API (aperçu)

| Méthode | Route | Rôle |
|---|---|---|
| POST | `/api/auth/register` `/login` `/logout` | inscription, session (token 30 j) |
| GET/POST | `/api/projects` | liste / création |
| GET | `/api/projects/:id/snapshot` | projet + couches + features + membres |
| POST | `/api/projects/join` | rejoindre par code |
| POST | `/api/projects/:id/collaborators` | inviter (owner) |
| POST | `/api/projects/:id/layers` · PATCH/DELETE `/api/layers/:id` | gestion des couches |
| POST | `/api/projects/:id/features` · PATCH/DELETE `/api/features/:id` | éléments (versions → 409 en cas de conflit) |
| POST | `/api/features/:id/photos` | upload photo (corps binaire) |
| GET | `/api/projects/:id/stream` | SSE temps réel + présence |
| POST | `/api/demo` | projet d'exemple |

## Sécurité (démo)

- Mots de passe hachés (scrypt + sel), comparaison à temps constant
- Vérification d'appartenance à chaque requête, rôles owner/éditeur/lecteur
- Chemins statiques et uploads protégés contre les traversées, limites de taille
- Ne pas exposer tel quel sur Internet sans reverse proxy TLS + rate limiting

## Tests

```bash
# API : voir la batterie de tests curl
# Frontend (Playwright) : 21 vérifications — inscription, dessin, temps réel, lecteur
cd ../pwtest && node smoke.mjs
```

## Limites connues

- Données locales (pas de multi-instances serveur) — un seul processus Node
- Dernière écriture gagnée en cas de conflit simultané (choix explicite en cas de détection)
- Pas d'import de projets QGIS (`.qgz`) ni de mode hors ligne complet (service worker)

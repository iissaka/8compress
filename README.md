# 8compress — Compressez et envoyez vos fichiers

Compressez vos PDF et vos photos directement dans le navigateur, puis envoyez-les sur WhatsApp avec peu de mégas.
**Aucun fichier n'est envoyé sur un serveur** : tout se passe sur l'appareil de l'utilisateur.

## Ce que fait la page

- **Pages scannées** (texte sur fond clair) : séparation « MRC ». Le texte reste en pleine résolution
  en noir et blanc net (1 bit) ; le fond, les cases grisées et les tampons de couleur passent dans une
  petite image JPEG dessinée dessous. Le texte ne devient jamais flou.
- **Photos et illustrations** : réduction et recompression JPEG.
- **Texte et dessins vectoriels** : conservés tels quels (nets, sélectionnables) ; les flux non compressés
  sont compressés sans perte et les objets inutilisés sont retirés.
- **Photos** (JPG, PNG, WebP, GIF, BMP…) : 3 choix, toujours plus légers que l'original.
  **HD** (1920 px) renforce la netteté selon la photo (contours accentués, grain non amplifié, sans halo),
  Standard et Économie max sont de plus en plus légers.
- **Toutes les façons courantes d'enregistrer une image dans un PDF** sont lues : Flate, LZW, RunLength,
  JPEG, encodages texte ASCII85 / ASCIIHex, prédicteurs PNG et TIFF ; gris, RVB, CMJN, ICC, palettes ;
  1 à 16 bits. Les images répétées (logo sur chaque page) ne sont gardées qu'une fois.
- **Bandes de couleur, aplats et QR codes** des cartes et documents : les grandes zones sombres gardent
  leurs couleurs, seul le texte posé sur le papier passe en noir net.
- **PDF protégé ou illisible** : chaque page est redessinée en image (méthode de secours, PDF.js).
- 3 qualités : Haute qualité, Standard, Économie max. Seule la qualité conseillée est calculée tout de
  suite ; les autres sont estimées (« ≈ ») puis calculées si on les choisit.
- Le travail sur les images tourne dans des workers ([compresseur-worker.js](compresseur-worker.js)),
  la page reste fluide.

Mesure de référence : document scanné de 486 pages (441 Mégas) → 56 Mégas en Économie max,
texte net à 2,5× de zoom.

## Lancer en local

Les workers et PDF.js ne fonctionnent pas en ouvrant `index.html` directement (`file://`).
Servez le dossier en HTTP, par exemple :

```sh
npx serve .
```

## Tests

Une batterie de tests fait passer une trentaine de fichiers d'essai (fabriqués par les tests, aucun fichier
personnel) dans la vraie page, pour les 3 qualités : chaque résultat doit être plus léger, lisible, et
fidèle à l'original (pages rendues et comparées pixel par pixel ; une photo doit être au moins aussi
fidèle qu'un JPEG ordinaire du même poids). Les fichiers abîmés doivent être refusés avec un message.

```sh
python -m http.server 8080 --bind 127.0.0.1   # dans un autre terminal
node tests/lancer.mjs                          # SAUVER=dossier pour garder les fichiers produits
```

Ajoutez un cas dans [tests/corpus.js](tests/corpus.js) dès qu'un fichier réel pose problème.

## Déploiement

Site statique, sans étape de build.

- **Vercel** (principal) : https://8compress.vercel.app. Chaque envoi sur `main` est publié
  automatiquement. Les en-têtes HTTP de sécurité sont dans [vercel.json](vercel.json).
- **GitHub Pages** (copie) : https://iissaka.github.io/8compress/ (sans en-têtes HTTP, CSP via `<meta>`).

## Sécurité

- Politique de sécurité du contenu stricte : scripts uniquement depuis le site, `connect-src 'none'`
  (la page ne peut rien envoyer sur le réseau).
- Dépendances locales dans [vendor/](vendor/), vérifiables avec leurs empreintes SHA-384 :

  ```sh
  tr -d '\r' < vendor/SHA384SUMS.txt | sha384sum -c -
  ```

  Versions : PDF.js 4.2.67, pdf-lib 1.17.1, pako 2.1.0, jsPDF 2.5.1 (fichiers identiques à npm).
- Détails : [SECURITY-REVIEW.md](SECURITY-REVIEW.md).

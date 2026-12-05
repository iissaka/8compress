# Compresseur PDF

Compressez vos PDF directement dans le navigateur, puis envoyez-les sur WhatsApp avec peu de mégas.
**Aucun fichier n'est envoyé sur un serveur** : tout se passe sur l'appareil de l'utilisateur.

## Ce que fait la page

- **Pages scannées** (texte sur fond clair) : séparation « MRC ». Le texte reste en pleine résolution
  en noir et blanc net (1 bit) ; le fond, les cases grisées et les tampons de couleur passent dans une
  petite image JPEG dessinée dessous. Le texte ne devient jamais flou.
- **Photos et illustrations** : réduction et recompression JPEG.
- **Texte et dessins vectoriels** : conservés tels quels (nets, sélectionnables) ; les flux non compressés
  sont compressés sans perte et les objets inutilisés sont retirés.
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

## Déploiement

Site statique, sans étape de build : le contenu du dépôt est publié tel quel.

- **GitHub Pages** : branche `main`, dossier racine.
- **Cloudflare Pages** (recommandé pour les en-têtes HTTP de sécurité du fichier [_headers](_headers)) :
  connecter le dépôt, commande de build vide, dossier de sortie `/`.

## Sécurité

- Politique de sécurité du contenu stricte : scripts uniquement depuis le site, `connect-src 'none'`
  (la page ne peut rien envoyer sur le réseau).
- Dépendances locales dans [vendor/](vendor/), vérifiables avec leurs empreintes SHA-384 :

  ```sh
  tr -d '\r' < vendor/SHA384SUMS.txt | sha384sum -c -
  ```

  Versions : PDF.js 4.2.67, pdf-lib 1.17.1, pako 2.1.0, jsPDF 2.5.1 (fichiers identiques à npm).
- Détails : [SECURITY-REVIEW.md](SECURITY-REVIEW.md).

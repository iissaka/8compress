# DESIGN.md — Compresseur PDF

Direction : **les couleurs de la maquette fournie (fond pêche-rose, corail, framboise, doré)**, avec une grille fine
façon circuit imprimé et de petites **LED électroniques** qui s'allument et clignotent sur ses croisements.
Grande carte blanche centrée aux coins très arrondis, titre framboise, bouton-pilule corail animé.
Pas de vert dans le décor (refusé par le client) — seule exception : le bouton « Envoyer sur WhatsApp », au vert WhatsApp `#2fd46f` → `#1faa54`. **Pas de mode sombre** : la page garde toujours les couleurs de la maquette, même si le téléphone est en mode sombre (`data-theme="light"` sur `<html>`).

## Couleurs (mesurées dans la maquette, fond blanc)

| Jeton | Clair | Rôle |
|---|---|---|
| `--fond-a` → `--fond-bas` | `#f6ede6` → `#faf5ee` | fond de page (dégradé de la maquette, vérifié pixel par pixel) |
| `--fond-c` | `#f2cdbf` | halo pêche en haut à gauche |
| `--fond-b` | `#f2cdcd` | halo rose à droite |
| `--grille` | framboise 5 % | grille de 126 px façon circuit |
| `--carte` | `#fbfcfb` (pastilles `#ffffff`) | carte centrale, sans bordure |
| `--titre` | `#a9254e` | titre |
| `--accent-titre` | `#e0475a` | « beaucoup de mégas. » (serif italique) |
| `--vin` | `#860022` | texte des pastilles du haut |
| `--sous-titre` / `--rose-texte` / `--discret` | `#b04a68` / `#ae5166` / `#ac5967` | textes secondaires |
| `--corail-a` → `--corail-b` | `#f87579` → `#f25d5b` | boutons principaux (texte blanc) |
| `--or-a` → `--or-b` | `#f4c66f` → `#f0d9bc` | ligne dorée, badge « conseillé » |
| `--check` / `--or` | `#af6f1a` / `#c6911b` | coche et éclair des pastilles |
| LED | `#f25d5b`, `#f87579`, `#f4c66f`, `#c0396a` | 18 petites LED (5 px) sur les croisements de la grille, lueur 3–5 s ou double flash |

## Animations

- LED : lueur douce (`lueur`) ou double flash de voyant (`bip`), délais décalés.
- Bouton principal : halo qui pulse (2,2 s), légère respiration, reflet lumineux (3 s), flèche qui avance ; se soulève au survol, s'enfonce au clic.
- Boutons d'action : apparition décalée, reflet sur WhatsApp, icônes animées au survol.
- Tout est coupé si l'appareil demande moins d'animations.

## Textes (version française de la maquette)

« Jusqu'à 80 % plus léger » · « Téléchargement instantané » · « Envoyez vos documents sur WhatsApp avec peu de mégas, quelle que soit leur taille. » · « Vos documents restent sur votre appareil, aucun risque. » (sous-titre) ·
« Glissez-déposez vos fichiers — jusqu'à 80 % plus légers, téléchargement instantané » ·
« Commencer la compression » · « Déposez vos fichiers ici ».

## Typographie

**Poppins** (Google Fonts), 400 / 500 / 600 / 700.
Titre : `clamp(1.75rem, 7.2vw, 2.375rem)`, 700, interligne 1.08, espacement −0.02em.
Accroche : 1–1.125rem, 600, framboise. Corps : 0.9375–1rem. Ligne du bas : 0.875rem, espacement +0.22em.

Accent du titre : les mots clés du titre (`<em>`) en **Instrument Serif italique**, 1.2em, couleur `--accent-titre` `#e0475a`.

## Vocabulaire (mots simples, connus de tous)

- Tailles en **« Méga » / « Mégas »** (jamais « Mo », « Ko », « octets ») : `1,0 Méga`, `3,3 Mégas`.
- On parle de **« forfait internet »**, pas de « données mobiles ».
- Qualités : **Haute qualité · Standard · Économie max**.
- Verbes concrets : « On allège votre document… », « Vous économisez 2,3 Mégas ».

## Espacement et forme

Échelle de 4 px. Carte : 540 px max, rayon 32 px (26 px sur téléphone), marges internes 44 px / 18 px.
Boutons et pastilles : rayon 999 px. Options et blocs internes : 18–20 px.
Ombres : carte `0 30px 80px -30px` framboise 28 % ; bouton corail `0 10px 24px -8px` corail 55 %.

## Composants

- **Pastilles du haut** : blanches, texte framboise 600, icône dorée ; libellés courts sous 480 px.
- **Bouton principal** : pilule corail dégradée, 54 px de haut, texte blanc 600, ombre corail.
- **Bouton secondaire** : pilule blanche, bordure `--ligne-forte`, texte framboise.
- **Options de qualité** : 3 cartes arrondies ; sélection = bordure corail + fond `--corail-doux` ; badge doré centré en haut.
- **Illustration** : trois couches isométriques (blanc, pêche, rose) entourées d'une flèche dorée, SVG intégré.

## À éviter

Emoji, plus de deux pastilles en haut.

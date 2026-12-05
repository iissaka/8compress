// Worker : décode une image du PDF et prépare ses versions allégées pour chaque qualité demandée.
// Plusieurs workers tournent en parallèle ; la page reste fluide.
//
// Deux méthodes :
//  - Page scannée (texte sur fond clair) : séparation « MRC ». Le texte reste en pleine résolution,
//    en noir et blanc net (1 bit, très léger) ; le fond et les couleurs (tampons, logos) passent
//    dans une petite image JPEG dessinée dessous. Le texte ne devient jamais flou.
//  - Photo ou illustration : réduction + JPEG classique.
//
//   message reçu : { id, jpeg?: ArrayBuffer, pixels?: ArrayBuffer, largeur, hauteur, comps,
//                    cibles: [{ l, h, q, fond, qFond }] }
//   réponse      : { id, sorties: [{ jpeg } | { masque, mw, mh, fond, fw, fh }] } ou { id, erreur }

function versImageData(pixels, largeur, hauteur, comps) {
  const img = new ImageData(largeur, hauteur);
  const d = new Uint32Array(img.data.buffer); // une écriture par pixel (ABGR, petit-boutiste)
  if (comps === 3) {
    for (let i = 0, j = 0; i < d.length; i++, j += 3) d[i] = 0xff000000 | (pixels[j + 2] << 16) | (pixels[j + 1] << 8) | pixels[j];
  } else {
    for (let i = 0; i < d.length; i++) { const v = pixels[i]; d[i] = 0xff000000 | (v << 16) | (v << 8) | v; }
  }
  return img;
}

async function imageDataComplete(source) {
  if (source instanceof ImageData) return source;
  const bm = await createImageBitmap(source);
  const c = new OffscreenCanvas(bm.width, bm.height);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bm, 0, 0);
  bm.close();
  const img = g.getImageData(0, 0, c.width, c.height);
  c.width = c.height = 0; // libère tout de suite la mémoire du canvas
  return img;
}

// Page de document ? Surtout du papier clair et de l'encre foncée, peu de demi-teintes ni de couleurs vives.
function estDocument(img) {
  const d = img.data;
  let total = 0, clair = 0, demi = 0, vif = 0;
  for (let i = 0; i < d.length; i += 4 * 13) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const luma = (r * 77 + g * 150 + b * 29) >> 8;
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    total++;
    if (luma > 200) clair++;
    else if (luma > 100) demi++;
    if (sat > 70) vif++;
  }
  return clair / total > 0.6 && demi / total < 0.2 && vif / total < 0.15;
}

const SEUIL_ENCRE = 115; // en dessous (et sans couleur marquée) : le pixel est de l'encre (les cases grisées restent du fond)

// Sépare l'encre (masque 1 bit, pleine résolution) du fond (l'encre y est effacée en blanc).
function separer(img, seuil = SEUIL_ENCRE) {
  const W = img.width, H = img.height, d = img.data;
  const parLigne = (W + 7) >> 3;
  const masque = new Uint8Array(parLigne * H).fill(0xff); // 1 = fond, 0 = encre (peinte)
  for (let y = 0; y < H; y++) {
    let i = y * W * 4;
    const ligne = y * parLigne;
    for (let x = 0; x < W; x++, i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      if (((r * 77 + g * 150 + b * 29) >> 8) < seuil && Math.max(r, g, b) - Math.min(r, g, b) < 60) {
        masque[ligne + (x >> 3)] &= ~(0x80 >> (x & 7));
        d[i] = d[i + 1] = d[i + 2] = 255;
      }
    }
  }
  return masque;
}

// Réduit une page avant séparation (masque de texte un peu moins défini, fichier plus léger).
async function reduireImageData(img, l, h) {
  const bm = await createImageBitmap(img, { resizeWidth: l, resizeHeight: h, resizeQuality: 'high' });
  const c = new OffscreenCanvas(l, h);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bm, 0, 0);
  bm.close();
  const r = g.getImageData(0, 0, l, h);
  c.width = c.height = 0;
  return r;
}

async function deflate(octets) {
  const flux = new Blob([octets]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Response(flux).arrayBuffer();
}

// Décodage JPEG directement à taille réduite (WebCodecs) : ~40 % plus rapide qu'un décodage complet.
async function bitmapReduit(jpeg, l, h) {
  if (typeof ImageDecoder !== 'function') return null;
  let d = null, image = null;
  try {
    d = new ImageDecoder({ data: jpeg, type: 'image/jpeg', desiredWidth: l, desiredHeight: h });
    image = (await d.decode()).image;
    return await createImageBitmap(image, { resizeWidth: l, resizeHeight: h, resizeQuality: 'high' });
  } catch (e) {
    return null;
  } finally {
    if (image) image.close();
    if (d) d.close();
  }
}

async function encoder(source, l, h, q, jpeg) {
  const c = new OffscreenCanvas(l, h);
  // Chemin rapide : réduction pendant le décodage, puis encodage direct (sans dessin 2D).
  let bm = jpeg ? await bitmapReduit(jpeg, l, h) : null;
  if (!bm) {
    try {
      bm = await createImageBitmap(source, { resizeWidth: l, resizeHeight: h, resizeQuality: 'high' });
    } catch (e) { bm = null; }
  }
  if (bm && bm.width === l && bm.height === h) {
    c.getContext('bitmaprenderer').transferFromImageBitmap(bm);
  } else {
    // Navigateur qui ignore la réduction : dessin classique.
    if (bm) bm.close();
    const img = await createImageBitmap(source);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, l, h);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, l, h);
    img.close();
  }
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: q });
  return blob.arrayBuffer();
}

self.onmessage = async e => {
  const { id, jpeg, pixels, largeur, hauteur, comps, cibles } = e.data; // mrc : séparation autorisée (pas de transparence)
  try {
    const source = jpeg
      ? new Blob([jpeg], { type: 'image/jpeg' })
      : versImageData(new Uint8Array(pixels), largeur, hauteur, comps);
    const sorties = [], transfert = [];

    // Page scannée : séparation texte / fond.
    const img = e.data.mrc && typeof CompressionStream === 'function' && largeur * hauteur >= 600000
      ? await imageDataComplete(source) : null;
    if (img && estDocument(img)) {
      // Un masque de texte par définition demandée (texte = 1 : pleine résolution).
      // Les réductions passent d'abord : la séparation pleine résolution modifie l'image.
      const echelles = [...new Set(cibles.map(c => c.texte || 1))].sort((a, b) => a - b);
      const parEchelle = new Map();
      for (const t of echelles) {
        const im = t >= 1 ? img : await reduireImageData(img, Math.max(1, Math.round(largeur * t)), Math.max(1, Math.round(hauteur * t)));
        // Une page réduite a des traits plus clairs : seuil un peu plus haut pour ne pas les perdre.
        const m = await deflate(separer(im, t >= 1 ? SEUIL_ENCRE : Math.round(SEUIL_ENCRE + (1 - t) * 100)));
        parEchelle.set(t, { im, masque: m });
        transfert.push(m);
      }
      for (const { fond, qFond, texte } of cibles) {
        const { im, masque } = parEchelle.get(texte || 1);
        const fw = Math.max(1, Math.round(largeur * fond)), fh = Math.max(1, Math.round(hauteur * fond));
        const bm = await createImageBitmap(im, { resizeWidth: fw, resizeHeight: fh, resizeQuality: 'high' });
        const c = new OffscreenCanvas(fw, fh);
        c.getContext('bitmaprenderer').transferFromImageBitmap(bm);
        const fondJpeg = await (await c.convertToBlob({ type: 'image/jpeg', quality: qFond })).arrayBuffer();
        sorties.push({ masque, mw: im.width, mh: im.height, fond: fondJpeg, fw, fh });
        transfert.push(fondJpeg);
      }
      self.postMessage({ id, sorties }, transfert);
      return;
    }

    for (const { l, h, q } of cibles) {
      const j = await encoder(source, l, h, q, jpeg);
      sorties.push({ jpeg: j });
      transfert.push(j);
    }
    self.postMessage({ id, sorties }, transfert);
  } catch (err) {
    self.postMessage({ id, erreur: String(err && err.message || err) });
  }
};

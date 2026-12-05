let pdfjsLib = window.pdfjsLib || null;


  // Méthode principale : le texte et les dessins vectoriels du PDF sont conservés tels quels
  // (toujours nets, sélectionnables) ; seules les images à l'intérieur sont réduites.
  //   maxPx   : plus grand côté autorisé pour une image (une page A4 scannée de 1600 px ≈ 140 ppp)
  //   qualite : qualité JPEG des images recompressées
  // Méthode de secours (PDF illisible par pdf-lib) : chaque page devient une image, à l'échelle "echelle".
  const MODES = {
    // Réglés sur un vrai document scanné de 486 pages (441 Mégas) : ≈ 201 / 120 / 66 Mégas en ~25 s,
    // les tableaux restent lisibles même en « Économie max ».
    //   fond / qFond : pages scannées, taille et qualité de l'image de fond (le texte, lui,
    //                  reste toujours en pleine résolution, net)
    //   texte        : pages scannées, définition du texte (1 = celle du scan ; 0,8 ≈ 160 ppp pour un
    //                  scan à 200 ppp, toujours net, et sous la limite de partage WhatsApp de 50 Mégas)
    nette:     { maxPx: 1900, qualite: 0.6,  fond: 0.5, qFond: 0.6,  texte: 1,   echelle: 2.5 },
    equilibre: { maxPx: 1500, qualite: 0.45, fond: 0.4, qFond: 0.5,  texte: 1,   echelle: 2.2 },
    maximale:  { maxPx: 1150, qualite: 0.42, fond: 0.3, qFond: 0.45, texte: 0.8, echelle: 2.0 },
  };

  // ---------- Méthode principale : une seule lecture du PDF pour les 3 qualités ----------
  // Le PDF est lu une fois, chaque image est décodée une fois puis réencodée pour les 3 qualités,
  // plusieurs images à la fois. Le texte, les polices et les dessins restent intacts (nets, sélectionnables).

  const N = n => PDFLib.PDFName.of(n);
  const TELEPHONE = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  // Images traitées en même temps (limité sur téléphone pour la mémoire).
  const CONCURRENCE = TELEPHONE ? 2 : Math.max(2, Math.min(6, navigator.hardwareConcurrency || 4));

  async function enParallele(elements, n, fn) {
    let i = 0;
    const ouvrier = async () => { while (i < elements.length) { const k = i++; await fn(elements[k], k); } };
    await Promise.all(Array.from({ length: Math.min(n, elements.length) }, ouvrier));
  }

  // Groupe de workers (compresseur-worker.js) : le décodage et l'encodage JPEG tournent en parallèle,
  // hors de la page. Sans workers (page ouverte en file://), on encode sur la page.
  // Chaque worker occupe ~50 Mégas de mémoire sur une page scannée : on en lance au plus 4
  // (2 sur téléphone ou appareil à 4 Go ou moins), sinon un ordinateur chargé se met à ramer.
  const MEMOIRE_GO = navigator.deviceMemory || 8;
  const NB_WORKERS = TELEPHONE || MEMOIRE_GO <= 4 ? 2 : Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
  let groupe = null;
  function creerGroupe() {
    if (groupe !== null) return groupe;
    groupe = false;
    try {
      if (typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function' || location.protocol === 'file:') return groupe;
      const libres = [], attente = [], rappels = new Map();
      let suivant = 0;
      const lancer = w => {
        const t = attente.shift();
        if (!t) { libres.push(w); return; }
        rappels.set(t.message.id, { ...t, w });
        w.postMessage(t.message, t.transfert);
      };
      for (let i = 0; i < NB_WORKERS; i++) {
        const w = new Worker('./compresseur-worker.js');
        w.onmessage = e => {
          const t = rappels.get(e.data.id);
          rappels.delete(e.data.id);
          if (e.data.erreur) t.non(new Error(e.data.erreur)); else t.oui(e.data.sorties);
          lancer(w);
        };
        w.onerror = ev => {
          ev.preventDefault();
          for (const [id, t] of rappels) if (t.w === w) { rappels.delete(id); t.non(new Error('worker')); }
          lancer(w);
        };
        libres.push(w);
      }
      groupe = {
        executer(message, transfert) {
          return new Promise((oui, non) => {
            attente.push({ message: { ...message, id: ++suivant }, transfert, oui, non });
            if (libres.length) lancer(libres.pop());
          });
        }
      };
    } catch (e) { groupe = false; }
    return groupe;
  }

  // Décompression / compression zlib natives du navigateur (bien plus rapides que pako) ;
  // pako reste en secours pour les flux imparfaits.
  async function inflerZlib(octets) {
    if (typeof DecompressionStream === 'function') {
      try {
        const flux = new Blob([octets]).stream().pipeThrough(new DecompressionStream('deflate'));
        return new Uint8Array(await new Response(flux).arrayBuffer());
      } catch (e) { /* flux tronqué ou suivi de données : pako est plus tolérant */ }
    }
    return pako.inflate(octets);
  }
  async function deflerZlib(octets) {
    if (typeof CompressionStream === 'function') {
      const flux = new Blob([octets]).stream().pipeThrough(new CompressionStream('deflate'));
      return new Uint8Array(await new Response(flux).arrayBuffer());
    }
    return pako.deflate(octets);
  }

  function nomFiltre(dict, ctx) {
    let f = ctx.lookup(dict.get(N('Filter')));
    if (!f) return null;
    if (f instanceof PDFLib.PDFArray) {
      if (f.size() !== 1) return 'multiple';
      f = ctx.lookup(f.get(0));
    }
    return f instanceof PDFLib.PDFName ? f.asString().replace('/', '') : null;
  }

  // Nombre de composantes de couleur, ou 0 si l'espace colorimétrique n'est pas pris en charge.
  function composantes(dict, ctx) {
    const cs = ctx.lookup(dict.get(N('ColorSpace')));
    if (cs instanceof PDFLib.PDFName) {
      const nom = cs.asString();
      return nom === '/DeviceRGB' ? 3 : nom === '/DeviceGray' ? 1 : 0;
    }
    if (cs instanceof PDFLib.PDFArray && cs.size() === 2 && ctx.lookup(cs.get(0)) === N('ICCBased')) {
      const icc = ctx.lookup(cs.get(1));
      const n = icc && icc.dict ? ctx.lookup(icc.dict.get(N('N'))) : null;
      const v = n ? n.asNumber() : 0;
      return v === 3 || v === 1 ? v : 0;
    }
    return 0;
  }

  // Annule le prédicteur PNG (Predictor >= 10) d'une image FlateDecode.
  function sansPredicteur(data, largeur, hauteur, bpp, parms, ctx) {
    const p = parms ? ctx.lookup(parms.get(N('Predictor'))) : null;
    const pred = p ? p.asNumber() : 1;
    if (pred === 1) return data;
    if (pred < 10) throw new Error('prédicteur TIFF non pris en charge');
    const ligne = largeur * bpp;
    const sortie = new Uint8Array(ligne * hauteur);
    let prec = new Uint8Array(ligne);
    for (let y = 0; y < hauteur; y++) {
      const t = data[y * (ligne + 1)];
      const src = data.subarray(y * (ligne + 1) + 1, (y + 1) * (ligne + 1));
      const cur = sortie.subarray(y * ligne, (y + 1) * ligne);
      for (let i = 0; i < ligne; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0, b = prec[i], c = i >= bpp ? prec[i - bpp] : 0;
        let v = src[i];
        if (t === 1) v += a;
        else if (t === 2) v += b;
        else if (t === 3) v += (a + b) >> 1;
        else if (t === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        cur[i] = v & 255;
      }
      prec = cur;
    }
    return sortie;
  }

  function bitmapDepuisPixels(pixels, largeur, hauteur, comps) {
    const img = new ImageData(largeur, hauteur);
    const d = new Uint32Array(img.data.buffer); // une écriture par pixel (ABGR, petit-boutiste)
    if (comps === 3) {
      for (let i = 0, j = 0; i < d.length; i++, j += 3) d[i] = 0xff000000 | (pixels[j + 2] << 16) | (pixels[j + 1] << 8) | pixels[j];
    } else {
      for (let i = 0; i < d.length; i++) { const v = pixels[i]; d[i] = 0xff000000 | (v << 16) | (v << 8) | v; }
    }
    return createImageBitmap(img);
  }

  // Redimensionne et encode en JPEG, hors du fil principal quand le navigateur le permet.
  async function encoderJpeg(source, l, h, qualite) {
    let blob;
    if (typeof OffscreenCanvas === 'function') {
      const c = new OffscreenCanvas(l, h);
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.fillStyle = '#fff';
      g.fillRect(0, 0, l, h);
      g.drawImage(source, 0, 0, l, h);
      blob = await c.convertToBlob({ type: 'image/jpeg', quality: qualite });
      c.width = c.height = 0;
    } else {
      const c = document.createElement('canvas');
      c.width = l; c.height = h;
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.fillStyle = '#fff';
      g.fillRect(0, 0, l, h);
      g.drawImage(source, 0, 0, l, h);
      blob = await new Promise(r => c.toBlob(r, 'image/jpeg', qualite));
      c.width = c.height = 0;
    }
    return new Uint8Array(await blob.arrayBuffer());
  }

  // Supprime les objets que plus rien ne référence (anciennes versions, pièces jointes orphelines…).
  function retirerObjetsInutiles(ctx) {
    const { PDFRef, PDFDict, PDFArray } = PDFLib;
    const t = ctx.trailerInfo;
    if (!t || !(t.Root instanceof PDFRef)) return;
    const vus = new Set();
    const pile = [t.Root, t.Info, t.Encrypt].filter(Boolean);
    while (pile.length) {
      let o = pile.pop();
      if (o instanceof PDFRef) {
        const k = o.toString();
        if (vus.has(k)) continue;
        vus.add(k);
        o = ctx.lookup(o);
      }
      if (o instanceof PDFDict) { for (const [, v] of o.entries()) pile.push(v); }
      else if (o instanceof PDFArray) { for (let i = 0; i < o.size(); i++) pile.push(o.get(i)); }
      else if (o && o.dict instanceof PDFDict) pile.push(o.dict);
    }
    for (const [ref] of ctx.enumerateIndirectObjects()) if (!vus.has(ref.toString())) ctx.delete(ref);
  }

  // Compresse sans perte les flux laissés non compressés (texte, dessins, polices).
  async function compresserFluxBruts(ctx) {
    const { PDFRawStream, PDFNumber } = PDFLib;
    const aFaire = ctx.enumerateIndirectObjects().filter(([, obj]) =>
      obj instanceof PDFRawStream && obj.contents.length > 512 &&
      !obj.dict.get(N('Filter')) && !obj.dict.get(N('DecodeParms')) &&
      ctx.lookup(obj.dict.get(N('Type'))) !== N('Metadata'));
    await enParallele(aFaire, CONCURRENCE, async ([ref, obj]) => {
      const z = await deflerZlib(obj.contents);
      if (z.length >= obj.contents.length) return;
      const d = obj.dict.clone(ctx);
      d.set(N('Filter'), N('FlateDecode'));
      d.set(N('Length'), PDFNumber.of(z.length));
      ctx.assign(ref, PDFRawStream.of(d, z));
    });
  }

  // Décode une image une fois et produit ses versions JPEG pour chaque qualité.
  async function versionsImage(obj, ctx, cles) {
    const dict = obj.dict;
    if (dict.get(N('ImageMask')) || dict.get(N('Decode'))) return null;
    const largeur = ctx.lookup(dict.get(N('Width'))).asNumber();
    const hauteur = ctx.lookup(dict.get(N('Height'))).asNumber();
    const comps = composantes(dict, ctx);
    const filtre = nomFiltre(dict, ctx);
    const bpc = ctx.lookup(dict.get(N('BitsPerComponent')));
    if (!comps || (bpc && bpc.asNumber() !== 8)) return null;
    if (obj.contents.length < 20000) return null; // petites images (logos…) : rien à gagner

    let pixels = null;
    if (filtre === 'FlateDecode' || filtre === null) {
      pixels = filtre === null ? obj.contents : await inflerZlib(obj.contents);
      if (filtre !== null) pixels = sansPredicteur(pixels, largeur, hauteur, comps, ctx.lookup(dict.get(N('DecodeParms'))), ctx);
      if (pixels.length < largeur * hauteur * comps) return null;
    } else if (filtre !== 'DCTDecode') {
      return null; // JBIG2, CCITT, JPX… déjà très compacts ou non décodables ici
    }

    const cibles = cles.map(cle => {
      const mode = MODES[cle];
      const ratio = Math.min(1, mode.maxPx / Math.max(largeur, hauteur));
      return { l: Math.max(1, Math.round(largeur * ratio)), h: Math.max(1, Math.round(hauteur * ratio)), q: mode.qualite, fond: mode.fond, qFond: mode.qFond, texte: mode.texte };
    });
    const versions = {};
    const g = creerGroupe();
    if (g) {
      const donnees = pixels ? pixels.slice() : obj.contents.slice(); // copie transférée au worker
      const sorties = await g.executer(
        { mrc: !dict.get(N('SMask')) && !dict.get(N('Mask')), jpeg: pixels ? null : donnees.buffer, pixels: pixels ? donnees.buffer : null, largeur, hauteur, comps, cibles },
        [donnees.buffer]);
      cles.forEach((cle, k) => {
        const s = sorties[k];
        if (s.masque) {
          const v = { masque: new Uint8Array(s.masque), mw: s.mw, mh: s.mh, fond: new Uint8Array(s.fond), fw: s.fw, fh: s.fh };
          v.taille = v.masque.length + v.fond.length;
          if (v.taille < obj.contents.length * 0.9) versions[cle] = v;
        } else {
          const jpeg = new Uint8Array(s.jpeg);
          if (jpeg.length < obj.contents.length * 0.9) versions[cle] = { jpeg, l: cibles[k].l, h: cibles[k].h, taille: jpeg.length };
        }
      });
      return versions;
    }

    const bitmap = pixels
      ? await bitmapDepuisPixels(pixels, largeur, hauteur, comps)
      : await createImageBitmap(new Blob([obj.contents], { type: 'image/jpeg' }));
    const deja = new Map(); // même taille + même qualité : un seul encodage
    try {
      for (let k = 0; k < cles.length; k++) {
        const cle = cles[k], { l, h, q } = cibles[k];
        const id = l + 'x' + h + '@' + q;
        if (!deja.has(id)) deja.set(id, await encoderJpeg(bitmap, l, h, q));
        const jpeg = deja.get(id);
        if (jpeg.length < obj.contents.length * 0.9) versions[cle] = { jpeg, l, h, taille: jpeg.length }; // sinon : gain trop faible
      }
    } finally {
      bitmap.close && bitmap.close();
    }
    return versions;
  }

  // Nouveau flux qui remplace l'image d'origine dans le PDF.
  // Page scannée : un petit dessin (Form XObject) qui pose le fond, puis le texte net par-dessus.
  // Il occupe exactement la même place que l'image remplacée : les pages ne changent pas.
  function fluxJpeg(obj, v, ctx, ajouts) {
    const { PDFRawStream, PDFNumber } = PDFLib;
    if (v.masque) {
      const fond = ctx.register(PDFRawStream.of(ctx.obj({
        Type: 'XObject', Subtype: 'Image', Width: v.fw, Height: v.fh, ColorSpace: 'DeviceRGB',
        BitsPerComponent: 8, Filter: 'DCTDecode', Length: v.fond.length }), v.fond));
      const masque = ctx.register(PDFRawStream.of(ctx.obj({
        Type: 'XObject', Subtype: 'Image', Width: v.mw, Height: v.mh, ImageMask: true,
        BitsPerComponent: 1, Filter: 'FlateDecode', Length: v.masque.length }), v.masque));
      ajouts.push(fond, masque);
      const dessin = new TextEncoder().encode('q /Fd Do Q 0 g /Tx Do');
      return PDFRawStream.of(ctx.obj({
        Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1],
        Resources: { XObject: { Fd: fond, Tx: masque } }, Length: dessin.length }), dessin);
    }
    const { jpeg, l, h } = v;
    const d = obj.dict.clone(ctx);
    d.set(N('Filter'), N('DCTDecode'));
    d.delete(N('DecodeParms'));
    d.set(N('Width'), PDFNumber.of(l));
    d.set(N('Height'), PDFNumber.of(h));
    d.set(N('ColorSpace'), N('DeviceRGB'));
    d.set(N('BitsPerComponent'), PDFNumber.of(8));
    d.set(N('Length'), PDFNumber.of(jpeg.length));
    return PDFRawStream.of(d, jpeg);
  }

  // Images en cours à la fois : un peu plus que de workers pour qu'aucun n'attende,
  // sans trop charger la mémoire (une page scannée décompressée pèse ~15–30 Mégas).
  function parallele() { return creerGroupe() ? NB_WORKERS + 1 : CONCURRENCE; }

  // Lit le PDF une seule fois. Le document reste en mémoire : une autre qualité se calcule
  // ensuite sans relire le fichier.
  async function preparer(octets, fichier) {
    const { PDFDocument, PDFRawStream, ParseSpeeds } = PDFLib;
    const doc = await PDFDocument.load(octets, { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest });
    const ctx = doc.context;
    retirerObjetsInutiles(ctx);
    await compresserFluxBruts(ctx);

    // Les masques (transparence) doivent rester intacts.
    const objets = ctx.enumerateIndirectObjects();
    const masques = new Set();
    for (const [, obj] of objets) {
      if (!(obj instanceof PDFRawStream)) continue;
      for (const cle of ['SMask', 'Mask']) {
        const m = obj.dict.get(N(cle));
        if (m instanceof PDFLib.PDFRef) masques.add(m.toString());
      }
    }
    const images = objets.filter(([ref, obj]) =>
      obj instanceof PDFRawStream &&
      ctx.lookup(obj.dict.get(N('Subtype'))) === N('Image') &&
      !masques.has(ref.toString()));
    return { doc, ctx, images, fichier, cache: {}, estimations: {} };
  }

  // Estime en ~1 s la taille des 3 qualités à partir de 8 images réparties dans le document.
  async function estimer(session) {
    const { images, ctx, fichier } = session;
    const cles = Object.keys(MODES);
    const totalImages = images.reduce((t, [, o]) => t + o.contents.length, 0);
    if (!totalImages) { for (const cle of cles) session.estimations[cle] = fichier.size; return; }
    const nb = Math.min(images.length, 8);
    const echantillon = Array.from({ length: nb }, (_, i) => images[Math.floor((i + 0.5) * images.length / nb)]);
    let avant = 0;
    const apres = Object.fromEntries(cles.map(c => [c, 0]));
    await enParallele(echantillon, parallele(), async ([, obj]) => {
      let v = null;
      try { v = await versionsImage(obj, ctx, cles); } catch (e) { v = null; }
      avant += obj.contents.length;
      for (const cle of cles) apres[cle] += v && v[cle] ? v[cle].taille : obj.contents.length;
    });
    for (const cle of cles) {
      const est = fichier.size - totalImages + totalImages * apres[cle] / Math.max(1, avant);
      session.estimations[cle] = Math.min(fichier.size, Math.max(1024, est));
    }
  }

  // Calcule une qualité pour tout le document (une seule passe sur les images, en parallèle).
  async function produire(session, cle) {
    if (session.cache[cle]) return session.cache[cle];
    const { doc, ctx, images, fichier } = session;
    const nouveaux = [];
    // Objets ajoutés pour une qualité calculée avant : retirés, sinon ils s'ajouteraient au fichier.
    for (const ref of session.ajouts || []) ctx.delete(ref);
    session.ajouts = [];
    let faites = 0;
    await enParallele(images, parallele(), async ([ref, obj]) => {
      // Un échec passager (mémoire saturée…) est retenté une fois ; sinon l'image reste telle quelle.
      for (let essai = 0; essai < 2; essai++) {
        try {
          const v = await versionsImage(obj, ctx, [cle]);
          if (v && v[cle]) nouveaux.push([ref, fluxJpeg(obj, v[cle], ctx, session.ajouts)]);
          break;
        } catch (e) { /* nouvel essai */ }
      }
      progres(0.92 * (++faites / images.length));
    });
    for (const [ref, obj] of images) ctx.assign(ref, obj); // repart des images d'origine
    for (const [ref, flux] of nouveaux) ctx.assign(ref, flux);
    const sortie = await doc.save({ useObjectStreams: true, addXRefStream: true, objectsPerTick: 5000 });
    progres(1);
    // Si la version compressée est plus lourde, on garde l'original.
    const resultat = sortie.length < fichier.size ? new Blob([sortie], { type: 'application/pdf' }) : fichier;
    // Sans image, les 3 qualités donnent exactement le même fichier.
    for (const c of images.length ? [cle] : Object.keys(MODES)) session.cache[c] = resultat;
    return resultat;
  }



  // Tailles affichées en « Mégas » (le mot utilisé pour les forfaits internet).
  // Avertissement pour les très gros fichiers : tout se fait dans le navigateur, la mémoire est limitée.
  const LOURD_TELEPHONE = 150 * 1024 * 1024;
  const LOURD_ORDINATEUR = 400 * 1024 * 1024;
  function avertirSiLourd(taille) {
    const zone = document.getElementById('lourd');
    const telephone = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    let texte = '';
    if (telephone && taille > LOURD_TELEPHONE) {
      texte = 'Fichier très lourd (' + mo(taille) + ') : la compression peut être lente ou échouer sur téléphone. Si c\'est le cas, essayez sur un ordinateur.';
    } else if (taille > LOURD_ORDINATEUR) {
      texte = 'Fichier très lourd (' + mo(taille) + ') : la compression peut prendre plusieurs minutes. Gardez cette page ouverte.';
    }
    zone.textContent = texte;
    zone.classList.toggle('hidden', !texte);
  }

  function megas(octets) {
    const v = Math.max(0.1, octets / 1048576);
    const n = v < 10 ? v.toFixed(1).replace('.', ',') : String(Math.round(v));
    return { n, unite: v >= 2 ? 'Mégas' : 'Méga' };
  }
  function mo(octets) {
    const m = megas(octets);
    return m.n + '\u00a0' + m.unite;
  }

  // ---------- Méthode de secours (PDF protégé ou illisible par pdf-lib) ----------
  // Chaque page est dessinée une seule fois à la plus haute échelle, puis réduite pour chaque qualité.
  async function rendreTout(pdf) {
    const { jsPDF } = window.jspdf;
    const cles = Object.keys(MODES);
    const echelleMax = Math.max(...cles.map(c => MODES[c].echelle));
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const docs = {};

    for (let i = 1; i <= pdf.numPages; i++) {
      progres((i - 1) / pdf.numPages);
      const page = await pdf.getPage(i);
      const taille = page.getViewport({ scale: 1 });
      const rendu = page.getViewport({ scale: echelleMax });
      if (Math.round(rendu.width) * Math.round(rendu.height) > PIXELS_MAX_PAGE) {
        throw new Error('Page trop grande');
      }
      canvas.width = Math.round(rendu.width);
      canvas.height = Math.round(rendu.height);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: rendu }).promise;
      page.cleanup();
      const orientation = taille.width > taille.height ? 'l' : 'p';

      const jpegs = await Promise.all(cles.map(cle => {
        const s = MODES[cle].echelle / echelleMax;
        return encoderJpeg(canvas, Math.max(1, Math.round(canvas.width * s)), Math.max(1, Math.round(canvas.height * s)), MODES[cle].qualite);
      }));
      cles.forEach((cle, k) => {
        if (!docs[cle]) {
          docs[cle] = new jsPDF({ unit: 'pt', format: [taille.width, taille.height], orientation, compress: true });
        } else {
          docs[cle].addPage([taille.width, taille.height], orientation);
        }
        docs[cle].addImage(jpegs[k], 'JPEG', 0, 0, taille.width, taille.height, undefined, 'FAST');
      });
    }
    const res = {};
    for (const cle of cles) res[cle] = docs[cle].output('blob');
    return res;
  }

  async function chargerPdfSecurise(donnees) {
    pdfjsLib = window.pdfjsLib || pdfjsLib;
    if (!pdfjsLib) return null;
    return await pdfjsLib.getDocument({
      data: donnees.slice(0),
      isEvalSupported: false,
      stopAtErrors: true,
      disableAutoFetch: true,
      disableStream: true,
      disableRange: true
    }).promise;
  }


  const ajout = document.getElementById('ajout');
  const entree = document.getElementById('fichier');
  const telecharger = document.getElementById('telecharger');
  const boutonWhatsapp = document.getElementById('whatsapp');
  const etat = document.getElementById('etat');
  const barreWrap = document.getElementById('barreWrap');
  const barre = document.getElementById('barre');
  let dernierFichier = null;
  let nomSortie = 'document-compresse.pdf';

  const conso = document.getElementById('conso');
  let source = null;
  let enCours = false;
  let session = null; // document ouvert + qualités déjà calculées (cache) + estimations

  // La barre couvre les 3 qualités : chaque calcul en remplit un tiers.
  let progBase = 0, progPart = 1;
  function progres(frac) { barre.style.width = ((progBase + frac * progPart) * 100) + '%'; }

  // Débits d'envoi (montant) réalistes, en mégabits par seconde.
  const RESEAUX = [['3G', 1], ['4G', 8], ['Wi-Fi', 20]];
  // En dessous de ce poids, un envoi reste rapide et peu coûteux même en 3G.
  // (marge de 5 % pour qu'un fichier affiché « 1,0 Mo » soit bien conseillé)
  const SEUIL_CONSEIL = 1.05 * 1024 * 1024;
  const TAILLE_MAX_PDF = 1024 * 1024 * 1024;
  const PAGES_MAX_PDF = 500;
  const PIXELS_MAX_PAGE = 40_000_000;

  const actions = document.getElementById('actions');
  const modesBox = document.getElementById('modes');
  const fichierInfo = document.getElementById('fichierInfo');
  const fichierNom = document.getElementById('fichierNom');
  const fichierMeta = document.getElementById('fichierMeta');
  const confiance = document.getElementById('confiance');

  // ---------- Photos (JPG, PNG, WebP…) ----------
  // Réduites (plus grand côté) et réencodées en JPEG, pour les 3 qualités d'un coup (rapide).
  const MODES_PHOTO = {
    nette:     { maxPx: 2560, qualite: 0.82 },
    equilibre: { maxPx: 1920, qualite: 0.72 },
    maximale:  { maxPx: 1280, qualite: 0.62 },
  };
  function estImage(f) {
    return /^image\/(jpeg|png|webp|bmp|gif|avif)$/i.test(f.type) || /\.(jpe?g|png|webp|bmp|gif|avif)$/i.test(f.name);
  }
  async function compresserPhoto(fichier) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(fichier, { imageOrientation: 'from-image' });
    } catch (e) {
      throw new Error('Image illisible');
    }
    const cache = {};
    const cles = Object.keys(MODES_PHOTO);
    try {
      for (let n = 0; n < cles.length; n++) {
        const { maxPx, qualite } = MODES_PHOTO[cles[n]];
        const ratio = Math.min(1, maxPx / Math.max(bitmap.width, bitmap.height));
        const l = Math.max(1, Math.round(bitmap.width * ratio)), h = Math.max(1, Math.round(bitmap.height * ratio));
        const jpeg = await encoderJpeg(bitmap, l, h, qualite);
        // Plus lourd que l'original : on garde l'original.
        cache[cles[n]] = jpeg.length < fichier.size ? new Blob([jpeg], { type: 'image/jpeg' }) : fichier;
        progres((n + 1) / cles.length);
      }
    } finally {
      bitmap.close();
    }
    return { fichier, cache, estimations: {} };
  }

  function accepter(f) {
    if (!f || enCours) return;
    const image = estImage(f);
    if (!image && !/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') {
      etat.classList.add('alerte');
      etat.textContent = 'Choisissez un PDF ou une photo (JPG, PNG, WebP).';
      return;
    }
    if (f.size === 0 || f.size > TAILLE_MAX_PDF) {
      etat.classList.add('alerte');
      etat.textContent = 'Le fichier doit faire entre 1 octet et 1024 Mégas.';
      return;
    }
    source = f;
    if (image) { compresser(f); return; }
    f.slice(0, 5).arrayBuffer().then(debut => {
      const signature = new TextDecoder('ascii').decode(new Uint8Array(debut));
      if (signature !== '%PDF-') {
        etat.classList.add('alerte');
        etat.textContent = 'Ce fichier n\'est pas un PDF valide.';
        return;
      }
      compresser(f);
    }).catch(() => {
      etat.classList.add('alerte');
      etat.textContent = 'Impossible de lire ce fichier.';
    });
  }

  entree.addEventListener('change', e => {
    const f = e.target.files[0];
    entree.value = '';
    accepter(f);
  });

  document.getElementById('changer').addEventListener('click', () => { if (!enCours) entree.click(); });

  // Glisser-déposer : on accepte le fichier n'importe où sur la page.
  ['dragenter', 'dragover'].forEach(t => window.addEventListener(t, e => {
    e.preventDefault();
    ajout.classList.add('survol');
  }));
  ['dragleave', 'dragend'].forEach(t => window.addEventListener(t, e => {
    if (!e.relatedTarget) ajout.classList.remove('survol');
  }));
  window.addEventListener('drop', e => {
    e.preventDefault();
    ajout.classList.remove('survol');
    accepter(e.dataTransfer && e.dataTransfer.files[0]);
  });

  // Changer de qualité : instantané si elle est déjà calculée, sinon on la calcule maintenant.
  let cleAffichee = null;
  document.querySelectorAll('input[name=mode]').forEach(r =>
    r.addEventListener('change', async () => {
      if (!session || enCours) {
        if (cleAffichee) document.querySelector('.modes input[value=' + cleAffichee + ']').checked = true;
        return;
      }
      const cle = cleChoisie();
      if (session.cache[cle]) { afficher(); return; }
      enCours = true;
      actions.classList.add('hidden');
      conso.classList.add('hidden');
      etat.classList.remove('alerte');
      etat.textContent = 'On prépare cette qualité…';
      barreWrap.classList.remove('hidden');
      progBase = 0; progPart = 1; barre.style.width = '0%';
      try {
        await produire(session, cle);
        majTailles();
        afficher();
      } catch (e) {
        etat.classList.add('alerte');
        etat.textContent = 'Cette qualité n\'a pas pu être préparée. Choisissez-en une autre.';
      } finally {
        enCours = false;
        barreWrap.classList.add('hidden');
        if (dernierFichier) actions.classList.remove('hidden');
      }
    })
  );

  // Tailles sous chaque qualité : exactes si calculées, sinon estimées (« ≈ »).
  function majTailles() {
    for (const cle of Object.keys(MODES)) {
      const exacte = session.cache[cle] ? session.cache[cle].size : null;
      const taille = exacte !== null ? exacte : session.estimations[cle];
      const petit = document.querySelector('.modes input[value=' + cle + '] + span small');
      petit.replaceChildren(document.createTextNode((exacte !== null ? '' : '≈\u00a0') + mo(taille)));
      const red = Math.round((1 - taille / session.fichier.size) * 100);
      if (red > 0) {
        const redEl = document.createElement('i');
        redEl.className = 'red';
        redEl.textContent = '−' + red + '\u00a0%';
        petit.appendChild(redEl);
      }
    }
  }

  function cleChoisie() {
    const r = document.querySelector('input[name=mode]:checked');
    return r ? r.value : 'nette';
  }

  function duree(octets, mbps) {
    const s = octets * 8 / (mbps * 1e6) + 1; // +1 s : établissement de la connexion
    return s < 60 ? '≈ ' + Math.round(s) + ' s' : '≈ ' + Math.round(s / 60) + ' min';
  }

  function afficher() {
    const cle = cleChoisie();
    const tailleOrigine = source.size;
    dernierFichier = session.cache[cle];
    cleAffichee = cle;
    const taille = dernierFichier.size;
    const economie = tailleOrigine - taille;

    const lignes = [];
    const m = megas(taille);
    const pct = Math.max(3, Math.round(taille / tailleOrigine * 100));
    const reduction = Math.round(economie / tailleOrigine * 100);
    conso.replaceChildren();
    const titre = document.createElement('div');
    titre.className = 'conso-titre';
    titre.textContent = economie > 0 ? 'Taille de votre document réduite' : 'Taille de votre document';
    conso.appendChild(titre);

    const chiffre = document.createElement('div');
    chiffre.className = 'conso-chiffre';
    if (economie > 0) {
      const ancien = document.createElement('s');
      ancien.className = 'ancien';
      ancien.textContent = mo(tailleOrigine);
      const vers = document.createElement('span');
      vers.className = 'vers';
      vers.setAttribute('aria-hidden', 'true');
      vers.textContent = '→';
      chiffre.append(ancien, vers);
    }
    chiffre.append(document.createTextNode(m.n + ' '));
    const unite = document.createElement('span');
    unite.className = 'unite';
    unite.textContent = m.unite;
    chiffre.appendChild(unite);
    conso.appendChild(chiffre);
    if (economie > 0) {
        const eco = document.createElement('div');
        eco.className = 'conso-eco';
        const ecoStrong = document.createElement('strong');
        ecoStrong.textContent = '✓ −' + reduction + '\u00a0% · ' + mo(economie) + ' en moins sur votre forfait';
        eco.appendChild(ecoStrong);
        conso.appendChild(eco);

        const compare = document.createElement('div');
        compare.className = 'compare';
        for (const [libelle, largeur, classe, valeur] of [
          ['Avant', '100%', 'avant', mo(tailleOrigine)],
          ['Après', pct + '%', 'apres', mo(taille)]
        ]) {
          const ligne = document.createElement('div');
          ligne.className = 'compare-ligne';
          const label = document.createElement('span');
          label.textContent = libelle;
          const jauge = document.createElement('div');
          jauge.className = 'jauge';
          const mesure = document.createElement('i');
          mesure.className = classe;
          mesure.style.width = largeur;
          jauge.appendChild(mesure);
          const valeurEl = document.createElement('b');
          valeurEl.textContent = valeur;
          ligne.append(label, jauge, valeurEl);
          compare.appendChild(ligne);
        }
        conso.appendChild(compare);
    } else {
      const eco = document.createElement('div');
      eco.className = 'conso-eco neutre';
      eco.textContent = 'Votre document est déjà très léger : il part tel quel.';
      conso.appendChild(eco);
    }
    const temps = document.createElement('div');
    temps.className = 'conso-temps';
    const lbl = document.createElement('span');
    lbl.className = 'lbl';
    lbl.textContent = 'Temps d\'envoi';
    temps.appendChild(lbl);
    for (const [nom, mbps] of RESEAUX) {
      const item = document.createElement('span');
      const nomEl = document.createElement('b');
      nomEl.textContent = nom;
      item.append(nomEl, document.createTextNode(duree(taille, mbps)));
      temps.appendChild(item);
    }
    conso.appendChild(temps);
    const note = document.createElement('div');
    note.className = 'conso-note';
    note.textContent = 'L\'envoi prend seulement ' + mo(taille) + ' sur votre forfait internet. Votre contact utilisera aussi ' + mo(taille) + ' pour l\'ouvrir.';
    conso.appendChild(note);
    conso.classList.remove('hidden');
    etat.textContent = '';
  }

  // Choisit la qualité la plus nette qui reste sous 1 Mo ; sinon la plus légère.
  function recommander() {
    for (const cle of ['nette', 'equilibre', 'maximale']) {
      const t = session.cache[cle] ? session.cache[cle].size : session.estimations[cle];
      if (t <= SEUIL_CONSEIL) return cle;
    }
    return 'maximale';
  }

  // Ouvre le PDF et estime les 3 qualités. PDF protégé ou mal formé : chaque page devient
  // une image (les 3 qualités sont alors calculées d'un coup).
  async function ouvrir(donnees, fichier) {
    try {
      const s = await preparer(new Uint8Array(donnees), fichier);
      await estimer(s);
      return s;
    } catch (e) {
      const pdf = await chargerPdfSecurise(donnees);
      if (!pdf) throw new Error('Lecteur PDF indisponible');
      if (pdf.numPages > PAGES_MAX_PDF) throw new Error('Nombre de pages trop élevé');
      const tous = await rendreTout(pdf);
      const cache = {};
      for (const cle in tous) cache[cle] = tous[cle].size < fichier.size ? tous[cle] : fichier;
      return { fichier, cache, estimations: {} };
    }
  }

  async function compresser(fichier) {
    actions.classList.add('hidden');
    modesBox.classList.add('hidden');
    conso.classList.add('hidden');
    ajout.classList.add('hidden');
    confiance.classList.remove('hidden');
    fichierInfo.classList.remove('hidden');
    document.body.classList.add('actif');
    document.body.classList.remove('fini');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    fichierNom.textContent = fichier.name;
    fichierMeta.textContent = mo(fichier.size) + ' · allègement en cours…';
    dernierFichier = null;
    session = null;
    cleAffichee = null;
    document.querySelectorAll('.modes small').forEach(s => s.textContent = '');
    document.querySelectorAll('.modes .badge').forEach(b => b.remove());
    etat.classList.remove('alerte');
    etat.textContent = 'On allège votre document…';
    avertirSiLourd(fichier.size);
    barreWrap.classList.remove('hidden');
    barre.style.width = '0%';
    enCours = true;
    const photo = estImage(fichier);
    document.querySelector('.fichier .doc').textContent = photo ? 'IMG' : 'PDF';
    nomSortie = fichier.name
      .replace(/\.[a-z0-9]{2,5}$/i, '')
      .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
      .slice(0, 180)
      .trim() + '-compresse' + (photo ? '.jpg' : '.pdf');

    try {
      let conseil;
      if (photo) {
        progBase = 0; progPart = 1;
        session = await compresserPhoto(fichier);
        conseil = recommander();
      } else {
        const donnees = await fichier.arrayBuffer();
        progBase = 0; progPart = 0.05;
        progres(0.5);
        const s = await ouvrir(donnees, fichier);
        progBase = 0.05; progPart = 0.95;
        session = s;
        conseil = recommander();
        await produire(session, conseil);
      }
      barre.style.width = '100%';
      majTailles();

      document.querySelector('.modes input[value=' + conseil + ']').checked = true;
      const badge = document.createElement('em');
      badge.className = 'badge';
      badge.textContent = 'conseillé';
      document.querySelector('.modes input[value=' + conseil + '] + span').appendChild(badge);

      fichierMeta.textContent = mo(fichier.size) + ' au départ';
      modesBox.classList.remove('hidden');
      afficher();
      actions.classList.remove('hidden');
      confiance.classList.add('hidden');
      document.body.classList.add('fini');
      document.getElementById('lourd').classList.add('hidden');
    } catch (err) {
      fichierInfo.classList.add('hidden');
      document.body.classList.remove('actif');
      ajout.classList.remove('hidden');
      etat.classList.add('alerte');
      etat.textContent = 'Ce document n\'a pas pu être allégé. Essayez avec un autre fichier.';
    } finally {
      enCours = false;
      barreWrap.classList.add('hidden');
    }
  }

  // Téléchargement : utilise l'API "downloads" quand la page est hébergée sur claude.ai.
  // En dehors de cet hébergement, on passe par un lien classique.
  let downloadsCap = null;
  telecharger.addEventListener('click', () => {
    sauvegarder();
  });

  // Envoi WhatsApp : le but est d'ouvrir WhatsApp avec le PDF prêt à envoyer à un contact.
  //  1. Partage du système (téléphone, et ordinateur où l'application WhatsApp est installée) :
  //     on choisit WhatsApp, puis le contact ; le PDF est déjà joint. C'est le seul moyen pour
  //     un site de remettre un fichier à WhatsApp.
  //     Chrome sur ordinateur refuse ce partage au-delà de 50 Mégas : on ne le tente pas.
  //  2. Sinon : l'application WhatsApp s'ouvre directement (encore dans le clic) et le PDF est
  //     enregistré au même moment, pour le glisser dans la discussion.
  const MOBILE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1); // iPad récent
  const PARTAGE_MAX_ORDINATEUR = 50 * 1024 * 1024;
  const LIEN_APP = MOBILE ? 'https://wa.me/' : 'whatsapp://send';
  const LIEN_WEB = 'https://web.whatsapp.com/';

  boutonWhatsapp.addEventListener('click', e => {
    e.preventDefault();
    if (!dernierFichier || enCours) return;
    etat.classList.remove('alerte');
    const fichierPdf = new File([dernierFichier], nomSortie, { type: dernierFichier.type || 'application/pdf' });

    let partage = false;
    try {
      partage = typeof navigator.share === 'function' && typeof navigator.canShare === 'function'
        && (MOBILE || fichierPdf.size <= PARTAGE_MAX_ORDINATEUR)
        && navigator.canShare({ files: [fichierPdf] });
    } catch (err) { partage = false; }

    if (partage) {
      etat.textContent = 'Choisissez WhatsApp, puis le contact : le document est déjà joint.';
      navigator.share({ files: [fichierPdf] }).then(() => {
        etat.textContent = '';
      }).catch(err => {
        if (err && err.name === 'AbortError') { etat.textContent = ''; return; } // fenêtre fermée
        sauvegarder();
        aideWhatsapp(true);
      });
      return;
    }

    // Le PDF est enregistré, et WhatsApp s'ouvre dans le même clic.
    sauvegarder();
    ouvrirWhatsapp();
    aideWhatsapp(false);
  });

  function ouvrirWhatsapp() {
    if (MOBILE) { window.open(LIEN_APP, '_blank', 'noopener,noreferrer'); return; } // la page reste ouverte
    // Application WhatsApp de l'ordinateur. Si elle ne prend pas la main (pas installée),
    // on propose WhatsApp Web avec un lien.
    let quitte = false;
    const surBlur = () => { quitte = true; };
    window.addEventListener('blur', surBlur, { once: true });
    location.href = LIEN_APP;
    setTimeout(() => {
      window.removeEventListener('blur', surBlur);
      if (!quitte && !document.hidden) aideWhatsapp(true, true);
    }, 2500);
  }

  // Message d'aide + liens cliquables vers WhatsApp (toujours acceptés par le navigateur).
  function aideWhatsapp(avecLien, pasDApp) {
    etat.classList.remove('alerte');
    const lien = (href, texte) => {
      const a = document.createElement('a');
      a.href = href;
      if (href.startsWith('https:')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      a.textContent = texte;
      return a;
    };
    const morceaux = [document.createTextNode(
      (pasDApp ? "L'application WhatsApp ne s'est pas ouverte. " : "WhatsApp s'ouvre. ")
      + 'Le document « ' + nomSortie + ' » est dans vos téléchargements : dans la discussion, '
      + 'glissez-le ou cliquez sur le trombone, puis « Document ». ')];
    if (avecLien) {
      if (!pasDApp) morceaux.push(lien(LIEN_APP, 'Ouvrir WhatsApp'));
      if (!MOBILE) morceaux.push(document.createTextNode(pasDApp ? '' : ' · '), lien(LIEN_WEB, 'WhatsApp Web'));
    }
    etat.replaceChildren(...morceaux);
  }

  async function sauvegarder() {
    if (!dernierFichier) return;
    try {
      if (!downloadsCap && window.claude && window.claude.use) {
        downloadsCap = await window.claude.use('downloads');
      }
    } catch (e) { downloadsCap = null; }

    if (downloadsCap) {
      try {
        const octets = new Uint8Array(await dernierFichier.arrayBuffer());
        await downloadsCap.save({ filename: nomSortie, data: octets });
        etat.classList.remove('alerte');
      } catch (e) {
        etat.classList.add('alerte');
        etat.textContent = 'Téléchargement annulé.';
      }
      return;
    }

    const lien = document.createElement('a');
    const url = URL.createObjectURL(dernierFichier);
    lien.href = url;
    lien.rel = 'noopener';
    lien.download = nomSortie;
    document.body.appendChild(lien);
    lien.click();
    lien.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

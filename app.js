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

  // ---------- Décodeur d'images universel ----------
  // Lit les pixels des images d'un PDF quel que soit le logiciel qui l'a produit :
  //   filtres     : FlateDecode, LZWDecode, RunLengthDecode (+ prédicteurs PNG et TIFF), DCTDecode (JPEG),
  //                 éventuellement enchaînés ([/FlateDecode /DCTDecode]…)
  //   couleurs    : DeviceGray/RGB/CMYK, ICCBased, CalGray, CalRGB, Indexed (palette)
  //   profondeurs : 1, 2, 4, 8 et 16 bits par composante
  // Formats non lisibles par le navigateur (JPEG 2000, JBIG2, CCITT : ces deux derniers sont du noir et
  // blanc déjà très compact) : l'image est gardée telle quelle.
  const num = (v, defaut) => (v && typeof v.asNumber === 'function' ? v.asNumber() : defaut);

  function listeFiltres(dict, ctx) {
    const f = ctx.lookup(dict.get(N('Filter')));
    const p = ctx.lookup(dict.get(N('DecodeParms')));
    const noms = f instanceof PDFLib.PDFName ? [f] : f instanceof PDFLib.PDFArray ? f.asArray().map(x => ctx.lookup(x)) : [];
    const parms = p instanceof PDFLib.PDFArray ? p.asArray().map(x => ctx.lookup(x)) : [p];
    const ABREGES = { Fl: 'FlateDecode', LZW: 'LZWDecode', RL: 'RunLengthDecode', DCT: 'DCTDecode' };
    return noms.map((n, i) => {
      const nom = n instanceof PDFLib.PDFName ? n.asString().slice(1) : '?';
      const pa = parms[i];
      return { nom: ABREGES[nom] || nom, parms: pa instanceof PDFLib.PDFDict ? pa : null };
    });
  }

  // LZW (vieux PDF) : dictionnaire en tableaux (préfixe + dernier octet), sortie dans un tampon qui grandit.
  function decoderLzw(data, changementTot) {
    const prefixe = new Int32Array(4096), octet = new Uint8Array(4096), long = new Uint16Array(4096);
    for (let i = 0; i < 256; i++) { prefixe[i] = -1; octet[i] = i; long[i] = 1; }
    let sortie = new Uint8Array(Math.max(1024, data.length * 3)), n = 0;
    let suivant = 258, taille = 9, tampon = 0, bits = 0, prec = -1;
    const ecrire = code => {
      const l = long[code];
      if (n + l > sortie.length) { const plus = new Uint8Array(Math.max(sortie.length * 2, n + l)); plus.set(sortie.subarray(0, n)); sortie = plus; }
      for (let k = l - 1, c = code; k >= 0; k--, c = prefixe[c]) sortie[n + k] = octet[c];
      n += l;
    };
    const premier = code => { while (prefixe[code] >= 0) code = prefixe[code]; return octet[code]; };
    for (let i = 0; i < data.length; i++) {
      tampon = ((tampon << 8) | data[i]) & 0xffffff; bits += 8;
      while (bits >= taille) {
        const code = (tampon >>> (bits - taille)) & ((1 << taille) - 1);
        bits -= taille;
        if (code === 256) { suivant = 258; taille = 9; prec = -1; continue; }
        if (code === 257) return sortie.subarray(0, n);
        if (prec < 0) { if (code > 255) throw new Error('LZW'); ecrire(code); prec = code; continue; }
        if (code < suivant) {
          ecrire(code);
          if (suivant < 4096) { prefixe[suivant] = prec; octet[suivant] = premier(code); long[suivant] = long[prec] + 1; suivant++; }
        } else if (code === suivant && suivant < 4096) {
          // Code pas encore connu (cas « KwKwK ») : c'est le précédent suivi de son premier octet.
          prefixe[suivant] = prec; octet[suivant] = premier(prec); long[suivant] = long[prec] + 1; suivant++;
          ecrire(code);
        } else throw new Error('LZW');
        prec = code;
        const lim = suivant + changementTot;
        taille = lim >= 2048 ? 12 : lim >= 1024 ? 11 : lim >= 512 ? 10 : 9;
      }
    }
    return sortie.subarray(0, n);
  }

  function decoderRunLength(data) {
    const sortie = [];
    for (let i = 0; i < data.length;) {
      const n = data[i++];
      if (n === 128) break;
      if (n < 128) { for (let k = 0; k <= n && i < data.length; k++) sortie.push(data[i++]); }
      else { const v = data[i++]; for (let k = 0; k < 257 - n; k++) sortie.push(v); }
    }
    return Uint8Array.from(sortie);
  }

  // Annule le prédicteur (PNG : Predictor >= 10 ; TIFF : Predictor 2, 8 bits).
  function sansPredicteur(data, parms) {
    const pred = num(parms && parms.get(N('Predictor')), 1);
    if (pred === 1) return data;
    const couleurs = num(parms.get(N('Colors')), 1), bpcP = num(parms.get(N('BitsPerComponent')), 8);
    const colonnes = num(parms.get(N('Columns')), 1);
    const ligne = Math.ceil(colonnes * couleurs * bpcP / 8), bpp = Math.max(1, Math.ceil(couleurs * bpcP / 8));
    if (pred === 2) {
      if (bpcP !== 8) throw new Error('prédicteur TIFF');
      const sortie = data.slice();
      for (let o = 0; o + ligne <= sortie.length; o += ligne) for (let i = bpp; i < ligne; i++) sortie[o + i] = (sortie[o + i] + sortie[o + i - bpp]) & 255;
      return sortie;
    }
    if (pred < 10) throw new Error('prédicteur');
    const lignes = Math.floor(data.length / (ligne + 1));
    const sortie = new Uint8Array(ligne * lignes);
    let prec = new Uint8Array(ligne);
    for (let y = 0; y < lignes; y++) {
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

  async function appliquerFiltre(data, f) {
    if (f.nom === 'FlateDecode') return sansPredicteur(await inflerZlib(data), f.parms);
    if (f.nom === 'LZWDecode') return sansPredicteur(decoderLzw(data, num(f.parms && f.parms.get(N('EarlyChange')), 1)), f.parms);
    if (f.nom === 'RunLengthDecode') return decoderRunLength(data);
    if (f.nom === 'ASCII85Decode' || f.nom === 'A85') return decoderAscii85(data);
    if (f.nom === 'ASCIIHexDecode' || f.nom === 'AHx') return decoderAsciiHex(data);
    throw new Error('filtre ' + f.nom);
  }

  // Espace de couleur : { n: 1 | 3 | 4 } ou { indexe: true, base, hival, table }, ou null si non pris en charge.
  async function espaceCouleur(cs, ctx) {
    cs = ctx.lookup(cs);
    if (cs instanceof PDFLib.PDFName) {
      const nom = cs.asString();
      return nom === '/DeviceGray' || nom === '/G' ? { n: 1 } : nom === '/DeviceRGB' || nom === '/RGB' ? { n: 3 }
        : nom === '/DeviceCMYK' || nom === '/CMYK' ? { n: 4 } : null;
    }
    if (!(cs instanceof PDFLib.PDFArray) || cs.size() < 1) return null;
    const type = ctx.lookup(cs.get(0));
    const t = type instanceof PDFLib.PDFName ? type.asString() : '';
    if (t === '/ICCBased') {
      const icc = ctx.lookup(cs.get(1));
      const n = icc && icc.dict ? num(ctx.lookup(icc.dict.get(N('N'))), 0) : 0;
      return n === 1 || n === 3 || n === 4 ? { n } : null;
    }
    if (t === '/CalGray') return { n: 1 };
    if (t === '/CalRGB') return { n: 3 };
    if ((t === '/Indexed' || t === '/I') && cs.size() === 4) {
      const base = await espaceCouleur(cs.get(1), ctx);
      if (!base || base.indexe) return null;
      const hival = num(ctx.lookup(cs.get(2)), -1);
      const l = ctx.lookup(cs.get(3));
      let table = null;
      if (l instanceof PDFLib.PDFHexString || l instanceof PDFLib.PDFString) table = l.asBytes();
      else if (l && l.contents) {
        table = l.contents;
        for (const f of listeFiltres(l.dict, ctx)) table = await appliquerFiltre(table, f);
      }
      if (!table || hival < 0 || table.length < (hival + 1) * base.n) return null;
      return { indexe: true, base, hival, table };
    }
    return null;
  }

  // CMJN → RVB : même approximation que PDF.js (encre d'imprimerie standard), valeurs de 0 à 255.
  function cmjnVersRvb(c8, m8, j8, k8) {
    const c = c8 / 255, m = m8 / 255, y = j8 / 255, k = k8 / 255;
    return [
      255 + c * (-4.387332384609988 * c + 54.48615194189176 * m + 18.82290502165302 * y + 212.25662451639585 * k - 285.2331026137004)
          + m * (1.7149763477362134 * m - 5.6096736904047315 * y - 17.873870861415444 * k - 5.497006427196366)
          + y * (-2.5217340131683033 * y - 21.248923337353073 * k + 17.5119270841813) + k * (-21.86122147463605 * k - 189.48180835922747),
      255 + c * (8.841041422036149 * c + 60.118027045597366 * m + 6.871425592049007 * y + 31.159100130055922 * k - 79.2970844816548)
          + m * (-15.310361306967817 * m + 17.575251261109482 * y + 131.35250912493976 * k - 190.9453302588951)
          + y * (4.444339102852739 * y + 9.8632861493405 * k - 24.86741582555878) + k * (-20.737325471181034 * k - 187.80453709719578),
      255 + c * (0.8842522430003296 * c + 8.078677503112928 * m + 30.89978309703729 * y - 0.23883238689178934 * k - 14.183576799673286)
          + m * (10.49593273432072 * m + 63.02378494754052 * y + 50.606957656360734 * k - 112.23884253719248)
          + y * (0.03296041114873217 * y + 115.60384449646641 * k - 193.58209356861505) + k * (-22.33816807309886 * k - 180.12613974708367),
    ];
  }

  // Renvoie { jpeg } (JPEG que le navigateur sait lire), { pixels, comps: 1 | 3 } (8 bits), ou null.
  async function decoderImage(obj, ctx) {
    const dict = obj.dict;
    if (dict.get(N('ImageMask'))) return null;                         // masque 1 bit : déjà minimal
    if (ctx.lookup(dict.get(N('Mask'))) instanceof PDFLib.PDFArray) return null; // transparence par couleur : gardée
    if (dict.get(N('Decode'))) return null;                            // couleurs inversées : rare, gardée
    const W = num(ctx.lookup(dict.get(N('Width'))), 0), H = num(ctx.lookup(dict.get(N('Height'))), 0);
    if (W < 1 || H < 1) return null;
    const bpc = num(ctx.lookup(dict.get(N('BitsPerComponent'))), 8);
    const cs = await espaceCouleur(dict.get(N('ColorSpace')), ctx);
    if (!cs) return null;
    const filtres = listeFiltres(dict, ctx);
    let data = obj.contents;
    const dernier = filtres.length ? filtres[filtres.length - 1].nom : null;
    for (const f of dernier === 'DCTDecode' ? filtres.slice(0, -1) : filtres) data = await appliquerFiltre(data, f);

    if (dernier === 'DCTDecode') {
      if (cs.indexe) return null;
      // JPEG CMJN : le navigateur et les lecteurs PDF n'interprètent pas ses couleurs de la même façon
      // (inversion « Adobe »). Gardé tel quel, pour ne jamais changer les couleurs.
      if (cs.n === 4) return null;
      return { jpeg: data };
    }

    const comps = cs.indexe ? 1 : cs.n;
    if (![1, 2, 4, 8, 16].includes(bpc)) return null;
    if (bpc === 1 && !cs.indexe && comps === 1) return null; // noir et blanc 1 bit : déjà net et compact
    const ligne = Math.ceil(W * comps * bpc / 8);
    if (data.length < ligne * H) return null;
    const max = (1 << Math.min(bpc, 8)) - 1;
    // Lecture d'un échantillon (composante) d'une ligne.
    const lire = bpc === 8 ? (o, i) => data[o + i]
      : bpc === 16 ? (o, i) => data[o + 2 * i]
      : (o, i) => { const bit = i * bpc; return (data[o + (bit >> 3)] >> (8 - bpc - (bit & 7))) & max; };
    const echelle = bpc < 8 && !cs.indexe ? 255 / max : 1;

    const sortieN = cs.indexe ? (cs.base.n === 1 ? 1 : 3) : (comps === 1 ? 1 : 3);
    const pixels = new Uint8ClampedArray(W * H * sortieN); // borné à 0–255 (conversions CMJN, échelles)
    let p = 0;
    for (let y = 0; y < H; y++) {
      const o = y * ligne;
      for (let x = 0; x < W; x++) {
        if (cs.indexe) {
          const idx = Math.min(cs.hival, lire(o, x)), b = cs.base.n, t = cs.table, k = idx * b;
          if (b === 1) pixels[p++] = t[k];
          else if (b === 3) { pixels[p++] = t[k]; pixels[p++] = t[k + 1]; pixels[p++] = t[k + 2]; }
          else { const v = cmjnVersRvb(t[k], t[k + 1], t[k + 2], t[k + 3]); pixels[p++] = v[0]; pixels[p++] = v[1]; pixels[p++] = v[2]; }
        } else if (comps === 1) pixels[p++] = lire(o, x) * echelle;
        else if (comps === 3) { const i = x * 3; pixels[p++] = lire(o, i) * echelle; pixels[p++] = lire(o, i + 1) * echelle; pixels[p++] = lire(o, i + 2) * echelle; }
        else {
          const i = x * 4;
          const v = cmjnVersRvb(lire(o, i) * echelle, lire(o, i + 1) * echelle, lire(o, i + 2) * echelle, lire(o, i + 3) * echelle);
          pixels[p++] = v[0]; pixels[p++] = v[1]; pixels[p++] = v[2];
        }
      }
    }
    return { pixels, comps: sortieN };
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

  // ---------- Encodages texte (ASCII85, ASCIIHex) ----------
  // Certains logiciels écrivent les flux binaires sous forme de texte (≈ +25 % de poids), souvent
  // devant un autre filtre : [/ASCII85Decode /FlateDecode]. On retire cette couche (sans perte) :
  // le flux redevient binaire, et ses images peuvent ensuite être compressées normalement.
  function decoderAscii85(s) {
    // « z » vaut 4 octets à lui seul : la taille finale n'est connue qu'à la fin, le tampon grandit si besoin.
    let out = new Uint8Array(Math.ceil(s.length * 4 / 5) + 8);
    let n = 0, tuple = 0, compte = 0, i = 0;
    const place = k => {
      if (n + k <= out.length) return;
      const plus = new Uint8Array(Math.max(out.length * 2, n + k));
      plus.set(out.subarray(0, n));
      out = plus;
    };
    if (s[0] === 0x3c && s[1] === 0x7e) i = 2; // « <~ » facultatif
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === 0x7e) break;          // « ~> » : fin
      if (c <= 0x20) continue;        // espaces et retours à la ligne
      if (c === 0x7a && compte === 0) { place(4); n += 4; continue; } // « z » : quatre zéros
      if (c < 0x21 || c > 0x75) throw new Error('ASCII85');
      tuple = tuple * 85 + (c - 33);
      if (++compte === 5) {
        place(4);
        out[n++] = tuple >>> 24 & 255; out[n++] = tuple >>> 16 & 255; out[n++] = tuple >>> 8 & 255; out[n++] = tuple & 255;
        tuple = 0; compte = 0;
      }
    }
    if (compte === 1) throw new Error('ASCII85');
    if (compte) {
      for (let k = compte; k < 5; k++) tuple = tuple * 85 + 84;
      place(4);
      for (let k = 0; k < compte - 1; k++) out[n++] = (tuple >>> (24 - 8 * k)) & 255;
    }
    return out.subarray(0, n);
  }
  function decoderAsciiHex(s) {
    const out = new Uint8Array(Math.ceil(s.length / 2) + 1);
    let n = 0, haut = -1;
    for (const c of s) {
      if (c === 0x3e) break; // « > » : fin
      const v = c >= 0x30 && c <= 0x39 ? c - 48 : c >= 0x41 && c <= 0x46 ? c - 55 : c >= 0x61 && c <= 0x66 ? c - 87 : -1;
      if (v < 0) { if (c <= 0x20) continue; throw new Error('ASCIIHex'); }
      if (haut < 0) haut = v; else { out[n++] = haut * 16 + v; haut = -1; }
    }
    if (haut >= 0) out[n++] = haut * 16;
    return out.subarray(0, n);
  }
  function retirerEncodagesTexte(ctx) {
    const { PDFRawStream, PDFArray, PDFName, PDFNumber } = PDFLib;
    const DECODEURS = { '/ASCII85Decode': decoderAscii85, '/A85': decoderAscii85, '/ASCIIHexDecode': decoderAsciiHex, '/AHx': decoderAsciiHex };
    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream)) continue;
      const f = ctx.lookup(obj.dict.get(N('Filter')));
      const filtres = f instanceof PDFName ? [f] : f instanceof PDFArray ? f.asArray().map(x => ctx.lookup(x)) : [];
      if (!filtres.length || !(filtres[0] instanceof PDFName) || !DECODEURS[filtres[0].asString()]) continue;
      const p = ctx.lookup(obj.dict.get(N('DecodeParms')));
      const parms = p instanceof PDFArray ? p.asArray() : null;
      let contenu = obj.contents, retires = 0;
      try {
        while (retires < filtres.length && filtres[retires] instanceof PDFName && DECODEURS[filtres[retires].asString()]) {
          contenu = DECODEURS[filtres[retires].asString()](contenu);
          retires++;
        }
      } catch (e) { continue; } // flux mal formé : laissé tel quel
      const d = obj.dict.clone(ctx);
      const restants = filtres.slice(retires);
      if (!restants.length) { d.delete(N('Filter')); d.delete(N('DecodeParms')); }
      else {
        d.set(N('Filter'), restants.length === 1 ? restants[0] : ctx.obj(restants));
        if (parms) {
          const reste = parms.slice(retires);
          const utile = reste.some(x => !(ctx.lookup(x) instanceof PDFLib.PDFNull) && ctx.lookup(x) !== undefined);
          if (!utile) d.delete(N('DecodeParms'));
          else d.set(N('DecodeParms'), reste.length === 1 ? reste[0] : ctx.obj(reste));
        }
      }
      d.set(N('Length'), PDFNumber.of(contenu.length));
      ctx.assign(ref, PDFRawStream.of(d, contenu));
    }
  }

  // Fusionne les flux identiques (même logo, même fond ou même police répétés sur chaque page) :
  // une seule copie est gardée, toutes les pages pointent vers elle. Sans perte.
  function fusionnerDoublons(ctx) {
    const { PDFRawStream, PDFRef, PDFDict, PDFArray } = PDFLib;
    const vus = new Map(), remplace = new Map();
    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream) || obj.contents.length < 256) continue;
      const c = obj.contents;
      let h = 2166136261; // empreinte FNV-1a
      for (let i = 0; i < c.length; i++) h = Math.imul(h ^ c[i], 16777619);
      const cle = c.length + ':' + (h >>> 0) + ':' + obj.dict.toString();
      const deja = vus.get(cle);
      if (!deja) { vus.set(cle, [ref, obj]); continue; }
      const d = deja[1].contents;
      let identique = true;
      for (let i = 0; i < c.length; i++) if (c[i] !== d[i]) { identique = false; break; }
      if (identique) remplace.set(ref.toString(), deja[0]);
    }
    if (!remplace.size) return;
    const corriger = o => {
      if (o instanceof PDFDict) {
        for (const [k, v] of o.entries()) {
          if (v instanceof PDFRef && remplace.has(v.toString())) o.set(k, remplace.get(v.toString()));
          else corriger(v);
        }
      } else if (o instanceof PDFArray) {
        for (let i = 0; i < o.size(); i++) {
          const v = o.get(i);
          if (v instanceof PDFRef && remplace.has(v.toString())) o.set(i, remplace.get(v.toString()));
          else corriger(v);
        }
      } else if (o && o.dict instanceof PDFDict) corriger(o.dict);
    };
    for (const [, obj] of ctx.enumerateIndirectObjects()) corriger(obj);
    corriger(ctx.trailerInfo.Root && ctx.lookup(ctx.trailerInfo.Root));
  }

  // Retire ce qui ne sert pas à afficher le document : métadonnées XMP, miniatures des pages,
  // données privées des logiciels d'édition. Le contenu des pages ne change pas.
  function retirerExtras(doc) {
    try {
      doc.catalog.delete(N('Metadata'));
      doc.catalog.delete(N('PieceInfo'));
      for (const p of doc.getPages()) {
        p.node.delete(N('Thumb'));
        p.node.delete(N('PieceInfo'));
        p.node.delete(N('Metadata'));
      }
    } catch (e) { /* arbre de pages inhabituel : on n'y touche pas */ }
  }

  // Recompresse sans perte, au niveau maximal, les flux déjà compressés (texte, dessins, polices).
  // Les images sont traitées à part. Un flux mal formé est laissé tel quel.
  async function recompresserFlate(ctx) {
    const { PDFRawStream, PDFNumber } = PDFLib;
    const aFaire = ctx.enumerateIndirectObjects().filter(([, obj]) =>
      obj instanceof PDFRawStream && obj.contents.length > 1024 && obj.contents.length < 4 * 1024 * 1024 &&
      nomFiltre(obj.dict, ctx) === 'FlateDecode' &&
      ctx.lookup(obj.dict.get(N('Subtype'))) !== N('Image'));
    await enParallele(aFaire, CONCURRENCE, async ([ref, obj]) => {
      let brut;
      try {
        if (typeof DecompressionStream === 'function') {
          const flux = new Blob([obj.contents]).stream().pipeThrough(new DecompressionStream('deflate'));
          brut = new Uint8Array(await new Response(flux).arrayBuffer());
        } else {
          brut = pako.inflate(obj.contents);
        }
      } catch (e) { return; }
      const z = pako.deflate(brut, { level: 9 });
      if (z.length >= obj.contents.length - 16) return;
      const d = obj.dict.clone(ctx);
      d.set(N('Length'), PDFNumber.of(z.length));
      ctx.assign(ref, PDFRawStream.of(d, z));
    });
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

  // Image gardée telle quelle (aucune version JPEG assez légère) : recompressée sans perte,
  // au niveau maximal, avec un prédicteur PNG quand il aide (choisi ligne par ligne).
  function predicteurPng(brut, ligne, bpp) {
    const h = brut.length / ligne, out = new Uint8Array((ligne + 1) * h);
    const essai = new Uint8Array(ligne);
    for (let y = 0; y < h; y++) {
      const cur = brut.subarray(y * ligne, (y + 1) * ligne), prec = y ? brut.subarray((y - 1) * ligne, y * ligne) : null;
      let meilleur = 0, score = Infinity, meilleurs = null;
      for (let t = 0; t <= 4; t++) {
        let somme = 0;
        for (let i = 0; i < ligne; i++) {
          const a = i >= bpp ? cur[i - bpp] : 0, b = prec ? prec[i] : 0, c = prec && i >= bpp ? prec[i - bpp] : 0;
          let pr = 0;
          if (t === 1) pr = a; else if (t === 2) pr = b; else if (t === 3) pr = (a + b) >> 1;
          else if (t === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
          const v = (cur[i] - pr) & 255;
          essai[i] = v; somme += v < 128 ? v : 256 - v;
        }
        if (somme < score) { score = somme; meilleur = t; meilleurs = essai.slice(); }
      }
      out[y * (ligne + 1)] = meilleur;
      out.set(meilleurs, y * (ligne + 1) + 1);
    }
    return out;
  }
  async function imageSansPerte(obj, ctx) {
    const { PDFRawStream, PDFNumber } = PDFLib;
    const dict = obj.dict;
    const filtres = listeFiltres(dict, ctx);
    if (filtres.length > 1 || (filtres.length === 1 && filtres[0].nom !== 'FlateDecode')) return null;
    if (obj.contents.length > 30 * 1024 * 1024) return null; // trop long à recompresser
    let brut;
    try { brut = filtres.length ? await inflerZlib(obj.contents) : obj.contents; } catch (e) { return null; }
    const parms = filtres.length ? filtres[0].parms : null;
    let meilleur = pako.deflate(brut, { level: 9 }), nouveauxParms = null;
    if (!parms || num(parms.get(N('Predictor')), 1) === 1) {
      const W = num(ctx.lookup(dict.get(N('Width'))), 0), H = num(ctx.lookup(dict.get(N('Height'))), 0);
      const bpc = num(ctx.lookup(dict.get(N('BitsPerComponent'))), 8);
      const cs = dict.get(N('ImageMask')) ? { n: 1 } : await espaceCouleur(dict.get(N('ColorSpace')), ctx);
      const comps = cs ? (cs.indexe ? 1 : cs.n) : 0;
      const ligne = Math.ceil(W * comps * bpc / 8);
      if (comps && bpc === 8 && ligne * H === brut.length && !cs.indexe) {
        const z = pako.deflate(predicteurPng(brut, ligne, comps), { level: 9 });
        if (z.length < meilleur.length) { meilleur = z; nouveauxParms = { Predictor: 15, Colors: comps, BitsPerComponent: 8, Columns: W }; }
      }
    }
    if (meilleur.length >= obj.contents.length - 16) return null;
    const d = dict.clone(ctx);
    d.set(N('Filter'), N('FlateDecode'));
    if (nouveauxParms) d.set(N('DecodeParms'), ctx.obj(nouveauxParms));
    d.set(N('Length'), PDFNumber.of(meilleur.length));
    return PDFRawStream.of(d, meilleur);
  }

  // Décode une image une fois et produit ses versions JPEG pour chaque qualité.
  async function versionsImage(obj, ctx, cles) {
    const dict = obj.dict;
    if (obj.contents.length < 10000) return null; // petites images (icônes…) : rien à gagner
    const dec = await decoderImage(obj, ctx);
    if (!dec) return null;
    const largeur = num(ctx.lookup(dict.get(N('Width'))), 0);
    const hauteur = num(ctx.lookup(dict.get(N('Height'))), 0);
    const pixels = dec.pixels || null, comps = dec.comps || 3;

    const cibles = cles.map(cle => {
      const mode = MODES[cle];
      const ratio = Math.min(1, mode.maxPx / Math.max(largeur, hauteur));
      return { l: Math.max(1, Math.round(largeur * ratio)), h: Math.max(1, Math.round(hauteur * ratio)), q: mode.qualite, fond: mode.fond, qFond: mode.qFond, texte: mode.texte };
    });
    const versions = {};
    const g = creerGroupe();
    if (g) {
      const donnees = pixels ? pixels.slice() : dec.jpeg.slice(); // copie transférée au worker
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
      : await createImageBitmap(new Blob([dec.jpeg], { type: 'image/jpeg' }));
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
    retirerEncodagesTexte(ctx);
    retirerExtras(doc);
    fusionnerDoublons(ctx);
    retirerObjetsInutiles(ctx);
    await recompresserFlate(ctx);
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
          else {
            // Gardée telle quelle : au moins recompressée sans perte (une seule fois pour les 3 qualités).
            session.sansPerte = session.sansPerte || new Map();
            const k = ref.toString();
            if (!session.sansPerte.has(k)) session.sansPerte.set(k, await imageSansPerte(obj, ctx));
            if (session.sansPerte.get(k)) nouveaux.push([ref, session.sansPerte.get(k)]);
          }
          break;
        } catch (e) { /* nouvel essai */ }
      }
      progres(0.92 * (++faites / images.length));
    });
    for (const [ref, obj] of images) ctx.assign(ref, obj); // repart des images d'origine
    for (const [ref, flux] of nouveaux) ctx.assign(ref, flux);
    const sortie = await doc.save({ useObjectStreams: true, addXRefStream: true, objectsPerTick: 5000 });
    progres(1);
    const resultat = sortie.length < fichier.size ? new Blob([sortie], { type: 'application/pdf' }) : null;
    if (resultat && sortie.length < fichier.size * GAIN_MIN_PDF) {
      // Sans image, les 3 qualités donnent exactement le même fichier.
      for (const c of images.length ? [cle] : Object.keys(MODES)) session.cache[c] = resultat;
      return resultat;
    }
    // Presque rien à gagner sans perte : le fichier doit quand même devenir vraiment plus léger.
    // Dernier recours : chaque page devient une image (le texte n'est plus sélectionnable).
    const memePourTous = !images.length; // sans image, les 3 qualités donnent le même fichier sans perte
    for (const c of memePourTous ? Object.keys(MODES) : [cle]) {
      if (!session.cache[c]) await secoursImages(session, c, resultat);
    }
    return session.cache[cle];
  }
  const GAIN_MIN_PDF = 0.97; // moins de 3 % gagnés : on tente aussi la méthode de secours

  // Choisit, pour une qualité, le plus léger entre la version sans perte (« sansPerte », peut être nulle)
  // et la version où chaque page devient une image. Les pages ne sont dessinées qu'une fois.
  async function secoursImages(session, cle, sansPerte) {
    const { fichier } = session;
    if (session.raster === undefined) {
      session.raster = null;
      try {
        const pdf = await chargerPdfSecurise(await fichier.arrayBuffer());
        if (pdf && pdf.numPages <= PAGES_MAX_PDF) { progBase = 0; progPart = 1; session.raster = await rendreTout(pdf); }
      } catch (e) { session.raster = null; }
    }
    const reference = sansPerte ? sansPerte.size : fichier.size;
    const image = session.raster && session.raster[cle];
    session.enImages = session.enImages || {};
    if (image && image.size < reference * GAIN_MIN_PDF) {
      session.cache[cle] = image;
      session.enImages[cle] = true;
    } else {
      session.cache[cle] = sansPerte || fichier; // impossible à réduire davantage : signalé à l'écran
    }
    return session.cache[cle];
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
    // Moins de 0,1 Méga : affiché en Ko, sinon un petit fichier réduit semblerait inchangé.
    if (octets < 0.1 * 1048576) return { n: String(Math.max(1, Math.round(octets / 1024))), unite: 'Ko' };
    const v = octets / 1048576;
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
  // Règle de l'app : le fichier rendu est TOUJOURS plus léger que celui reçu.
  // 3 choix pour une photo :
  //   nette     → « HD » : Full HD (1920 px sur le plus grand côté), netteté renforcée
  //               (plus nette qu'avant), qualité JPEG élevée. Jamais agrandie.
  //   equilibre → « Standard » : 1600 px, légère accentuation.
  //   maximale  → « Économie max » : 1280 px, le plus léger.
  //   part      : taille maximale par rapport à l'original (l'original sert toujours de plafond)
  //   etage     : taille maximale par rapport au choix au-dessus (chaque choix est plus léger que le précédent)
  //   q / qMin  : qualité JPEG visée, et la plus basse acceptée avant de réduire les dimensions
  //   force     : intensité de l'accentuation (multipliée par le réglage automatique)
  const MODES_PHOTO = {
    nette:     { maxPx: 1920, q: 0.86, qMin: 0.45, part: 0.92, etage: 1,    force: 1 },
    equilibre: { maxPx: 1600, q: 0.74, qMin: 0.5,  part: 0.6,  etage: 0.8,  force: 0.5 },
    maximale:  { maxPx: 1280, q: 0.62, qMin: 0.4,  part: 0.35, etage: 0.75, force: 0.35 },
  };
  const LIBELLES = {
    pdf:   { nette: 'Haute qualité', equilibre: 'Standard', maximale: 'Économie max' },
    photo: { nette: 'HD',            equilibre: 'Standard', maximale: 'Économie max' },
  };
  function libellesModes(photo) {
    const l = LIBELLES[photo ? 'photo' : 'pdf'];
    for (const cle in l) document.querySelector('.modes input[value=' + cle + '] + span .nom-mode').textContent = l[cle];
  }
  function estImage(f) {
    return /^image\/(jpeg|png|webp|bmp|gif|avif)$/i.test(f.type) || /\.(jpe?g|png|webp|bmp|gif|avif)$/i.test(f.name);
  }

  function toile(l, h) {
    if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(l, h);
    const c = document.createElement('canvas');
    c.width = l; c.height = h;
    return c;
  }
  function versJpeg(c, q) {
    return c.convertToBlob
      ? c.convertToBlob({ type: 'image/jpeg', quality: q })
      : new Promise(r => c.toBlob(r, 'image/jpeg', q));
  }

  // Accentuation « masque flou » sur la luminosité (pas de franges de couleur).
  // Réglage automatique : une photo floue est davantage accentuée qu'une photo déjà nette,
  // et les petites variations (grain, bruit) sont ignorées.
  // Renvoie le niveau de détail mesuré avant accentuation (0 = très flou).
  function accentuer(img, intensite) {
    const W = img.width, H = img.height, d = img.data, n = W * H;
    const L = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) L[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    // Flou gaussien 5×5 séparable (1 4 6 4 1) / 16.
    const T = new Float32Array(n), B = new Float32Array(n);
    for (let y = 0; y < H; y++) {
      const o = y * W;
      for (let x = 0; x < W; x++) {
        const a = L[o + Math.max(0, x - 2)], b = L[o + Math.max(0, x - 1)], c = L[o + x],
              e = L[o + Math.min(W - 1, x + 1)], f = L[o + Math.min(W - 1, x + 2)];
        T[o + x] = (a + 4 * b + 6 * c + 4 * e + f) / 16;
      }
    }
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - 2) * W, y1 = Math.max(0, y - 1) * W, y2 = y * W,
            y3 = Math.min(H - 1, y + 1) * W, y4 = Math.min(H - 1, y + 2) * W;
      for (let x = 0; x < W; x++) B[y2 + x] = (T[y0 + x] + 4 * T[y1 + x] + 6 * T[y2 + x] + 4 * T[y3 + x] + T[y4 + x]) / 16;
    }
    // Niveau de détail, mesuré seulement là où l'image n'est pas unie (un ciel uni n'est pas « flou »).
    let somme = 0, nb = 0;
    for (let i = 0; i < n; i += 5) { const v = Math.abs(L[i] - B[i]); if (v > 0.5) { somme += v; nb++; } }
    const energie = nb ? somme / nb : 10;
    // energie faible : photo floue, accentuée davantage ; élevée : déjà nette, accentuée doucement.
    const force = intensite * Math.min(1, Math.max(0.4, 1.25 - energie * 0.09));
    // Grain de la photo : valeur médiane des petites variations (la plupart des pixels d'une photo
    // ne sont pas des contours). Seuls les contours nettement au-dessus du grain sont accentués :
    // une photo granuleuse (faible lumière) n'a pas son grain renforcé.
    const histo = new Uint32Array(257);
    let total = 0;
    for (let i = 0; i < n; i += 3) { histo[Math.min(256, Math.round(Math.abs(L[i] - B[i]) * 4))]++; total++; }
    let cumul = 0, mediane = 0;
    for (let v = 0; v <= 256; v++) { cumul += histo[v]; if (cumul >= total / 2) { mediane = v / 4; break; } }
    const SEUIL = Math.max(1.5, 3 * mediane);
    // Anti-halo : le résultat reste dans les valeurs des pixels voisins (± une petite marge),
    // donc pas de liseré clair ou sombre le long des contours.
    const MARGE = 6;
    for (let y = 0; y < H; y++) {
      const haut = Math.max(0, y - 1) * W, mil = y * W, bas = Math.min(H - 1, y + 1) * W;
      for (let x = 0; x < W; x++) {
        const i = mil + x;
        const diff = L[i] - B[i];
        if (diff < SEUIL && diff > -SEUIL) continue;
        const g = Math.max(0, x - 1), dr = Math.min(W - 1, x + 1);
        let mn = L[i], mx = L[i];
        for (const r of [haut, mil, bas]) {
          const a = L[r + g], b = L[r + x], c = L[r + dr];
          if (a < mn) mn = a; if (a > mx) mx = a;
          if (b < mn) mn = b; if (b > mx) mx = b;
          if (c < mn) mn = c; if (c > mx) mx = c;
        }
        // Transition douce : seule la part du contour qui dépasse le grain est accentuée.
        const utile = diff > 0 ? diff - SEUIL : diff + SEUIL;
        const cible = Math.min(mx + MARGE, Math.max(mn - MARGE, L[i] + force * utile * 1.6));
        const ajout = cible - L[i];
        const j = i * 4;
        d[j] += ajout; d[j + 1] += ajout; d[j + 2] += ajout; // Uint8ClampedArray : borné à 0–255
      }
    }
    return energie;
  }

  // Une version de la photo : réduite, accentuée, puis encodée avec la meilleure qualité
  // qui tienne sous « cible » octets. Si même la qualité minimale est trop lourde,
  // les dimensions sont réduites un peu, jusqu'à passer sous la cible.
  async function versionPhoto(bitmap, mode, cible) {
    let ratio = Math.min(1, mode.maxPx / Math.max(bitmap.width, bitmap.height));
    let energie = null;
    for (let tour = 0; tour < 12; tour++) {
      const l = Math.max(16, Math.round(bitmap.width * ratio)), h = Math.max(16, Math.round(bitmap.height * ratio));
      const c = toile(l, h);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.fillStyle = '#fff';
      g.fillRect(0, 0, l, h);
      g.drawImage(bitmap, 0, 0, l, h);
      if (mode.force > 0) {
        const img = g.getImageData(0, 0, l, h);
        const e = accentuer(img, mode.force);
        if (energie === null) energie = e;
        g.putImageData(img, 0, 0);
      }
      const qMin = tour < 6 ? mode.qMin : 0.3; // dernier recours : qualité plus basse
      let meilleur = null;
      const premier = await versJpeg(c, mode.q);
      if (premier.size <= cible) meilleur = { blob: premier, q: mode.q };
      else {
        let bas = qMin, haut = mode.q;
        const auMin = await versJpeg(c, qMin);
        if (auMin.size <= cible) {
          meilleur = { blob: auMin, q: qMin };
          for (let k = 0; k < 5; k++) { // recherche de la meilleure qualité qui tient sous la cible
            const m = (bas + haut) / 2;
            const b = await versJpeg(c, m);
            if (b.size <= cible) { meilleur = { blob: b, q: m }; bas = m; } else haut = m;
          }
        }
      }
      c.width = c.height = 0;
      if (meilleur) return { blob: meilleur.blob, l, h, q: meilleur.q, energie };
      ratio *= 0.82;
    }
    throw new Error('Réduction impossible');
  }

  async function compresserPhoto(fichier) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(fichier, { imageOrientation: 'from-image' });
    } catch (e) {
      throw new Error('Image illisible');
    }
    const cache = {}, dims = { origine: { l: bitmap.width, h: bitmap.height } };
    let energie = null;
    try {
      let plafond = fichier.size - 1; // toujours strictement plus léger que l'original
      const cles = Object.keys(MODES_PHOTO);
      for (let n = 0; n < cles.length; n++) {
        const mode = MODES_PHOTO[cles[n]];
        const cible = Math.max(1024, Math.min(fichier.size * mode.part, plafond * mode.etage, fichier.size - 1));
        const v = await versionPhoto(bitmap, mode, cible);
        cache[cles[n]] = v.blob;
        dims[cles[n]] = { l: v.l, h: v.h };
        if (energie === null) energie = v.energie;
        plafond = v.blob.size;
        progres((n + 1) / cles.length);
      }
    } finally {
      bitmap.close();
    }
    return { fichier, cache, dims, energie, photo: true, estimations: {} };
  }

  // Conseil pour une photo : la HD (plus nette et plus légère).
  function recommanderPhoto() {
    const f = session.fichier;
    const d = session.dims.nette, o = session.dims.origine;
    const red = Math.round((1 - session.cache.nette.size / f.size) * 100);
    let raison = 'HD ' + d.l + ' × ' + d.h + ' : plus nette qu\'avant (netteté renforcée) et ' + red + ' % plus légère.';
    if (d.l < o.l) raison += ' Parfaite sur un écran de téléphone ou d\'ordinateur.';
    if (/^image\/gif$/i.test(f.type) || /\.gif$/i.test(f.name)) raison += ' Une image animée devient une photo fixe.';
    return { cle: 'nette', raison };
  }

  // Nom du fichier envoyé : « -HD.jpg », « -compresse.jpg »…
  function nomPhoto(cle) {
    const propre = s => s.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-').slice(0, 180).trim();
    const base = propre(session.fichier.name.replace(/\.[a-z0-9]{2,5}$/i, ''));
    return base + (cle === 'nette' ? '-HD' : '-compresse') + '.jpg';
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
    if (session.photo) nomSortie = nomPhoto(cle);
    const taille = dernierFichier.size;
    const economie = tailleOrigine - taille;

    const lignes = [];
    const m = megas(taille);
    const pct = Math.max(3, Math.round(taille / tailleOrigine * 100));
    const reduction = Math.round(economie / tailleOrigine * 100);
    conso.replaceChildren();
    const titre = document.createElement('div');
    titre.className = 'conso-titre';
    const quoi = session.photo ? 'votre photo' : 'votre document';
    titre.textContent = 'Taille de ' + quoi + (economie > 0 ? ' réduite' : '');
    if (session.photo && session.dims[cle]) {
      const d = session.dims[cle];
      titre.textContent += ' · ' + d.l + ' × ' + d.h + ' px';
    }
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
        ecoStrong.textContent = '✓ ' + (reduction > 0 ? '−' + reduction : '−<1') + '\u00a0% · ' + mo(economie) + ' en moins sur votre forfait';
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
    // Pour une photo, on explique le choix conseillé.
    etat.textContent = session.photo && session.conseil && cle === session.conseil.cle ? session.conseil.raison
      : session.enImages && session.enImages[cle] ? 'Pour alléger ce PDF, ses pages ont été transformées en images : le texte n\'est plus sélectionnable.'
      : '';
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
    document.getElementById('pretTitre').textContent = photo ? 'Votre photo est prête' : 'Votre document est prêt';
    libellesModes(photo);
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
        session.conseil = recommanderPhoto();
        conseil = session.conseil.cle;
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

      fichierMeta.textContent = mo(fichier.size) + (photo ? ' · ' + session.dims.origine.l + ' × ' + session.dims.origine.h + ' px' : '') + ' au départ';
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

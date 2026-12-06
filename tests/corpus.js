// Fichiers d'essai, fabriqués dans le navigateur (aucun fichier personnel).
// Chaque PDF reproduit une façon courante d'enregistrer les images dans un PDF.
// window.__fixtures : { 'cmjn.jpg': Uint8Array, … } (fichiers de tests/fichiers, fournis par lancer.mjs)
// Renvoie [{ nom, type, octets, note }]
window.__corpus = async () => {
  const { PDFDocument, PDFRawStream, PDFName, StandardFonts, rgb,
          pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } = PDFLib;
  const fx = window.__fixtures;

  // ---------- Images de base (dessinées) ----------
  function dessin(W, H, style) {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    if (style === 'photo') {
      const gr = g.createLinearGradient(0, 0, W, H);
      gr.addColorStop(0, '#2b5f8a'); gr.addColorStop(0.5, '#e7a35c'); gr.addColorStop(1, '#3f7a3a');
      g.fillStyle = gr; g.fillRect(0, 0, W, H);
      let s = 12345; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
      for (let k = 0; k < 60; k++) {
        g.fillStyle = `hsl(${rnd() * 360},${40 + rnd() * 50}%,${30 + rnd() * 50}%)`;
        g.beginPath(); g.arc(rnd() * W, rnd() * H, 8 + rnd() * W / 10, 0, 7); g.fill();
      }
      const img = g.getImageData(0, 0, W, H); // grain de photo
      for (let i = 0; i < img.data.length; i += 4) { const n = (rnd() - 0.5) * 30; img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n; }
      g.putImageData(img, 0, 0);
    } else if (style === 'scan') {
      g.fillStyle = '#f4f1ea'; g.fillRect(0, 0, W, H);
      g.fillStyle = '#1a1a1a'; g.font = `${Math.round(W / 60)}px serif`;
      for (let l = 0; l < 60; l++) g.fillText('Article ' + l + ' — Le présent document est une copie scannée, lisible et nette.', W * 0.08, H * 0.06 + l * H / 66);
      g.strokeStyle = '#333'; g.strokeRect(W * 0.07, H * 0.5, W * 0.86, H * 0.2);
      g.fillStyle = 'rgba(30,60,180,.7)'; g.beginPath(); g.arc(W * 0.8, H * 0.85, W * 0.07, 0, 7); g.fill();
    } else if (style === 'carte') {
      // Carte : fond blanc, texte gris, QR code vert foncé, bande pleine vert foncé en bas.
      g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
      g.fillStyle = '#555'; g.font = `${Math.round(W / 28)}px sans-serif`;
      for (let l = 0; l < 6; l++) g.fillText('Cette carte est strictement personnelle ' + l, W * 0.08, H * 0.12 + l * H * 0.045);
      g.fillStyle = '#0b3d1f';
      let s = 99; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
      const q = Math.round(W * 0.012), x0 = W * 0.12, y0 = H * 0.45;
      for (let y = 0; y < 29; y++) for (let x = 0; x < 29; x++) if (rnd() > 0.5 || (x < 7 && y < 7)) g.fillRect(x0 + x * q, y0 + y * q, q, q);
      g.fillStyle = '#0d4a24'; g.beginPath(); g.moveTo(0, H * 0.85); g.quadraticCurveTo(W / 2, H * 0.78, W, H * 0.82); g.lineTo(W, H); g.lineTo(0, H); g.fill();
      g.strokeStyle = '#08331a'; g.lineWidth = 2; g.beginPath(); g.moveTo(W * 0.1, H); g.lineTo(W * 0.9, H * 0.84); g.stroke();
    }
    return c;
  }
  function pixelsRvb(c) {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const o = new Uint8Array(c.width * c.height * 3);
    for (let i = 0, j = 0; i < d.length; i += 4) { o[j++] = d[i]; o[j++] = d[i + 1]; o[j++] = d[i + 2]; }
    return o;
  }
  const gris = rvb => { const o = new Uint8Array(rvb.length / 3); for (let i = 0; i < o.length; i++) o[i] = (rvb[3 * i] * 77 + rvb[3 * i + 1] * 150 + rvb[3 * i + 2] * 29) >> 8; return o; };
  const blob = c => new Promise(r => c.toBlob(b => b.arrayBuffer().then(a => r(new Uint8Array(a))), 'image/jpeg', 0.93));

  // ---------- Encodeurs ----------
  const flate = d => pako.deflate(d);
  function ascii85(d) {
    let s = '';
    for (let i = 0; i < d.length; i += 4) {
      const n = Math.min(4, d.length - i);
      let v = 0; for (let k = 0; k < 4; k++) v = v * 256 + (k < n ? d[i + k] : 0);
      if (n === 4 && v === 0) { s += 'z'; continue; }
      const t = []; for (let k = 0; k < 5; k++) { t.unshift(String.fromCharCode(33 + v % 85)); v = Math.floor(v / 85); }
      s += t.slice(0, n + 1).join('');
      if (i % 240 === 0) s += '\n';
    }
    return new TextEncoder().encode(s + '~>');
  }
  const asciiHex = d => new TextEncoder().encode(Array.from(d, b => b.toString(16).padStart(2, '0')).join('') + '>');
  function lzw(data) {
    const out = []; let acc = 0, nb = 0;
    const emit = (code, w) => { acc = (acc << w) | code; nb += w; while (nb >= 8) { out.push((acc >>> (nb - 8)) & 255); nb -= 8; acc &= (1 << nb) - 1; } };
    let dict, next, w;
    const reset = () => { dict = new Map(); for (let i = 0; i < 256; i++) dict.set(String.fromCharCode(i), i); next = 258; w = 9; };
    reset(); emit(256, w);
    let cur = '';
    for (const b of data) {
      const c = cur + String.fromCharCode(b);
      if (dict.has(c)) { cur = c; continue; }
      emit(dict.get(cur), w); dict.set(c, next++);
      if (next + 1 > (1 << w) && w < 12) w++;
      if (next >= 4095) { emit(256, w); reset(); }
      cur = String.fromCharCode(b);
    }
    if (cur) emit(dict.get(cur), w);
    next++; if (next + 1 > (1 << w) && w < 12) w++;
    emit(257, w);
    if (nb) out.push((acc << (8 - nb)) & 255);
    return Uint8Array.from(out);
  }
  function runLength(d) {
    const out = [];
    for (let i = 0; i < d.length;) {
      let n = 1; while (i + n < d.length && n < 128 && d[i + n] === d[i]) n++;
      if (n > 1) { out.push(257 - n, d[i]); i += n; continue; }
      const debut = i; while (i < d.length && i - debut < 128 && !(i + 1 < d.length && d[i + 1] === d[i])) i++;
      out.push(i - debut - 1); for (let k = debut; k < i; k++) out.push(d[k]);
    }
    out.push(128);
    return Uint8Array.from(out);
  }
  function predicteurPng(d, ligne) { // filtre « Up » sur chaque ligne
    const h = d.length / ligne, o = new Uint8Array((ligne + 1) * h);
    for (let y = 0; y < h; y++) {
      o[y * (ligne + 1)] = 2;
      for (let i = 0; i < ligne; i++) o[y * (ligne + 1) + 1 + i] = (d[y * ligne + i] - (y ? d[(y - 1) * ligne + i] : 0)) & 255;
    }
    return o;
  }
  function paquet(valeurs, bpc) { // échantillons → octets (bpc < 8), ligne par ligne
    const o = new Uint8Array(Math.ceil(valeurs.length * bpc / 8));
    valeurs.forEach((v, i) => { const bit = i * bpc; o[bit >> 3] |= v << (8 - bpc - (bit & 7)); });
    return o;
  }

  // ---------- Construction d'un PDF à partir d'images brutes ----------
  async function pdfAvec(images, { pages = 1, texte = true } = {}) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const refs = images.map(im => doc.context.register(PDFRawStream.of(doc.context.obj(im.dict), im.data)));
    for (let p = 0; p < pages; p++) {
      const page = doc.addPage([595, 842]);
      if (texte) page.drawText('Page ' + (p + 1) + ' — texte vectoriel', { x: 40, y: 810, size: 12, font, color: rgb(0.1, 0.1, 0.1) });
      refs.forEach((ref, k) => {
        const nom = 'Im' + k;
        page.node.setXObject(PDFName.of(nom), images[k].parPage ? doc.context.register(PDFRawStream.of(doc.context.obj(images[k].dict), images[k].data.slice())) : ref);
        const h = 760 / images.length - 10;
        page.pushOperators(pushGraphicsState(), concatTransformationMatrix(515, 0, 0, h, 40, 40 + k * (h + 10)), drawObject(nom), popGraphicsState());
      });
    }
    return doc.save();
  }
  const image = (W, H, cs, bpc, filtre, data, extra = {}) =>
    ({ dict: { Type: 'XObject', Subtype: 'Image', Width: W, Height: H, ColorSpace: cs, BitsPerComponent: bpc, ...(filtre ? { Filter: filtre } : {}), Length: data.length, ...extra }, data });

  const W = 900, H = 640;
  const photo = dessin(W, H, 'photo'), rvb = pixelsRvb(photo), gr = gris(rvb);
  const scan = dessin(1240, 1754, 'scan'), scanGris = gris(pixelsRvb(scan));
  const carte = dessin(1276, 2022, 'carte'), carteRvb = pixelsRvb(carte);
  const jpeg = await blob(photo);
  // CMJN brut (conversion simple) et palette 16 / 256 couleurs
  const cmjn = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const r = rvb[3 * i] / 255, g = rvb[3 * i + 1] / 255, b = rvb[3 * i + 2] / 255, k = 1 - Math.max(r, g, b);
    const f = k < 1 ? 1 / (1 - k) : 0;
    cmjn[4 * i] = (1 - r - k) * f * 255; cmjn[4 * i + 1] = (1 - g - k) * f * 255; cmjn[4 * i + 2] = (1 - b - k) * f * 255; cmjn[4 * i + 3] = k * 255;
  }
  function palette(n) {
    const pal = [], idx = new Uint8Array(W * H), cache = new Map();
    for (let i = 0; i < W * H; i++) {
      const q = n === 16 ? 4 : 32; // quantification simple
      const key = ((rvb[3 * i] / (256 / Math.cbrt(n)) | 0) * 100 + (rvb[3 * i + 1] / (256 / Math.cbrt(n)) | 0)) * 100 + (rvb[3 * i + 2] / (256 / Math.cbrt(n)) | 0);
      if (!cache.has(key)) { if (cache.size >= n) { idx[i] = 0; continue; } cache.set(key, cache.size); pal.push(rvb[3 * i], rvb[3 * i + 1], rvb[3 * i + 2]); }
      idx[i] = cache.get(key); void q;
    }
    while (pal.length < n * 3) pal.push(0);
    return { pal: Uint8Array.from(pal), idx };
  }
  const p256 = palette(216), p16 = palette(8);
  const hex = b => PDFLib.PDFHexString.of(Array.from(b, x => x.toString(16).padStart(2, '0')).join(''));
  const g16 = new Uint8Array(W * H * 2); gr.forEach((v, i) => { g16[2 * i] = v; g16[2 * i + 1] = v; });

  const pdfs = [
    ['rvb-flate', [image(W, H, 'DeviceRGB', 8, 'FlateDecode', flate(rvb))]],
    ['rvb-flate-predicteur-png', [image(W, H, 'DeviceRGB', 8, 'FlateDecode', flate(predicteurPng(rvb, W * 3)), { DecodeParms: { Predictor: 12, Colors: 3, Columns: W, BitsPerComponent: 8 } })]],
    ['gris-flate', [image(W, H, 'DeviceGray', 8, 'FlateDecode', flate(gr))]],
    ['gris-16-bits', [image(W, H, 'DeviceGray', 16, 'FlateDecode', flate(g16))]],
    ['cmjn-flate', [image(W, H, 'DeviceCMYK', 8, 'FlateDecode', flate(cmjn))]],
    ['palette-256-couleurs', [image(W, H, ['Indexed', 'DeviceRGB', 215, hex(p256.pal.subarray(0, 216 * 3))], 8, 'FlateDecode', flate(p256.idx))]],
    ['palette-8-couleurs-4-bits', [image(W, H, ['Indexed', 'DeviceRGB', 7, hex(p16.pal.subarray(0, 24))], 4, 'FlateDecode', flate(paquet(p16.idx.map(v => Math.min(7, v)), 4)))]],
    ['rvb-lzw', [image(W, H, 'DeviceRGB', 8, 'LZWDecode', lzw(rvb))]],
    ['rvb-runlength', [image(W, H, 'DeviceRGB', 8, 'RunLengthDecode', runLength(rvb))]],
    ['ascii85-flate', [image(W, H, 'DeviceRGB', 8, ['ASCII85Decode', 'FlateDecode'], ascii85(flate(rvb)))]],
    ['asciihex-jpeg', [image(W, H, 'DeviceRGB', 8, ['ASCIIHexDecode', 'DCTDecode'], asciiHex(jpeg))]],
    ['jpeg-rvb', [image(W, H, 'DeviceRGB', 8, 'DCTDecode', jpeg)]],
    ['jpeg-gris', [image(1400, 1000, 'DeviceGray', 8, 'DCTDecode', fx['gris.jpg'])]],
    ['jpeg-cmjn', [image(1400, 1000, 'DeviceCMYK', 8, 'DCTDecode', fx['cmjn.jpg'])]],
    ['scan-texte-gris', [image(1240, 1754, 'DeviceGray', 8, 'FlateDecode', flate(scanGris))], { pages: 3, texte: false }],
    ['carte-qr-bande-verte', [image(1276, 2022, 'DeviceRGB', 8, 'FlateDecode', flate(carteRvb))], { texte: false }],
    ['logo-repete-10-pages', [{ ...image(W, H, 'DeviceRGB', 8, 'DCTDecode', jpeg), parPage: true }], { pages: 10 }],
  ];
  const sortie = [];
  for (const [nom, imgs, opts] of pdfs) sortie.push({ nom: nom + '.pdf', type: 'application/pdf', octets: await pdfAvec(imgs, opts) });

  // PDF sans image (texte vectoriel seulement)
  {
    const doc = await PDFDocument.create(); const font = await doc.embedFont(StandardFonts.TimesRoman);
    for (let p = 0; p < 4; p++) { const page = doc.addPage(); for (let l = 0; l < 50; l++) page.drawText('Ligne ' + l + ' : un document uniquement textuel, déjà léger.', { x: 40, y: 800 - l * 15, size: 11, font }); }
    sortie.push({ nom: 'texte-seul.pdf', type: 'application/pdf', octets: await doc.save({ useObjectStreams: false }), note: 'peut être déjà minimal' });
  }

  // PDF abîmés (téléchargement interrompu, faux PDF) : traités quand même ou refusés proprement, jamais bloqués.
  {
    const entier = sortie[0].octets;
    sortie.push({ nom: 'pdf-tronque.pdf', type: 'application/pdf', octets: entier.slice(0, Math.round(entier.length * 0.7)), abime: true });
    const faux = new TextEncoder().encode('%PDF-1.7\n' + "ceci n'est pas vraiment un PDF ".repeat(400));
    sortie.push({ nom: 'faux-pdf.pdf', type: 'application/pdf', octets: faux, abime: true });
  }

  // ---------- Photos ----------
  const enc = (c, type, q) => new Promise(r => c.toBlob(b => b.arrayBuffer().then(a => r(new Uint8Array(a))), type, q));
  const grande = dessin(3000, 2000, 'photo');
  const transparent = document.createElement('canvas'); transparent.width = 1200; transparent.height = 800;
  { const g = transparent.getContext('2d'); g.drawImage(photo, 100, 100, 1000, 600); }
  const petite = dessin(320, 240, 'photo');
  sortie.push(
    { nom: 'photo-grande.jpg', type: 'image/jpeg', octets: await enc(grande, 'image/jpeg', 0.92) },
    { nom: 'photo-whatsapp.jpg', type: 'image/jpeg', octets: await enc(photo, 'image/jpeg', 0.6) },
    { nom: 'photo-petite.jpg', type: 'image/jpeg', octets: await enc(petite, 'image/jpeg', 0.8) },
    { nom: 'capture.png', type: 'image/png', octets: await enc(scan, 'image/png') },
    { nom: 'transparente.png', type: 'image/png', octets: await enc(transparent, 'image/png') },
    { nom: 'photo.webp', type: 'image/webp', octets: await enc(grande, 'image/webp', 0.9) },
    { nom: 'anime.gif', type: 'image/gif', octets: fx['anime.gif'] },
    { nom: 'image.bmp', type: 'image/bmp', octets: fx['image.bmp'] },
    { nom: 'cmjn.jpg', type: 'image/jpeg', octets: fx['cmjn.jpg'] },
  );
  return sortie;
};

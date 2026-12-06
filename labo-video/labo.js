// Labo vidéo 8compress : prépare des versions légères d'une vidéo (dans le navigateur, avec WebCodecs)
// et compare des vidéos entre elles (original, versions 8compress, vidéos reçues sur WhatsApp).
import {
  Input, Output, Conversion, BlobSource, BufferTarget, Mp4OutputFormat, ALL_FORMATS, CanvasSink, canEncodeVideo,
} from '../vendor/mediabunny-1.66.2.min.mjs';

const $ = s => document.querySelector(s);
const lignesRapport = [];
function rapport(...l) { lignesRapport.push(...l); $('#rapport').value = lignesRapport.join('\n'); }

const mo = o => o >= 1048576 ? (o / 1048576).toFixed(1).replace('.', ',') + ' Mo' : Math.round(o / 1024) + ' Ko';
const ecart = (n, ref) => { const p = Math.round((n / ref - 1) * 100); return (p <= 0 ? '−' + -p : '+' + p) + ' %' + (p > 0 ? ' (PLUS LOURD)' : ''); };
const kbps = b => Math.round(b / 1000) + ' kbit/s';
const sec = s => s < 60 ? s.toFixed(1).replace('.', ',') + ' s' : Math.floor(s / 60) + ' min ' + Math.round(s % 60) + ' s';
function el(tag, props = {}, ...enfants) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const c of enfants) if (c != null) e.append(c);
  return e;
}
function tableau(lignes) {
  return el('table', {}, ...lignes.map(([k, v]) => el('tr', {}, el('th', { textContent: k }), el('td', { textContent: v }))));
}

// ---------- Appareil ----------
const appareil = {
  navigateur: navigator.userAgent,
  coeurs: navigator.hardwareConcurrency || '?',
  memoire: navigator.deviceMemory ? navigator.deviceMemory + ' Go' : '?',
  webcodecs: typeof VideoEncoder === 'function' && typeof VideoDecoder === 'function',
};
rapport('=== Labo vidéo 8compress ===', 'Date : ' + new Date().toISOString(), 'Appareil : ' + appareil.navigateur,
  'Cœurs : ' + appareil.coeurs + ' · Mémoire : ' + appareil.memoire + ' · WebCodecs : ' + (appareil.webcodecs ? 'oui' : 'NON'));
(async () => {
  for (const [nom, w, h, b] of [['480p', 854, 480, 1e6], ['720p', 1280, 720, 2e6]]) {
    try { rapport('Encodage H.264 ' + nom + ' possible : ' + ((await canEncodeVideo('avc', { width: w, height: h, bitrate: b })) ? 'oui' : 'NON')); }
    catch (e) { rapport('Encodage H.264 ' + nom + ' : erreur ' + e.message); }
  }
})();

// ---------- Description d'une vidéo ----------
async function decrire(fichier) {
  const input = new Input({ source: new BlobSource(fichier), formats: ALL_FORMATS });
  const d = { nom: fichier.name, taille: fichier.size };
  try {
    d.format = (await input.getFormat()).name;
    d.duree = await input.computeDuration();
    const v = await input.getPrimaryVideoTrack();
    if (v) {
      d.codecVideo = await v.getCodec();
      d.largeur = await v.getDisplayWidth();
      d.hauteur = await v.getDisplayHeight();
      d.rotation = await v.getRotation();
      d.lisible = await v.canDecode();
      const st = await v.computePacketStats(300);
      d.ips = st.averagePacketRate;
      d.debitVideo = st.averageBitrate;
    }
    const a = await input.getPrimaryAudioTrack();
    if (a) {
      d.codecAudio = await a.getCodec();
      d.frequence = await a.getSampleRate();
      d.canaux = await a.getNumberOfChannels();
      d.debitAudio = (await a.computePacketStats(300)).averageBitrate;
    }
  } finally {
    if (input.dispose) input.dispose();
  }
  return d;
}
function lignesDescription(d) {
  return [
    ['Fichier', d.nom], ['Poids', mo(d.taille)], ['Format', d.format || '?'], ['Durée', d.duree ? sec(d.duree) : '?'],
    ['Image', d.largeur ? `${d.largeur} × ${d.hauteur}${d.rotation ? ' (rotation ' + d.rotation + '°)' : ''}` : 'pas de vidéo'],
    ['Codec vidéo', (d.codecVideo || '?') + (d.lisible === false ? ' — NON LISIBLE ici' : '')],
    ['Images / s', d.ips ? d.ips.toFixed(1) : '?'], ['Débit vidéo', d.debitVideo ? kbps(d.debitVideo) : '?'],
    ['Son', d.codecAudio ? `${d.codecAudio} · ${d.frequence} Hz · ${d.canaux} canal(aux) · ${kbps(d.debitAudio || 0)}` : 'pas de son'],
  ];
}
const resume = d => `${d.nom} : ${mo(d.taille)}, ${d.largeur ? d.largeur + '×' + d.hauteur : 'PAS D’IMAGES'}, ${d.codecVideo || '-'}, ${d.ips ? d.ips.toFixed(1) : '?'} i/s, vidéo ${d.debitVideo ? kbps(d.debitVideo) : '?'}, son ${d.codecAudio || 'aucun'} ${d.debitAudio ? kbps(d.debitAudio) : ''}, ${d.duree ? sec(d.duree) : '?'}`;

// ---------- 1. Choisir ----------
let source = null, descSource = null;
$('#video').addEventListener('change', async e => {
  source = e.target.files[0] || null;
  const zone = $('#infoSource');
  zone.replaceChildren();
  $('#resultats').replaceChildren();
  if (!source) return;
  zone.append(el('p', { className: 'petit', textContent: 'Lecture…' }));
  try {
    descSource = await decrire(source);
    zone.replaceChildren(tableau(lignesDescription(descSource)));
    rapport('', '--- Vidéo choisie ---', resume(descSource));
    const lisible = descSource.largeur && descSource.lisible !== false;
    if (!lisible) {
      zone.append(el('p', { className: 'erreur', textContent: descSource.largeur
        ? `Ce navigateur ne sait pas lire les images de cette vidéo (format ${descSource.codecVideo}). Les vidéos d'iPhone sont souvent en HEVC : faites le test directement sur le téléphone (Safari sur iPhone, Chrome sur Android).`
        : 'Ce fichier ne contient pas d’images vidéo.' }));
      rapport('ATTENTION : images non lisibles ici (' + (descSource.codecVideo || 'aucune piste vidéo') + ') — préparation impossible');
    }
    $('#etapePreparer').hidden = !lisible;
  } catch (err) {
    zone.replaceChildren(el('p', { className: 'erreur', textContent: 'Vidéo illisible : ' + err.message }));
    rapport('Vidéo illisible : ' + err.message);
  }
});

// ---------- 2. Préparer ----------
// longCote : plus grand côté visé ; debit : débit vidéo visé (bit/s). Jamais agrandie.
const VERSIONS = [
  { nom: '480p', longCote: 854, debit: 1_000_000 },
  { nom: '720p', longCote: 1280, debit: 2_000_000 },
];
let verrouEcran = null;
async function garderEcranAllume(oui) {
  try {
    if (oui && navigator.wakeLock) verrouEcran = await navigator.wakeLock.request('screen');
    else if (!oui && verrouEcran) { await verrouEcran.release(); verrouEcran = null; }
  } catch (e) { /* non disponible */ }
}

// Réglages d'une version. Règle : jamais plus lourd que l'original.
//  - débit vidéo plafonné à 80 % de celui de l'original (une vidéo déjà légère reste légère) ;
//  - son AAC déjà léger : copié tel quel ; sinon réencodé en AAC 96 kbit/s.
function reglages(desc, version) {
  let debit = version.debit;
  if (desc.debitVideo) debit = Math.min(debit, Math.round(desc.debitVideo * 0.8));
  const video = { codec: 'avc', bitrate: debit, forceTranscode: true };
  if (Math.max(desc.largeur, desc.hauteur) > version.longCote) {
    if (desc.largeur >= desc.hauteur) video.width = version.longCote; else video.height = version.longCote;
  }
  if (desc.ips && desc.ips > 31) video.frameRate = 30; // 60 i/s → 30 : deux fois moins d'images à envoyer
  const audio = desc.codecAudio === 'aac' && desc.debitAudio && desc.debitAudio <= 128_000
    ? { codec: 'aac' } : { codec: 'aac', bitrate: 96_000 };
  return { video, audio };
}

async function preparer(fichier, desc, version, progres) {
  const input = new Input({ source: new BlobSource(fichier), formats: ALL_FORMATS });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const { video, audio } = reglages(desc, version);
  try {
    const conv = await Conversion.init({ input, output, video, audio });
    const ecartees = conv.discardedTracks.map(t => `${t.track.type} (${t.reason})`);
    if (!conv.isValid) throw new Error('conversion impossible : ' + (ecartees.join(', ') || 'raison inconnue'));
    // Sans la piste vidéo, on obtiendrait un fichier « son seul » : refuser.
    if (conv.discardedTracks.some(t => t.track.type === 'video')) throw new Error('les images de la vidéo ne peuvent pas être lues ici : ' + ecartees.join(', '));
    conv.onProgress = p => progres(p);
    const t0 = performance.now();
    await conv.execute();
    const duree = (performance.now() - t0) / 1000;
    const blob = new Blob([output.target.buffer], { type: 'video/mp4' });
    return { blob, duree, ecartees };
  } finally {
    if (input.dispose) input.dispose();
  }
}

$('#preparer').addEventListener('click', async () => {
  if (!source || !descSource) return;
  const bouton = $('#preparer');
  bouton.disabled = true;
  await garderEcranAllume(true);
  const zone = $('#resultats');
  zone.replaceChildren();
  rapport('', '--- Préparation ---');
  const base = source.name.replace(/\.[^.]+$/, '');
  const dejaFaits = new Set();
  for (const version of VERSIONS) {
    // Vidéo déjà petite : 480p et 720p donneraient le même fichier, on ne le fait qu'une fois.
    const cle = JSON.stringify(reglages(descSource, version));
    if (dejaFaits.has(cle)) { rapport(version.nom + ' : identique à la version précédente (vidéo déjà petite)'); continue; }
    dejaFaits.add(cle);
    const barre = el('i');
    const etat = el('div', { className: 'petit', textContent: version.nom + ' : préparation…' });
    const bloc = el('div', { className: 'resultat' }, el('strong', { textContent: '8compress ' + version.nom }), el('div', { className: 'barre' }, barre), etat);
    zone.append(bloc);
    try {
      const { blob, duree, ecartees } = await preparer(source, descSource, version, p => {
        barre.style.width = Math.round(p * 100) + '%';
        etat.textContent = version.nom + ' : ' + Math.round(p * 100) + ' %';
      });
      barre.style.width = '100%';
      const nom = `${base}-8c-${version.nom}.mp4`;
      const fichier = new File([blob], nom, { type: 'video/mp4' });
      const desc = await decrire(fichier);
      const vitesse = descSource.duree ? descSource.duree / duree : 0;
      etat.replaceChildren(
        tableau([
          ['Poids', `${mo(blob.size)} (${ecart(blob.size, source.size)})`],
          ['Image', `${desc.largeur} × ${desc.hauteur} · ${desc.ips ? desc.ips.toFixed(0) : '?'} i/s`],
          ['Débit', `vidéo ${kbps(desc.debitVideo || 0)} · son ${desc.codecAudio ? kbps(desc.debitAudio || 0) : 'aucun'}`],
          ['Temps', `${sec(duree)} (${vitesse ? vitesse.toFixed(1).replace('.', ',') + '× la durée de la vidéo' : '?'})`],
        ]));
      if (ecartees.length) etat.append(el('p', { className: 'erreur', textContent: 'Pistes écartées : ' + ecartees.join(', ') }));
      const lecteur = el('video', { controls: true, playsInline: true, preload: 'metadata', src: URL.createObjectURL(blob) });
      const envoyer = el('button', { className: 'vert', textContent: 'Envoyer (WhatsApp…)' });
      envoyer.addEventListener('click', async () => {
        try {
          if (navigator.canShare && navigator.canShare({ files: [fichier] })) await navigator.share({ files: [fichier] });
          else alert('Partage non disponible ici : utilisez « Télécharger ».');
        } catch (err) { if (err.name !== 'AbortError') alert('Partage impossible : ' + err.message); }
      });
      const telecharger = el('button', { className: 'second', textContent: 'Télécharger' });
      telecharger.addEventListener('click', () => {
        const a = el('a', { href: URL.createObjectURL(blob), download: nom });
        document.body.append(a); a.click(); a.remove();
      });
      bloc.append(lecteur, el('div', { className: 'rangee' }, envoyer, telecharger));
      rapport(`${version.nom} : ${mo(blob.size)} (${ecart(blob.size, source.size)}) en ${sec(duree)} (${vitesse.toFixed(2)}× temps réel) → ` + resume(desc) + (ecartees.length ? ' · ÉCARTÉ : ' + ecartees.join(', ') : ''));
    } catch (err) {
      etat.replaceChildren(el('p', { className: 'erreur', textContent: 'Échec : ' + err.message }));
      rapport(version.nom + ' : ÉCHEC ' + err.message);
    }
  }
  await garderEcranAllume(false);
  bouton.disabled = false;
});

// ---------- 4. Comparer ----------
let cmpOrigine = null, cmpAutres = [];
function majComparer() { $('#comparer').disabled = !(cmpOrigine && cmpAutres.length); }
$('#cmpOrigine').addEventListener('change', e => { cmpOrigine = e.target.files[0] || null; majComparer(); });
$('#cmpAutres').addEventListener('change', e => { cmpAutres = [...e.target.files]; majComparer(); });

async function empreinte(fichier) {
  const h = await crypto.subtle.digest('SHA-256', await fichier.arrayBuffer());
  return [...new Uint8Array(h)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Images de la vidéo à des instants donnés, toutes à la même taille (L × H).
async function images(fichier, instants, L, H) {
  const input = new Input({ source: new BlobSource(fichier), formats: ALL_FORMATS });
  try {
    const v = await input.getPrimaryVideoTrack();
    const sink = new CanvasSink(v, { width: L, height: H, fit: 'fill', poolSize: 0 });
    const res = [];
    for await (const w of sink.canvasesAtTimestamps(instants)) {
      if (!w) { res.push(null); continue; }
      const c = document.createElement('canvas'); c.width = L; c.height = H;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(w.canvas, 0, 0, L, H);
      res.push(c);
    }
    return res;
  } finally {
    if (input.dispose) input.dispose();
  }
}

// PSNR sur la luminosité (dB) : plus c'est haut, plus l'image est proche de l'original.
// Repères : > 40 excellent · 35–40 très bon · 30–35 correct · < 30 dégradation visible.
function psnr(a, b) {
  const da = a.getContext('2d').getImageData(0, 0, a.width, a.height).data;
  const db = b.getContext('2d').getImageData(0, 0, b.width, b.height).data;
  let se = 0, n = 0;
  for (let i = 0; i < da.length; i += 4) {
    const la = 0.299 * da[i] + 0.587 * da[i + 1] + 0.114 * da[i + 2];
    const lb = 0.299 * db[i] + 0.587 * db[i + 1] + 0.114 * db[i + 2];
    se += (la - lb) * (la - lb); n++;
  }
  const mse = se / n;
  return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
}
const avis = p => p >= 40 ? 'excellent' : p >= 35 ? 'très bon' : p >= 30 ? 'correct' : 'dégradation visible';

$('#comparer').addEventListener('click', async () => {
  const bouton = $('#comparer');
  bouton.disabled = true;
  const zone = $('#resultatsCmp');
  zone.replaceChildren(el('p', { className: 'petit', textContent: 'Analyse…' }));
  rapport('', '--- Comparaison ---');
  try {
    const dO = await decrire(cmpOrigine);
    const hO = await empreinte(cmpOrigine);
    const L = 480, H = Math.max(2, Math.round(480 * dO.hauteur / dO.largeur / 2) * 2);
    const n = 8, fin = Math.max(0.5, (dO.duree || 1) - 0.4);
    const instants = Array.from({ length: n }, (_, k) => (k + 0.5) * fin / n);
    const refs = await images(cmpOrigine, instants, L, H);
    zone.replaceChildren(el('div', { className: 'resultat' }, el('strong', { textContent: 'Origine' }), tableau(lignesDescription(dO))));
    rapport('Origine : ' + resume(dO) + ' · empreinte ' + hO);
    const empreintes = { [hO]: cmpOrigine.name };
    for (const f of cmpAutres) {
      const bloc = el('div', { className: 'resultat' }, el('strong', { textContent: f.name }));
      zone.append(bloc);
      try {
        const d = await decrire(f);
        const h = await empreinte(f);
        const identique = empreintes[h];
        empreintes[h] = empreintes[h] || f.name;
        const ims = await images(f, instants, L, H);
        const scores = ims.map((im, k) => im && refs[k] ? psnr(refs[k], im) : null).filter(x => x !== null);
        const moyen = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
        const pire = scores.length ? Math.min(...scores) : 0;
        bloc.append(tableau([
          ...lignesDescription(d).slice(1),
          ['Par rapport à l\'origine', ecart(d.taille, cmpOrigine.size)],
          ['Fidélité (PSNR)', scores.length ? `${moyen.toFixed(1)} dB en moyenne (${avis(moyen)}) · pire image ${pire.toFixed(1)} dB` : 'non mesurable'],
          ['Fichier identique à', identique || '—'],
        ]));
        // Image du milieu, côte à côte (zoom ×2 sur le centre).
        const k = Math.floor(n / 2);
        if (refs[k] && ims[k]) {
          const zoom = src => {
            const c = el('canvas', { width: Math.round(L / 2), height: Math.round(H / 2) });
            c.getContext('2d').drawImage(src, L / 4, H / 4, L / 2, H / 2, 0, 0, c.width, c.height);
            return c;
          };
          bloc.append(el('div', { className: 'images' },
            el('figure', {}, zoom(refs[k]), el('figcaption', { textContent: 'Origine (centre, zoom)' })),
            el('figure', {}, zoom(ims[k]), el('figcaption', { textContent: f.name }))));
        }
        rapport(`${resume(d)} · ${ecart(d.taille, cmpOrigine.size)} · PSNR ${moyen.toFixed(1)} dB (pire ${pire.toFixed(1)}) · empreinte ${h}${identique ? ' = IDENTIQUE à ' + identique : ''}`);
      } catch (err) {
        bloc.append(el('p', { className: 'erreur', textContent: 'Illisible : ' + err.message }));
        rapport(f.name + ' : illisible ' + err.message);
      }
    }
  } catch (err) {
    zone.replaceChildren(el('p', { className: 'erreur', textContent: 'Échec : ' + err.message }));
    rapport('Comparaison : ÉCHEC ' + err.message);
  }
  bouton.disabled = false;
});

$('#copier').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#rapport').value); $('#copier').textContent = 'Copié ✓'; }
  catch (e) { $('#rapport').select(); document.execCommand('copy'); }
});

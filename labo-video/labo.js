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
const VERSIONS = {
  normal: { nom: 'Normal 480p', court: '480p', longCote: 854, debit: 1_000_000 },
  hd: { nom: 'HD 720p', court: '720p', longCote: 1280, debit: 2_000_000 },
};
// Puce vidéo : 'no-preference' = le navigateur choisit ; 'prefer-hardware' = puce vidéo du téléphone ;
// 'prefer-software' = calcul « à la main » par le processeur.
const PUCES = { 'no-preference': 'auto', 'prefer-hardware': 'puce vidéo forcée', 'prefer-software': 'sans puce vidéo' };
let verrouEcran = null;
async function garderEcranAllume(oui) {
  try {
    if (oui && navigator.wakeLock) verrouEcran = await navigator.wakeLock.request('screen');
    else if (!oui && verrouEcran) { await verrouEcran.release(); verrouEcran = null; }
  } catch (e) { /* non disponible */ }
}

// Réglages d'une version. Règle : jamais plus lourd que l'original.
//  - débit vidéo plafonné à 80 % de celui de l'original (une vidéo déjà légère reste légère) ;
//  - dimensions multiples de 16 (certains encodeurs Android refusent 480×854 → 480×848, comme WhatsApp) ;
//  - son AAC : copié tel quel (aucun réencodage : marche même si le téléphone ne sait pas encoder l'AAC) ;
//    autre son (ex. PCM des .MOV d'iPhone) : réencodé en AAC 96 kbit/s.
const multiple16 = x => Math.max(16, Math.round(x / 16) * 16);
function reglages(desc, version, puce = 'no-preference') {
  let debit = version.debit;
  if (desc.debitVideo) debit = Math.min(debit, Math.round(desc.debitVideo * 0.8));
  const video = { codec: 'avc', bitrate: debit, forceTranscode: true, hardwareAcceleration: puce };
  const echelle = Math.min(1, version.longCote / Math.max(desc.largeur, desc.hauteur));
  const l = multiple16(desc.largeur * echelle), h = multiple16(desc.hauteur * echelle);
  if (echelle < 1) Object.assign(video, { width: l, height: h, fit: 'fill' }); // étirement < 1 %, invisible
  if (desc.ips && desc.ips > 31) video.frameRate = 30; // 60 i/s → 30 : deux fois moins d'images à envoyer
  const audio = desc.codecAudio === 'aac' ? { codec: 'aac' } : { codec: 'aac', bitrate: 96_000 };
  return { video, audio };
}

async function preparer(fichier, desc, version, puce, progres) {
  const input = new Input({ source: new BlobSource(fichier), formats: ALL_FORMATS });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const { video, audio } = reglages(desc, version, puce);
  try {
    const conv = await Conversion.init({ input, output, video, audio });
    const ecartees = conv.discardedTracks.map(t => `${t.track.type} (${t.reason})`);
    if (!conv.isValid) throw new Error('conversion impossible : ' + (ecartees.join(', ') || 'raison inconnue'));
    // Sans la piste vidéo, on obtiendrait un fichier « son seul » : refuser.
    if (conv.discardedTracks.some(t => t.track.type === 'video')) throw new Error('les images de la vidéo ne peuvent pas être lues ici : ' + ecartees.join(', '));
    // Vidéo sans son alors que l'original en a : refuser aussi.
    if (conv.discardedTracks.some(t => t.track.type === 'audio')) throw new Error('le son ne peut pas être converti sur ce téléphone (' + ecartees.join(', ') + ') : la vidéo serait muette');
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

let enCours = false;
async function lancer(cle) {
  if (!source || !descSource || enCours) return;
  enCours = true;
  document.querySelectorAll('.preparer').forEach(b => b.disabled = true);
  await garderEcranAllume(true);
  const version = VERSIONS[cle];
  const puce = $('#puce').value;
  const zone = $('#resultats');
  const base = source.name.replace(/\.[^.]+$/, '');
  const titre = `${version.nom} · ${PUCES[puce]}`;
  const barre = el('i');
  const etat = el('div', { className: 'petit', textContent: 'Démarrage…' });
  const bloc = el('div', { className: 'resultat' }, el('strong', { textContent: '8compress ' + titre }), el('div', { className: 'barre' }, barre), etat);
  zone.prepend(bloc);
  const t0 = performance.now();
  try {
    const { blob, duree, ecartees } = await preparer(source, descSource, version, puce, p => {
      barre.style.width = Math.round(p * 100) + '%';
      const ecoule = (performance.now() - t0) / 1000;
      // Temps restant estimé d'après la vitesse depuis le début.
      const reste = p > 0.03 ? ecoule * (1 - p) / p : null;
      etat.textContent = Math.round(p * 100) + ' %' + (reste !== null ? ' · encore ' + sec(reste) : ' · estimation du temps…');
    });
    barre.style.width = '100%';
    const nom = `${base}-8c-${version.court}.mp4`;
    const fichier = new File([blob], nom, { type: 'video/mp4' });
    const desc = await decrire(fichier);
    const vitesse = descSource.duree ? descSource.duree / duree : 0;
    etat.replaceChildren(
      tableau([
        ['Poids', `${mo(blob.size)} (${ecart(blob.size, source.size)})`],
        ['Image', `${desc.largeur} × ${desc.hauteur} · ${desc.ips ? desc.ips.toFixed(0) : '?'} i/s`],
        ['Débit', `vidéo ${kbps(desc.debitVideo || 0)} · son ${desc.codecAudio ? kbps(desc.debitAudio || 0) : 'aucun'}`],
        ['Temps', `${sec(duree)} pour ${descSource.duree ? sec(descSource.duree) : '?'} de vidéo (${vitesse ? vitesse.toFixed(1).replace('.', ',') + '× plus vite que la lecture' : '?'})`],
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
    rapport('', `--- Préparation ${titre} ---`, `${mo(blob.size)} (${ecart(blob.size, source.size)}) en ${sec(duree)} (${vitesse.toFixed(2)}× temps réel) → ` + resume(desc) + (ecartees.length ? ' · ÉCARTÉ : ' + ecartees.join(', ') : ''));
  } catch (err) {
    etat.replaceChildren(el('p', { className: 'erreur', textContent: 'Échec : ' + err.message }));
    rapport('', `--- Préparation ${titre} ---`, `ÉCHEC après ${sec((performance.now() - t0) / 1000)} : ${err.message}`);
  }
  await garderEcranAllume(false);
  document.querySelectorAll('.preparer').forEach(b => b.disabled = false);
  enCours = false;
}
$('#prepNormal').addEventListener('click', () => lancer('normal'));
$('#prepHD').addEventListener('click', () => lancer('hd'));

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
        // Fichier identique octet pour octet : aucune perte, inutile de mesurer.
        // Sinon, pour chaque instant, on compare aussi l'image juste avant et juste après
        // et on garde la meilleure : un décalage de quelques millisecondes ne doit pas fausser la note.
        let ims, scores;
        if (identique || h === hO) { ims = refs; scores = refs.map(() => 99); }
        else {
          const pas = 1 / Math.max(24, dO.ips || 30);
          const autour = instants.flatMap(t => [Math.max(0, t - pas), t, t + pas]);
          const voisines = await images(f, autour, L, H);
          ims = []; scores = [];
          instants.forEach((t, k) => {
            let meilleur = null, img = null;
            for (const im of voisines.slice(3 * k, 3 * k + 3)) {
              if (!im || !refs[k]) continue;
              const p = psnr(refs[k], im);
              if (meilleur === null || p > meilleur) { meilleur = p; img = im; }
            }
            ims.push(img);
            if (meilleur !== null) scores.push(meilleur);
          });
        }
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

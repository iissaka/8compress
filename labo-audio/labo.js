// Labo audio 8compress : compresse un audio lourd (prêche, conférence, musique, voix off) dans le navigateur.
// Lecture par morceaux (pas tout le fichier en mémoire), encodage MP3 / AAC / Opus / FLAC.
import {
  Input, Output, Conversion, BlobSource, BufferTarget, ALL_FORMATS, canEncodeAudio,
  Mp3OutputFormat, Mp4OutputFormat, OggOutputFormat, FlacOutputFormat,
} from '../vendor/mediabunny-1.66.5.min.mjs';

const $ = s => document.querySelector(s);
const lignesRapport = [];
function rapport(...l) {
  lignesRapport.push(...l);
  const z = $('#rapport');
  z.value = lignesRapport.join('\n');
  // La case s'agrandit pour tout montrer (sur iPhone, on ne voit pas qu'on peut défiler dedans).
  z.style.height = 'auto';
  z.style.height = (z.scrollHeight + 4) + 'px';
}

const mo = o => o >= 1048576 ? (o / 1048576).toFixed(1).replace('.', ',') + ' Mo' : Math.round(o / 1024) + ' Ko';
const kbps = b => Math.round(b / 1000) + ' kbit/s';
const sec = s => s < 60 ? s.toFixed(1).replace('.', ',') + ' s'
  : s < 3600 ? Math.floor(s / 60) + ' min ' + Math.round(s % 60) + ' s'
  : Math.floor(s / 3600) + ' h ' + Math.round((s % 3600) / 60) + ' min';
const ecart = (n, ref) => { const p = Math.round((n / ref - 1) * 100); return (p <= 0 ? '−' + -p : '+' + p) + ' %'; };
function el(tag, props = {}, ...enfants) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const c of enfants) if (c != null) e.append(c);
  return e;
}
const tableau = lignes => el('table', {}, ...lignes.map(([k, v]) => el('tr', {}, el('th', { textContent: k }), el('td', { textContent: v }))));

// ---------- Encodeurs : ceux du navigateur, sinon nos modules (WebAssembly) ----------
const MODULES = {
  mp3: () => import('../vendor/mediabunny-mp3-encoder-1.66.5.min.mjs').then(m => m.registerMp3Encoder()),
  aac: () => import('../vendor/mediabunny-aac-encoder-1.66.5.min.mjs').then(m => m.registerAacEncoder()),
  flac: () => import('../vendor/mediabunny-flac-encoder-1.66.5.min.mjs').then(m => m.registerFlacEncoder()),
};
const origineEncodeur = {};
async function assurerEncodeur(codec, config) {
  if (origineEncodeur[codec]) return origineEncodeur[codec];
  let natif = false;
  try { natif = await canEncodeAudio(codec, config); } catch (e) { /* non */ }
  if (natif) return (origineEncodeur[codec] = 'navigateur');
  if (!MODULES[codec]) return (origineEncodeur[codec] = 'indisponible');
  await MODULES[codec]();
  return (origineEncodeur[codec] = 'module 8compress');
}

// ---------- Appareil ----------
const VERSION_LABO = '2026-12-11 · enregistrement v2';
rapport('=== Labo audio 8compress ===', 'Version du labo : ' + VERSION_LABO, 'Date : ' + new Date().toISOString(), 'Appareil : ' + navigator.userAgent,
  'Cœurs : ' + (navigator.hardwareConcurrency || '?') + ' · Mémoire : ' + (navigator.deviceMemory ? navigator.deviceMemory + ' Go' : '?')
  + ' · WebCodecs audio : ' + (typeof AudioEncoder === 'function' ? 'oui' : 'NON'));
(async () => {
  const l = [];
  for (const c of ['mp3', 'aac', 'opus', 'flac']) {
    try { l.push(c + (await canEncodeAudio(c, { numberOfChannels: 2, sampleRate: 48000, bitrate: 128000 }) ? ' oui' : ' non')); }
    catch (e) { l.push(c + ' erreur'); }
  }
  rapport('Encodage natif du navigateur : ' + l.join(' · '));
})();

// ---------- Description ----------
async function decrire(fichier) {
  const input = new Input({ source: new BlobSource(fichier), formats: ALL_FORMATS });
  const d = { nom: fichier.name, taille: fichier.size };
  try {
    d.format = (await input.getFormat()).name;
    d.duree = await input.computeDuration();
    d.video = !!(await input.getPrimaryVideoTrack());
    const a = await input.getPrimaryAudioTrack();
    d.pisteAudio = !!a;
    if (a) {
      d.codec = await a.getCodec();
      d.frequence = await a.getSampleRate();
      d.canaux = await a.getNumberOfChannels();
      d.lisible = await a.canDecode();
      d.debit = (await a.computePacketStats(500)).averageBitrate;
    }
  } finally {
    if (input.dispose) input.dispose();
  }
  return d;
}
const lignesDescription = d => [
  ['Fichier', d.nom], ['Poids', mo(d.taille)], ['Format', (d.format || '?') + (d.video ? ' (vidéo : on garde le son)' : '')],
  ['Durée', d.duree ? sec(d.duree) : '?'],
  ['Son', d.codec ? `${d.codec} · ${d.frequence} Hz · ${d.canaux === 1 ? 'mono' : d.canaux === 2 ? 'stéréo' : d.canaux + ' canaux'} · ${d.debit ? kbps(d.debit) : '?'}` : 'AUCUN SON'],
];
const resume = d => `${d.nom} : ${mo(d.taille)}, ${d.format || '?'}${d.video ? ' (vidéo)' : ''}, ${d.codec || 'PAS DE SON'} ${d.frequence || '?'} Hz ${d.canaux || '?'} canal(aux) ${d.debit ? kbps(d.debit) : '?'}, ${d.duree ? sec(d.duree) : '?'}`;

// Toute erreur imprévue est notée dans le rapport (sinon rien ne s'affiche sur le téléphone).
window.addEventListener('error', e => rapport('ERREUR page : ' + (e.message || e)));
window.addEventListener('unhandledrejection', e => rapport('ERREUR page : ' + (e.reason && e.reason.message || e.reason)));

const LIMITE_LECTURE = 30; // secondes
let source = null, descSource = null, numeroChoix = 0;
$('#audio').addEventListener('cancel', () => rapport('', 'Choix de fichier annulé (aucun fichier reçu).'));
$('#audio').addEventListener('change', e => chargerSource(e.target.files[0] || null));

// Lit un audio (fichier choisi ou enregistrement) et ouvre l'étape « Préparer » s'il est lisible.
// Pour un enregistrement, le bouton « Garder l'enregistrement » reste affiché quoi qu'il arrive.
async function chargerSource(fichier, enregistrement = false) {
  const numero = ++numeroChoix;
  source = fichier;
  descSource = null;
  const zone = $('#infoSource');
  const extras = enregistrement && fichier ? [boutonGarder(fichier)] : [];
  const remplir = (...n) => zone.replaceChildren(...n, ...extras);
  remplir();
  $('#resultats').replaceChildren();
  $('#etapePreparer').hidden = true;
  if (!source) {
    zone.append(el('p', { className: 'erreur', textContent: 'Aucun fichier reçu. Réessayez en choisissant le fichier dans « Fichiers » ou « Audio ».' }));
    rapport('', 'Aucun fichier reçu après le choix.');
    return;
  }
  const recu = `${source.name || '(sans nom)'} · ${mo(source.size)} · type « ${source.type || 'inconnu'} »`;
  rapport('', 'Fichier reçu : ' + recu);
  zone.append(el('p', { className: 'petit', textContent: 'Reçu : ' + recu }));
  if (!source.size) {
    zone.append(el('p', { className: 'erreur', textContent: 'Le fichier est vide (0 octet). Si l\'enregistrement vient de se terminer, attendez quelques secondes et choisissez-le à nouveau.' }));
    rapport('Fichier vide (0 octet).');
    return;
  }
  const lecture = el('p', { className: 'petit', textContent: 'Lecture…' });
  zone.append(lecture);
  const t0 = performance.now();
  try {
    let minuteur;
    const delai = new Promise((_, rejeter) => {
      minuteur = setTimeout(() => rejeter(new Error(`la lecture dépasse ${LIMITE_LECTURE} s (format peut-être non pris en charge)`)), LIMITE_LECTURE * 1000);
    });
    const d = await Promise.race([decrire(source), delai]).finally(() => clearTimeout(minuteur));
    if (numero !== numeroChoix) return; // un autre fichier a été choisi entre-temps
    descSource = d;
    rapport('Lecture en ' + sec((performance.now() - t0) / 1000));
    remplir(tableau(lignesDescription(descSource)));
    rapport('', '--- Audio choisi ---', resume(descSource));
    if (!descSource.codec) {
      zone.append(el('p', { className: 'erreur', textContent: descSource.pisteAudio ? 'Le son de ce fichier est dans un format non pris en charge (par exemple AMR, des vieux enregistreurs). Réglez l’enregistreur sur M4A ou MP3.' : 'Ce fichier ne contient pas de son.' }));
      rapport(descSource.pisteAudio ? 'Son dans un format inconnu (codec non reconnu).' : 'Aucune piste son.');
      return;
    }
    if (descSource.lisible === false) {
      zone.append(el('p', { className: 'erreur', textContent: `Ce navigateur ne sait pas lire ce son (${descSource.codec}).` }));
      rapport('ATTENTION : son non lisible ici (' + descSource.codec + ')');
      return;
    }
    $('#etapePreparer').hidden = false;
    majChoix(true);
  } catch (err) {
    if (numero !== numeroChoix) return;
    descSource = null;
    lecture.replaceWith(el('p', { className: 'erreur', textContent: 'Fichier illisible : ' + err.message }));
    rapport('Fichier illisible : ' + err.message);
  }
}

// ---------- Enregistrer directement depuis la page ----------
// Le son est gardé en bonne qualité (Opus ou AAC à 128 kbit/s selon le téléphone),
// puis devient l'audio choisi : on le prépare ensuite comme un fichier.
const TYPES_ENREG = ['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'];
const horloge = s => {
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};
const erreurZone = texte => $('#infoSource').replaceChildren(el('p', { className: 'erreur', textContent: texte }));
let enreg = null;

function boutonGarder(fichier) {
  const b = el('button', { className: 'second', textContent: 'Garder l’enregistrement (' + mo(fichier.size) + ')' });
  b.addEventListener('click', () => {
    const a = el('a', { href: URL.createObjectURL(fichier), download: fichier.name });
    document.body.append(a); a.click(); a.remove();
  });
  return el('div', { className: 'rangee' }, b);
}

function afficherEnregistrement(actif) {
  $('#enregistrer').hidden = actif;
  $('#enregistrer').disabled = false;
  for (const s of ['#arreter', '#chrono', '#niveau', '#conseilEnreg']) $(s).hidden = !actif;
  $('#audio').disabled = actif;
  $('#chrono').textContent = '0:00';
  $('#niveau i').style.width = '0';
}

$('#enregistrer').addEventListener('click', async () => {
  if (enreg) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder !== 'function') {
    erreurZone('Ce navigateur ne permet pas d’enregistrer ici. Utilisez l’enregistreur du téléphone, puis choisissez le fichier ci-dessous.');
    rapport('', 'Enregistrement impossible : micro ou MediaRecorder absent.');
    return;
  }
  $('#enregistrer').disabled = true;
  rapport('', '--- Enregistrement ---', 'Appui sur Enregistrer : demande du micro…');
  $('#infoSource').replaceChildren(el('p', { className: 'petit', textContent: 'Demande du micro… Si le téléphone pose la question, appuyez sur « Autoriser ».' }));
  let flux;
  try {
    // Son brut, sans traitement du téléphone (pas de réduction de bruit qui abîme la voix ou la musique).
    const demande = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    let minuteur, abandon = false;
    const delai = new Promise((_, rejeter) => { minuteur = setTimeout(() => { abandon = true; rejeter(Object.assign(new Error('pas de réponse du micro après 20 s'), { name: 'Delai' })); }, 20_000); });
    // Si le micro répond trop tard, on le referme aussitôt.
    demande.then(f => { if (abandon) f.getTracks().forEach(t => t.stop()); }, () => {});
    flux = await Promise.race([demande, delai]).finally(() => clearTimeout(minuteur));
    $('#infoSource').replaceChildren();
    rapport('Micro accordé.');
  } catch (err) {
    $('#enregistrer').disabled = false;
    const iphone = /iPhone|iPad|iPod/.test(navigator.userAgent);
    const texte = err.name === 'NotAllowedError' || err.name === 'SecurityError'
      ? (iphone
        ? 'Le micro est refusé. Sur iPhone : Réglages → ' + (/CriOS/.test(navigator.userAgent) ? 'Chrome' : 'Safari') + ' → Micro : autorisez-le, puis rechargez cette page et réessayez.'
        : 'Le micro est refusé. Autorisez le micro pour ce site (cadenas ou ⓘ à côté de l’adresse → Autorisations → Micro), puis réessayez.')
      : err.name === 'Delai' ? 'Le téléphone ne répond pas pour le micro. ' + (iphone ? 'Vérifiez Réglages → ' + (/CriOS/.test(navigator.userAgent) ? 'Chrome' : 'Safari') + ' → Micro, ' : 'Vérifiez l’autorisation du micro, ') + 'puis rechargez la page et réessayez.'
      : err.name === 'NotFoundError' ? 'Aucun micro trouvé sur cet appareil.'
      : err.name === 'NotReadableError' ? 'Le micro est déjà utilisé par une autre application (appel, enregistreur…). Fermez-la puis réessayez.'
      : 'Micro indisponible : ' + err.message;
    erreurZone(texte);
    rapport('Micro refusé ou indisponible : ' + err.name + ' ' + err.message);
    return;
  }
  const type = TYPES_ENREG.find(t => MediaRecorder.isTypeSupported(t)) || '';
  let recorder;
  try {
    recorder = new MediaRecorder(flux, type ? { mimeType: type, audioBitsPerSecond: 128_000 } : { audioBitsPerSecond: 128_000 });
  } catch (err) {
    flux.getTracks().forEach(t => t.stop());
    $('#enregistrer').disabled = false;
    erreurZone('Enregistrement impossible : ' + err.message);
    rapport('MediaRecorder impossible : ' + err.message);
    return;
  }
  const morceaux = [];
  recorder.ondataavailable = e => { if (e.data && e.data.size) morceaux.push(e.data); };
  recorder.onerror = e => { rapport('ERREUR enregistrement : ' + (e.error && (e.error.message || e.error.name) || 'inconnue')); arreter('erreur'); };
  const piste = flux.getAudioTracks()[0];
  piste.addEventListener('ended', () => arreter('micro coupé par le téléphone'));
  enreg = { recorder, flux, morceaux, debut: Date.now(), type };

  // Niveau du micro : montre que le son arrive.
  try {
    const ctx = new AudioContext();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const analyse = ctx.createAnalyser();
    analyse.fftSize = 1024;
    ctx.createMediaStreamSource(flux).connect(analyse);
    const tab = new Float32Array(analyse.fftSize);
    const e = enreg;
    e.contexte = ctx;
    const boucle = () => {
      if (enreg !== e) return;
      analyse.getFloatTimeDomainData(tab);
      let crete = 0;
      for (const v of tab) { const a = v < 0 ? -v : v; if (a > crete) crete = a; }
      $('#niveau i').style.width = Math.min(100, Math.round(Math.sqrt(crete) * 110)) + '%';
      e.image = requestAnimationFrame(boucle);
    };
    boucle();
  } catch (err) { /* pas d'indicateur de niveau */ }

  try {
    recorder.start(1000); // un morceau par seconde : un arrêt brutal garde ce qui précède
  } catch (err) {
    flux.getTracks().forEach(t => t.stop());
    enreg = null;
    $('#enregistrer').disabled = false;
    erreurZone('Enregistrement impossible : ' + err.message);
    rapport('Démarrage impossible : ' + err.name + ' ' + err.message);
    return;
  }
  enreg.minuterie = setInterval(() => { if (enreg) $('#chrono').textContent = horloge((Date.now() - enreg.debut) / 1000); }, 500);
  source = null; descSource = null; numeroChoix++;
  $('#infoSource').replaceChildren();
  $('#resultats').replaceChildren();
  $('#etapePreparer').hidden = true;
  afficherEnregistrement(true);
  const r = piste.getSettings ? piste.getSettings() : {};
  rapport(`Enregistrement démarré · micro : ${piste.label || '?'} · ${r.sampleRate || '?'} Hz · ${r.channelCount || '?'} canal(aux) · format ${recorder.mimeType || type || 'par défaut'}`);
  await garderEcranAllume(true);
});

$('#arreter').addEventListener('click', () => arreter('bouton Arrêter'));

async function arreter(raison) {
  const e = enreg;
  if (!e || e.arret) return;
  e.arret = true;
  $('#arreter').disabled = true;
  const fini = new Promise(r => e.recorder.addEventListener('stop', r, { once: true }));
  try { if (e.recorder.state !== 'inactive') e.recorder.stop(); } catch (err) { /* déjà arrêté */ }
  await Promise.race([fini, new Promise(r => setTimeout(r, 3000))]);
  e.flux.getTracks().forEach(t => t.stop());
  clearInterval(e.minuterie);
  cancelAnimationFrame(e.image);
  try { if (e.contexte) e.contexte.close(); } catch (err) { /* rien */ }
  enreg = null;
  afficherEnregistrement(false);
  $('#arreter').disabled = false;
  await garderEcranAllume(false);
  const duree = (Date.now() - e.debut) / 1000;
  const type = (e.recorder.mimeType || e.type || 'audio/webm').split(';')[0];
  const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
  const d = new Date(), z = n => String(n).padStart(2, '0');
  const nom = `enregistrement-${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}-${z(d.getHours())}h${z(d.getMinutes())}.${ext}`;
  const fichier = new File(e.morceaux, nom, { type });
  rapport(`Arrêt (${raison}) après ${sec(duree)} · ${mo(fichier.size)} en ${e.morceaux.length} morceau(x) · format ${type}`);
  if (!fichier.size) {
    erreurZone('Rien n’a été enregistré. Vérifiez que le micro fonctionne, puis réessayez.');
    return;
  }
  await chargerSource(fichier, true);
}

// Page cachée (autre application, écran verrouillé) : noté, car l'enregistrement peut s'arrêter.
document.addEventListener('visibilitychange', () => {
  if (!enreg) return;
  const t = horloge((Date.now() - enreg.debut) / 1000);
  if (document.hidden) rapport(`Page cachée pendant l’enregistrement (à ${t}).`);
  else { rapport(`Page de retour (à ${t}).`); garderEcranAllume(true); }
});
window.addEventListener('beforeunload', e => { if (enreg) { e.preventDefault(); e.returnValue = ''; } });

// ---------- Réglages ----------
// Débits visés selon le choix et le format (bit/s).
const DEBITS = {
  voix:    { mp3: 48_000,  aac: 48_000,  opus: 32_000 },
  musique: { mp3: 128_000, aac: 128_000, opus: 96_000 },
  studio:  { mp3: 320_000, aac: 256_000, opus: 192_000 },
};
const NOMS = { voix: 'Voix', musique: 'Musique', studio: 'Studio', sansperte: 'Studio sans perte' };
const SORTIES = {
  mp3:  { ext: 'mp3',  type: 'audio/mpeg', format: () => new Mp3OutputFormat() },
  aac:  { ext: 'm4a',  type: 'audio/mp4',  format: () => new Mp4OutputFormat({ fastStart: 'in-memory' }) },
  opus: { ext: 'ogg',  type: 'audio/ogg',  format: () => new OggOutputFormat() },
  flac: { ext: 'flac', type: 'audio/flac', format: () => new FlacOutputFormat() },
};
function reglages(desc, mode, format) {
  if (mode === 'sansperte') {
    return { codec: 'flac', audio: { codec: 'flac', numberOfChannels: desc.canaux, sampleRate: desc.frequence, forceTranscode: true } };
  }
  const codec = format;
  const canaux = mode === 'voix' ? 1 : Math.min(2, desc.canaux || 2);
  // Voix : 24 kHz suffit largement pour la parole (sauf Opus, toujours en 48 kHz).
  let frequence = codec === 'opus' ? 48000
    : mode === 'voix' ? 24000
    : [44100, 48000].includes(desc.frequence) ? desc.frequence : 48000;
  return { codec, audio: { codec, bitrate: DEBITS[mode][codec], numberOfChannels: canaux, sampleRate: frequence, forceTranscode: true } };
}

// ---------- Préparer ----------
let verrouEcran = null;
async function garderEcranAllume(oui) {
  try {
    if (oui && verrouEcran && !verrouEcran.released) return;
    if (oui && navigator.wakeLock) verrouEcran = await navigator.wakeLock.request('screen');
    else if (!oui && verrouEcran) { await verrouEcran.release(); verrouEcran = null; }
  } catch (e) { /* non disponible */ }
}

async function preparer(fichier, desc, mode, format, progres) {
  const { codec, audio } = reglages(desc, mode, format);
  const encodeur = await assurerEncodeur(codec, { numberOfChannels: audio.numberOfChannels, sampleRate: audio.sampleRate, bitrate: audio.bitrate });
  if (encodeur === 'indisponible') throw new Error(`ce navigateur ne sait pas produire du ${codec}`);
  const input = new Input({ source: new BlobSource(fichier), formats: ALL_FORMATS });
  const output = new Output({ format: SORTIES[codec].format(), target: new BufferTarget() });
  try {
    const conv = await Conversion.init({ input, output, video: { discard: true }, audio });
    const ecartees = conv.discardedTracks.filter(t => t.track.type === 'audio').map(t => t.reason);
    if (ecartees.length || !conv.isValid) throw new Error('conversion impossible : ' + (ecartees.join(', ') || 'raison inconnue'));
    conv.onProgress = p => progres(p);
    const t0 = performance.now();
    await conv.execute();
    const duree = (performance.now() - t0) / 1000;
    return { blob: new Blob([output.target.buffer], { type: SORTIES[codec].type }), duree, codec, audio, encodeur };
  } finally {
    if (input.dispose) input.dispose();
  }
}

let enCours = false;
$('#preparer').addEventListener('click', async () => {
  if (!source || !descSource || enCours) return;
  enCours = true;
  $('#preparer').disabled = true;
  await garderEcranAllume(true);
  const mode = document.querySelector('input[name=mode]:checked').value;
  const format = $('#format').value;
  const titre = NOMS[mode] + (mode === 'sansperte' ? ' · FLAC' : ' · ' + format.toUpperCase());
  const barre = el('i');
  const etat = el('div', { className: 'petit', textContent: 'Démarrage…' });
  const bloc = el('div', { className: 'resultat' }, el('strong', { textContent: '8compress ' + titre }), el('div', { className: 'barre' }, barre), etat);
  $('#resultats').prepend(bloc);
  const t0 = performance.now();
  try {
    let dernierAffichage = 0;
    const r = await preparer(source, descSource, mode, format, p => {
      // Appelé des milliers de fois : n'afficher que 4 fois par seconde (sinon très lent sur un petit téléphone).
      const maintenant = performance.now();
      if (maintenant - dernierAffichage < 250) return;
      dernierAffichage = maintenant;
      barre.style.width = Math.round(p * 100) + '%';
      const ecoule = (performance.now() - t0) / 1000;
      const reste = p > 0.03 ? ecoule * (1 - p) / p : null;
      etat.textContent = Math.round(p * 100) + ' %' + (reste !== null ? ' · encore ' + sec(reste) : ' · estimation du temps…');
    });
    barre.style.width = '100%';
    const base = source.name.replace(/\.[^.]+$/, '');
    const nom = `${base}-8c-${mode}.${SORTIES[r.codec].ext}`;
    const fichier = new File([r.blob], nom, { type: SORTIES[r.codec].type });
    const vitesse = descSource.duree ? descSource.duree / r.duree : 0;
    const plusLourd = r.blob.size >= source.size;
    etat.replaceChildren(tableau([
      ['Poids', `${mo(r.blob.size)} (${ecart(r.blob.size, source.size)})`],
      ['Son', `${r.codec} · ${r.audio.sampleRate} Hz · ${r.audio.numberOfChannels === 1 ? 'mono' : 'stéréo'}${r.audio.bitrate ? ' · ' + kbps(r.audio.bitrate) : ' · sans perte'}`],
      ['Temps', `${sec(r.duree)} pour ${sec(descSource.duree || 0)} d'audio (${vitesse.toFixed(0)}× plus vite que l'écoute)`],
      ['Encodeur', r.encodeur],
    ]));
    if (plusLourd) etat.append(el('p', { className: 'erreur', textContent: 'Pas plus léger que l\'original : gardez l\'original (il est déjà compressé).' }));
    const lecteur = el('audio', { controls: true, preload: 'metadata', src: URL.createObjectURL(r.blob) });
    const envoyer = el('button', { className: 'vert', textContent: 'Envoyer (WhatsApp…)' });
    envoyer.addEventListener('click', async () => {
      try {
        if (navigator.canShare && navigator.canShare({ files: [fichier] })) await navigator.share({ files: [fichier] });
        else alert('Partage non disponible ici : utilisez « Télécharger ».');
      } catch (err) { if (err.name !== 'AbortError') alert('Partage impossible : ' + err.message); }
    });
    const telecharger = el('button', { className: 'second', textContent: 'Télécharger' });
    telecharger.addEventListener('click', () => {
      const a = el('a', { href: URL.createObjectURL(r.blob), download: nom });
      document.body.append(a); a.click(); a.remove();
    });
    bloc.append(lecteur, el('div', { className: 'rangee' }, envoyer, telecharger));
    rapport('', `--- Préparation ${titre} ---`,
      `${mo(r.blob.size)} (${ecart(r.blob.size, source.size)}) en ${sec(r.duree)} (${vitesse.toFixed(1)}× temps réel) · ${r.codec} ${r.audio.sampleRate} Hz ${r.audio.numberOfChannels} canal(aux) ${r.audio.bitrate ? kbps(r.audio.bitrate) : 'sans perte'} · encodeur ${r.encodeur}${plusLourd ? ' · PAS PLUS LÉGER' : ''}`);
  } catch (err) {
    etat.replaceChildren(el('p', { className: 'erreur', textContent: 'Échec : ' + err.message }));
    rapport('', `--- Préparation ${titre} ---`, `ÉCHEC après ${sec((performance.now() - t0) / 1000)} : ${err.message}`);
  }
  await garderEcranAllume(false);
  $('#preparer').disabled = false;
  enCours = false;
});

// ---------- Choix possibles selon l'audio ----------
// Règle 8compress : le résultat doit être plus léger. Un choix qui alourdirait l'audio est grisé.
// Le sans perte (FLAC) n'a de sens que pour un audio non compressé (WAV, AIFF) ou déjà en FLAC/ALAC.
const sansPerteSource = codec => /^(pcm|flac|alac)/i.test(codec || '');
function raisonGrise(mode, format) {
  const d = descSource;
  if (!d) return null;
  if (mode === 'sansperte') return sansPerteSource(d.codec) ? null : 'Votre audio est déjà compressé : le sans perte le rendrait plus lourd.';
  if (sansPerteSource(d.codec) || !d.debit) return null;
  const cible = DEBITS[mode][format];
  return cible >= d.debit * 0.95 ? `Votre audio est déjà à ${kbps(d.debit)} : ce choix le rendrait plus lourd.` : null;
}
function majChoix(nouvelAudio = false) {
  const format = $('#format').value;
  let premierPossible = null;
  for (const r of document.querySelectorAll('input[name=mode]')) {
    const raison = raisonGrise(r.value, format);
    const label = r.closest('label');
    r.disabled = !!raison;
    label.classList.toggle('grise', !!raison);
    let note = label.querySelector('.raison');
    if (raison) {
      if (!note) { note = el('span', { className: 'raison' }); label.querySelector('span').append(note); }
      note.textContent = raison;
    } else if (note) note.remove();
    if (!raison && !premierPossible) premierPossible = r;
  }
  const coche = document.querySelector('input[name=mode]:checked');
  // Nouvel audio : « Voix » cochée d'office (ou le premier choix possible).
  if (nouvelAudio || !coche || coche.disabled) { const voix = document.querySelector('input[name=mode][value=voix]'); (voix.disabled ? premierPossible : voix)?.click(); }
  const aucun = !premierPossible;
  if (aucun) document.querySelectorAll('input[name=mode]').forEach(r => { r.checked = false; });
  $('#preparer').disabled = aucun || enCours;
  let msg = $('#dejaLeger');
  if (aucun && !msg) { msg = el('p', { id: 'dejaLeger', className: 'erreur', textContent: 'Cet audio est déjà très léger : gardez l’original, il est prêt à envoyer.' }); $('#modes').after(msg); }
  else if (!aucun && msg) msg.remove();
  $('#format').disabled = (document.querySelector('input[name=mode]:checked') || {}).value === 'sansperte';
}
// Le format n'a pas de sens pour « sans perte » (toujours FLAC).
document.querySelectorAll('input[name=mode]').forEach(r => r.addEventListener('change', () => {
  $('#format').disabled = document.querySelector('input[name=mode]:checked').value === 'sansperte';
}));
$('#format').addEventListener('change', () => majChoix());

// ---------- Rapport : copier ou envoyer ----------
$('#copier').addEventListener('click', async () => {
  const z = $('#rapport');
  try { await navigator.clipboard.writeText(z.value); $('#copier').textContent = 'Copié ✓'; return; } catch (e) { /* plan B */ }
  try {
    z.focus(); z.select(); z.setSelectionRange(0, z.value.length);
    if (document.execCommand('copy')) { $('#copier').textContent = 'Copié ✓'; return; }
  } catch (e) { /* rien */ }
  $('#copier').textContent = 'Copie impossible : utilisez « Envoyer le rapport »';
});
$('#envoyerRapport').addEventListener('click', async () => {
  const texte = $('#rapport').value;
  try {
    if (navigator.share) { await navigator.share({ title: 'Rapport labo audio 8compress', text: texte }); return; }
  } catch (err) { if (err.name === 'AbortError') return; }
  // Sans partage : ouvrir WhatsApp avec le texte.
  location.href = 'https://wa.me/?text=' + encodeURIComponent(texte.slice(0, 6000));
});

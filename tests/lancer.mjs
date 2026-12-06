// Batterie de tests de 8compress : chaque fichier d'essai passe dans la vraie page, pour les 3 qualités.
// Vérifie que le résultat est (1) plus léger, (2) lisible, (3) fidèle à l'original (comparaison des pixels).
//
//   1. Servir le dossier :   python -m http.server 8080 --bind 127.0.0.1   (ou npx serve .)
//   2. Lancer :              node tests/lancer.mjs [adresse]      (par défaut http://127.0.0.1:8080/)
//
// Variable CHROME : chemin de Chrome / Edge / Chromium si non trouvé automatiquement.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ici = path.dirname(fileURLToPath(import.meta.url));
const ADRESSE = process.argv[2] || 'http://127.0.0.1:8080/';
const PORT = 9300 + Math.floor(Math.random() * 500);

// Écarts tolérés entre l'original et le résultat (pages rendues, valeurs de 0 à 255).
//   moyen : écart moyen par pixel (PDF) ; gros : part des blocs de 4×4 px qui changent beaucoup, en %
//   Photos : l'écart moyen doit rester proche de celui d'un JPEG ordinaire du même poids.
const SEUILS = {
  nette:     { moyen: 8,  gros: 2 },
  equilibre: { moyen: 11, gros: 4 },
  maximale:  { moyen: 14, gros: 6 },
};

const chrome = process.env.CHROME || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(p => fs.existsSync(p));
if (!chrome) { console.error('Chrome introuvable : définissez la variable CHROME.'); process.exit(2); }

const profil = fs.mkdtempSync(path.join(os.tmpdir(), '8compress-tests-'));
const navigateur = spawn(chrome, ['--headless=new', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profil, 'about:blank']);
let ws;
try {
  let cibles = null;
  for (let k = 0; k < 50 && !cibles; k++) {
    await new Promise(r => setTimeout(r, 200));
    try { cibles = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch (e) { /* pas encore prêt */ }
  }
  ws = new WebSocket(cibles.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const attente = {};
  ws.onmessage = e => { const m = JSON.parse(e.data); if (attente[m.id]) { attente[m.id](m); delete attente[m.id]; } };
  const envoyer = (method, params = {}) => new Promise(r => { const i = ++id; attente[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluer = async code => {
    const r = await envoyer('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception ? r.result.exceptionDetails.exception.description : r.result.exceptionDetails.text);
    return r.result.result.value;
  };

  await envoyer('Page.navigate', { url: ADRESSE + (ADRESSE.includes('?') ? '&' : '?') + 't=' + Date.now() });
  for (let k = 0; k < 50; k++) { await new Promise(r => setTimeout(r, 200)); if (await evaluer('!!(window.PDFLib && window.pdfjsLib && document.getElementById("fichier"))')) break; }

  // Fichiers de tests/fichiers, puis génération du corpus dans la page.
  const fixtures = {};
  for (const f of fs.readdirSync(path.join(ici, 'fichiers'))) fixtures[f] = fs.readFileSync(path.join(ici, 'fichiers', f)).toString('base64');
  await evaluer(`window.__fixtures = Object.fromEntries(Object.entries(${JSON.stringify(fixtures)}).map(([k, v]) => [k, Uint8Array.from(atob(v), c => c.charCodeAt(0))])); true`);
  await evaluer(fs.readFileSync(path.join(ici, 'corpus.js'), 'utf8') + '; true');
  const noms = await evaluer(`(async () => { window.__fichiers = await window.__corpus(); return window.__fichiers.map(f => f.nom); })()`);
  await evaluer(fs.readFileSync(path.join(ici, 'mesure.js'), 'utf8') + '; true');

  console.log(`8compress — ${noms.length} fichiers d'essai, 3 qualités chacun\n`);
  let echecs = 0;
  for (let i = 0; i < noms.length; i++) {
    const r = JSON.parse(await evaluer(`window.__tester(${i}, ${JSON.stringify(SEUILS)})`));
    const tete = `${r.ok ? 'OK   ' : 'ÉCHEC'} ${r.nom.padEnd(30)} ${ko(r.avant).padStart(9)}`;
    console.log(tete + '  ' + r.modes.map(m => `${m.libelle}: ${m.erreur ? m.erreur : ko(m.apres) + ` (−${m.reduction} %, écart ${m.moyen}${m.base ? ' / JPEG simple ' + m.base : ''}, gros ${m.gros} %)`}`).join(' | '));
    for (const p of r.problemes) console.log('        → ' + p);
    if (!r.ok) echecs++;
    if (process.env.SAUVER) { // SAUVER=dossier : enregistre les fichiers produits pour les regarder
      fs.mkdirSync(process.env.SAUVER, { recursive: true });
      for (const m of r.modes) {
        const b64 = await evaluer(`window.__sortie(${JSON.stringify(m.cle)})`);
        if (b64) fs.writeFileSync(path.join(process.env.SAUVER, r.nom.replace(/\.\w+$/, '') + '-' + m.cle + (r.nom.endsWith('.pdf') ? '.pdf' : '.jpg')), Buffer.from(b64, 'base64'));
      }
      const orig = await evaluer(`(() => { const u = window.__fichiers[${i}].octets; let s = ''; for (let k = 0; k < u.length; k += 32768) s += String.fromCharCode(...u.subarray(k, k + 32768)); return btoa(s); })()`);
      fs.writeFileSync(path.join(process.env.SAUVER, r.nom), Buffer.from(orig, 'base64'));
    }
  }
  console.log(`\n${noms.length - echecs} / ${noms.length} fichiers réussis.`);
  process.exitCode = echecs ? 1 : 0;
} finally {
  if (ws) ws.close();
  navigateur.kill();
  setTimeout(() => { try { fs.rmSync(profil, { recursive: true, force: true }); } catch (e) { /* profil encore verrouillé */ } }, 500);
}

function ko(o) { return o >= 1048576 ? (o / 1048576).toFixed(2) + ' Mo' : Math.round(o / 1024) + ' Ko'; }

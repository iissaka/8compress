// Fait passer un fichier d'essai dans la page, puis compare chaque résultat à l'original.
(() => {
  const captures = [];
  const creer = URL.createObjectURL;
  URL.createObjectURL = b => { captures.push(b); return creer(b); };
  HTMLAnchorElement.prototype.click = function () {}; // pas de vrai téléchargement
  window.open = () => null;

  const pause = ms => new Promise(r => setTimeout(r, ms));
  const $ = s => document.querySelector(s);

  async function rendrePdf(octets) {
    const pdf = await window.pdfjsLib.getDocument({ data: octets.slice(), isEvalSupported: false }).promise;
    const pages = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const v1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: 600 / v1.width });
      const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      pages.push(g.getImageData(0, 0, c.width, c.height));
    }
    return pages;
  }
  async function rendreImage(blob, l, h) {
    const bm = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    l = l || bm.width; h = h || bm.height;
    const c = document.createElement('canvas'); c.width = l; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, l, h);
    g.imageSmoothingQuality = 'high'; g.drawImage(bm, 0, 0, l, h); bm.close();
    return g.getImageData(0, 0, l, h);
  }
  // moyen : écart moyen par pixel. gros : part des blocs de 4×4 px dont la couleur moyenne change
  // beaucoup (> 48) : une zone repeinte (bande devenue noire…) est détectée, pas le crénelage des lettres.
  function ecart(a, b) {
    if (a.width !== b.width || a.height !== b.height) return { moyen: 255, gros: 100 };
    let somme = 0;
    for (let i = 0; i < a.data.length; i += 4) {
      somme += Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
    }
    const W = a.width, H = a.height;
    let blocs = 0, gros = 0;
    for (let by = 0; by + 4 <= H; by += 4) for (let bx = 0; bx + 4 <= W; bx += 4) {
      const da = [0, 0, 0], db = [0, 0, 0];
      for (let y = by; y < by + 4; y++) for (let x = bx; x < bx + 4; x++) {
        const i = (y * W + x) * 4;
        for (let c = 0; c < 3; c++) { da[c] += a.data[i + c]; db[c] += b.data[i + c]; }
      }
      blocs++;
      if (Math.max(...[0, 1, 2].map(c => Math.abs(da[c] - db[c]) / 16)) > 48) gros++;
    }
    return { moyen: somme / (a.data.length / 4), gros: 100 * gros / Math.max(1, blocs) };
  }

  window.__sortie = async cle => {
    const b = window.__sorties && window.__sorties[cle];
    if (!b) return '';
    const u = new Uint8Array(await b.arrayBuffer()); let s = '';
    for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
    return btoa(s);
  };

  window.__tester = async (i, seuils) => {
    const f = window.__fichiers[i];
    const fichier = new File([f.octets], f.nom, { type: f.type });
    window.__sorties = {};
    const res = { nom: f.nom, avant: fichier.size, modes: [], problemes: [], ok: true };
    const pb = t => { res.problemes.push(t); res.ok = false; };

    document.body.classList.remove('fini');
    $('#etat').classList.remove('alerte');
    const dt = new DataTransfer(); dt.items.add(fichier);
    const entree = $('#fichier'); entree.files = dt.files; entree.dispatchEvent(new Event('change'));
    for (let k = 0; k < 1800 && !document.body.classList.contains('fini') && !$('#etat').classList.contains('alerte'); k++) await pause(100);
    if (!document.body.classList.contains('fini')) {
      const message = $('#etat').textContent;
      // Fichier abîmé : un refus avec un message clair est la bonne réponse ; rester bloqué ne l'est pas.
      if (f.abime && $('#etat').classList.contains('alerte') && message) { res.problemes.push('refusé proprement : « ' + message + ' »'); return JSON.stringify(res); }
      pb('non traité : ' + (message || 'rien ne se passe (bloqué)'));
      return JSON.stringify(res);
    }

    const pdf = f.type === 'application/pdf';
    const reference = pdf ? await rendrePdf(f.octets).catch(() => null) : null;
    for (const cle of ['nette', 'equilibre', 'maximale']) {
      const radio = $('.modes input[value=' + cle + ']');
      const libelle = radio.closest('label').querySelector('.nom-mode').textContent;
      radio.checked = true; radio.dispatchEvent(new Event('change'));
      for (let k = 0; k < 1800; k++) { await pause(100); if (!$('#actions').classList.contains('hidden')) break; }
      captures.length = 0;
      $('#telecharger').click();
      for (let k = 0; k < 50 && !captures.length; k++) await pause(50);
      const sortie = captures.pop();
      window.__sorties = window.__sorties || {};
      window.__sorties[cle] = sortie;
      const m = { cle, libelle, apres: sortie ? sortie.size : 0, reduction: 0, moyen: '-', gros: '-' };
      res.modes.push(m);
      if (!sortie) { m.erreur = 'aucun fichier'; pb(libelle + ' : aucun fichier produit'); continue; }
      m.reduction = Math.round((1 - sortie.size / fichier.size) * 100);
      if (sortie.size >= fichier.size) {
        if (f.note) res.problemes.push(libelle + ' : pas plus léger (' + f.note + ')');
        else pb(libelle + ' : pas plus léger que l\'original');
      }
      try {
        let e;
        if (pdf) {
          const pages = await rendrePdf(new Uint8Array(await sortie.arrayBuffer()));
          if (!reference || pages.length !== reference.length) { pb(libelle + ' : nombre de pages différent'); continue; }
          e = { moyen: 0, gros: 0 };
          pages.forEach((p, k) => { const x = ecart(reference[k], p); e.moyen = Math.max(e.moyen, x.moyen); e.gros = Math.max(e.gros, x.gros); });
        } else {
          // Photo : comparée à un JPEG ordinaire du même poids (même dimensions, qualité ajustée).
          // L'app doit faire au moins aussi bien : la perte due au poids demandé n'est pas comptée contre elle.
          const apres = await rendreImage(sortie);
          const ref = await rendreImage(fichier, apres.width, apres.height);
          e = ecart(ref, apres);
          const c = document.createElement('canvas'); c.width = ref.width; c.height = ref.height;
          c.getContext('2d').putImageData(ref, 0, 0);
          let bas = 0.05, haut = 0.98, simple = null;
          for (let k = 0; k < 7; k++) {
            const q = (bas + haut) / 2;
            const b = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
            if (b.size <= sortie.size) { simple = b; bas = q; } else haut = q;
          }
          const base = simple ? ecart(ref, await rendreImage(simple, ref.width, ref.height)).moyen : 255;
          m.base = base.toFixed(1);
          // Marge pour la netteté renforcée (voulue) : HD accentue le plus, Économie max le moins.
          const limite = base * 1.15 + 1 + { nette: 2.5, equilibre: 1.25, maximale: 0.9 }[cle];
          if (e.moyen > limite) pb(`${libelle} : moins fidèle qu'un JPEG ordinaire du même poids (écart ${e.moyen.toFixed(1)} > ${limite.toFixed(1)})`);
          if (e.gros > seuils[cle].gros) pb(`${libelle} : zones très modifiées (${e.gros.toFixed(1)} % > ${seuils[cle].gros} %)`);
          m.moyen = e.moyen.toFixed(1); m.gros = e.gros.toFixed(1);
          continue;
        }
        m.moyen = e.moyen.toFixed(1); m.gros = e.gros.toFixed(1);
        const s = seuils[cle];
        if (e.moyen > s.moyen) pb(`${libelle} : trop différent de l'original (écart moyen ${m.moyen} > ${s.moyen})`);
        if (e.gros > s.gros) pb(`${libelle} : zones très modifiées (${m.gros} % des blocs > ${s.gros} %)`);
      } catch (err) {
        m.erreur = 'illisible'; pb(libelle + ' : résultat illisible (' + err.message + ')');
      }
    }
    return JSON.stringify(res);
  };
})();

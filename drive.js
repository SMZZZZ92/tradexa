/* drive.js — le bouton officiel « Enregistrer dans Drive » de Google, dans un cadre de Tradexa (en-ligne/apres/55-drive.js). J15.
   Écrire dans le Drive de quelqu'un depuis une page demande d'habitude un client OAuth déclaré chez Google. Ce bouton-là, non : la personne se connecte chez
   Google, dans une fenêtre de Google, et c'est lui qui range le fichier. Tradexa ne voit ni son compte, ni son Drive.
   Le bouton ne sait lire qu'une adresse du site, et la sauvegarde n'en a pas : ce cadre la tient en mémoire, le service worker (sw.js, « envoi/ ») lui en demande
   les morceaux. Fermer la fenêtre de Tradexa retire le cadre : il n'en reste rien.
   Ce cadre n'isole pas : il a la même origine que Tradexa, le script de Google pourrait donc techniquement lire les données du site. N'y charger aucun autre script. */
(() => {
  'use strict';
  const maison = window.parent, SITE = location.origin;
  if (maison === window) return location.replace('./'); // ouvert seul, ce cadre ne sert à rien
  const dire = m => maison.postMessage({ type: 'tradexa:drive', ...m }, SITE);
  let fichier = null, google = false, hauteur = 0; // google : c'est lui qui lit, et plus notre essai

  /* ---------- Les morceaux du fichier ---------- */
  function relais(e) {
    const [port] = e.ports; if (e.data?.type !== 'tradexa:envoi' || !port) return;
    const n = fichier ? fichier.size : 0, m = /^bytes=(\d+)-(\d*)$/.exec(e.data.plage), a = m ? +m[1] : 0, b = Math.min(m?.[2] ? +m[2] : n, n - 1);
    if (a > b) return port.postMessage(null);
    port.postMessage({ blob: fichier.slice(a, b + 1), plage: m && `bytes ${a}-${b}/${n}` });
    if (google) dire({ etape: 'lecture', part: (b + 1) / n });
  }

  /* ---------- Le bouton ---------- */
  const avant = (ms, p) => Promise.race([p, new Promise((_, ko) => setTimeout(() => ko(new Error('trop long')), ms))]);
  /** Le service worker sert-il bien le fichier ? Il manque en navigation privée, ou si le navigateur l'a refusé. */
  async function essayer(adresse) {
    const s = navigator.serviceWorker;
    s.addEventListener('message', relais); s.startMessages();
    const inscription = await s.register('sw.js', { scope: './', updateViaCache: 'none' });
    if (!s.controller) await new Promise(ok => s.addEventListener('controllerchange', ok, { once: true }));
    for (let n = 0; n < 15; n++) {
      const r = await fetch(adresse, { headers: { Range: 'bytes=0-1' } });
      if (r.status === 206 && (await r.arrayBuffer()).byteLength === 2) return;
      if (!n) inscription.update().catch(() => {}); // juste après une mise à jour du site, l'ancien relais tient encore la page
      await new Promise(ok => setTimeout(ok, 700));
    }
    throw new Error('relais absent');
  }
  const charger = src => new Promise((ok, ko) => {
    const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => ko(new Error('Google injoignable')); document.head.append(s);
  });
  /** Les cadres de Google qui se voient : il garde hors de la page, ou cachés, ceux qui ne sont pas prêts. */
  const visibles = () => [...document.querySelectorAll('iframe')].filter(f => getComputedStyle(f).visibility === 'visible').map(f => f.getBoundingClientRect()).filter(r => r.width > 8 && r.height > 8 && r.left >= 0 && r.top >= 0);
  async function poser({ blob, nom, langue }) {
    fichier = blob;
    const adresse = new URL('envoi/' + nom, location.href).pathname;
    await avant(12000, essayer(adresse));
    window.___gcfg = { parsetags: 'explicit', lang: langue };
    await avant(12000, charger('https://apis.google.com/js/platform.js'));
    window.gapi.savetodrive.render('bouton', { src: adresse, filename: nom, sitename: 'Tradexa' });
    await avant(12000, new Promise(ok => { const voir = () => (visibles().length ? ok() : setTimeout(voir, 100)); voir(); }));
    google = true; dire({ etape: 'bouton' });
  }

  /* ---------- Avec Tradexa ---------- */
  // La bulle de Google (avancement, compte) s'ouvre à côté de son bouton, ou dessous s'il manque de place : le cadre grandit avec.
  new MutationObserver(() => {
    const h = Math.ceil(Math.max(0, ...visibles().map(r => r.bottom))) + 6;
    if (h !== hauteur) dire({ etape: 'hauteur', px: hauteur = h });
  }).observe(document.body, { childList: true, subtree: true, attributes: true });
  addEventListener('message', e => {
    if (e.source !== maison || e.origin !== SITE || e.data?.type !== 'tradexa:drive-fichier' || fichier) return;
    document.documentElement.lang = e.data.langue; document.documentElement.style.colorScheme = e.data.schema;
    poser(e.data).catch(x => { console.warn('[drive]', x); dire({ etape: 'absent' }); });
  });
  dire({ etape: 'prete' });
})();

/* J15 — seule la page publiée va dans ce cache. Les données restent dans IndexedDB. */
'use strict';
const base = new URL(self.registration.scope);
const index = new URL('index.html', base).href;
const ouvrir = () => caches.open('tradexa-site:' + base.pathname);
const page = u => u.origin === base.origin && (u.pathname === base.pathname || u.pathname === base.pathname + 'index.html');
const chemin = /^(?:[a-z0-9_-][a-z0-9_.-]*\/)*[a-z0-9_-][a-z0-9_.-]*$/i;
const fichier = nom => chemin.test(nom) && !/(^|\/)api(\/|$)/i.test(nom);
const versionValide = v => typeof v === 'string' && /^[a-z0-9_-]+$/i.test(v) && fichier(v);
const onglets = new Map();

async function recevoir(url, cache = url === index ? 'no-store' : 'force-cache') {
  const r = await fetch(url, { cache, mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(15000) });
  const type = (r.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (r.status !== 200 || (url.endsWith('.html') && type !== 'text/html') ||
      (url.endsWith('.js') && !/^(?:text|application)\/javascript$/.test(type)) ||
      (url.endsWith('.css') && type !== 'text/css') ||
      (type === 'text/html' && !url.endsWith('.html'))) {
    // Un 404 mémorisé pendant la publication ne doit pas bloquer cette version à vie.
    if (cache === 'force-cache') return recevoir(url, 'reload');
    throw new Error('Fichier du site indisponible');
  }
  return r;
}

// La fabrication énumère aussi les ressources indirectes (polices, etc.) dans v/<version>/fichiers.json.
async function preparer(cache, html, ajouts) {
  const liens = [...html.matchAll(/\s(?:src|href)\s*=\s*["'](?:\.\/)?v\/([^/"']+)\/([^"']+)["']/gi)];
  const version = liens[0]?.[1];
  if (!versionValide(version) || liens.some(m => m[1] !== version)) throw new Error('Version ambiguë');
  const dossier = new URL('v/' + version + '/', base).href;
  const liste = dossier + 'fichiers.json';
  const copie = await cache.match(liste);
  const manifeste = copie || await recevoir(liste);
  const listeBrute = await manifeste.clone().json();
  const tailles = new Map();
  if (!Array.isArray(listeBrute)) throw new Error('Liste de fichiers invalide');
  for (const entree of listeBrute) {
    const simple = typeof entree === 'string';
    const nom = simple ? entree : entree?.nom, taille = simple ? null : entree?.taille;
    if (typeof nom !== 'string' || !fichier(nom) || nom === 'fichiers.json' || tailles.has(nom) ||
        (!simple && (!Number.isSafeInteger(taille) || taille < 0))) throw new Error('Fichier invalide');
    tailles.set(nom, taille);
  }
  if (liens.some(m => !tailles.has(m[2]))) throw new Error('Liste de fichiers incomplète');

  const presents = new Set((await cache.keys()).map(r => r.url));
  const reste = [...tailles.keys()].filter(n => !presents.has(dossier + n));
  // Limiter les téléchargements simultanés et attendre la fin de toutes les écritures, même si une échoue.
  async function charger() {
    while (reste.length) {
      const nom = reste.pop(), url = dossier + nom, taille = tailles.get(nom);
      try {
        const r = await recevoir(url);
        // Content-Length peut désigner les octets compressés.
        if (taille !== null && (await r.clone().blob()).size !== taille) throw new Error('Taille incorrecte');
        await cache.put(url, r);
        ajouts.push(url);
      } catch (e) { reste.length = 0; throw e; }
    }
  }
  const lots = await Promise.allSettled(Array.from({ length: Math.min(6, reste.length) }, charger));
  if (lots.some(r => r.status === 'rejected')) throw new Error('Version incomplète');
  if (!copie) { await cache.put(liste, manifeste); ajouts.push(liste); }
  return { version, presents };
}

async function actualiser() {
  const ajouts = [];
  let cache;
  try {
    const reponse = await recevoir(index);
    cache = await ouvrir();
    const html = await reponse.clone().text();
    const { version, presents } = await preparer(cache, html, ajouts);
    // Ce seul remplacement rend la nouvelle version accessible hors ligne.
    await cache.put(index, reponse);
    return { version, presents, cache };
  } catch {
    // Des versions inachevées finiraient par épuiser le quota partagé avec les données.
    for (const url of ajouts) await cache.delete(url).catch(() => {});
  }
}

async function annoncer({ version, presents, cache }) {
  const pages = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(c => page(new URL(c.url)));
  const ouverts = new Set(pages.map(c => c.id));
  for (const id of onglets.keys()) if (!ouverts.has(id)) onglets.delete(id);
  for (const c of pages) c.postMessage({ type: 'tradexa:version', version });
  // Après un réveil du worker, attendre que chaque page ait indiqué sa version.
  if (pages.some(c => c.id && !onglets.has(c.id))) return;
  const garder = new Set([version, ...onglets.values()]);
  for (const url of presents) {
    if (!url.startsWith(base.href + 'v/')) continue;
    const ancienne = url.slice(base.href.length).split('/')[1];
    if (!garder.has(ancienne)) await cache.delete(url).catch(() => {});
  }
}

// Une vérification à la fois, même si deux onglets s'ouvrent ensemble.
let enCours;
function verifier() {
  return enCours ||= actualiser().then(async resultat => {
    if (resultat) await annoncer(resultat).catch(() => {});
  }).finally(() => { enCours = null; });
}

// Un nouveau relais prend la suite tout de suite : les versions gardées et les données ne dépendent pas de lui.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('message', e => {
  if (!e.source?.url || !page(new URL(e.source.url))) return;
  if (e.data?.type === 'tradexa:verifier' && versionValide(e.data.version)) {
    onglets.set(e.source.id, e.data.version);
    e.waitUntil(verifier());
  } else if (e.data === 'tradexa:verifier') e.waitUntil(verifier());
});
const copieDe = url => ouvrir().then(c => c.match(url)).catch(() => null);
async function navigation() {
  // La page lancera la vérification après son premier rendu.
  const r = await copieDe(index) || await recevoir(index);
  // La protection contre les cadres exige un en-tête. Le corps est déjà décompressé.
  const entetes = new Headers(r.headers);
  entetes.delete('Content-Encoding');
  entetes.delete('Content-Length');
  entetes.append('Content-Security-Policy', "frame-ancestors 'none'");
  entetes.set('Referrer-Policy', 'no-referrer');
  return new Response(r.body, { headers: entetes });
}

/* « Enregistrer dans Google Drive » (drive.html). Le bouton de Google ne sait lire qu'une adresse du site, et la sauvegarde n'en a pas : le cadre
   qui porte ce bouton la tient en mémoire, ce relais lui demande les morceaux voulus. Rien n'est gardé ici, et seul ce cadre obtient une réponse. */
const ENVOI = /^envoi\/tradexa-[a-z0-9-]+\.tradexa$/;
async function relayer(e) {
  const absent = statut => new Response(null, { status: statut, headers: { 'Cache-Control': 'no-store' } });
  const c = e.clientId && await self.clients.get(e.clientId);
  if (!c || new URL(c.url).pathname !== base.pathname + 'drive.html') return absent(404);
  const { port1, port2 } = new MessageChannel();
  const r = await new Promise(ok => {
    port1.onmessage = m => ok(m.data);
    setTimeout(ok, 20000);
    c.postMessage({ type: 'tradexa:envoi', plage: e.request.headers.get('Range') || '' }, [port2]);
  });
  port1.close();
  if (!(r?.blob instanceof Blob)) return absent(r === null ? 416 : 404);
  return new Response(r.blob, { status: r.plage ? 206 : 200, headers: {
    'Content-Type': 'application/octet-stream', 'Content-Length': String(r.blob.size), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
    ...(r.plage && { 'Content-Range': r.plage }),
  } });
}
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== base.origin || !u.pathname.startsWith(base.pathname) || u.pathname.startsWith('/api/')) return;
  if (ENVOI.test(u.pathname.slice(base.pathname.length))) return e.respondWith(relayer(e));
  if (page(u)) {
    e.respondWith(navigation());
    // Si le JavaScript en cache ne démarre plus, préparer le correctif pour la prochaine visite.
    if (r.mode === 'navigate') e.waitUntil(new Promise(ok => setTimeout(ok, 5000)).then(() => {
      if (!onglets.has(e.resultingClientId)) return verifier();
    }));
    return;
  }
  const m = /^v\/([^/]+)\/(.+)$/.exec(u.pathname.slice(base.pathname.length));
  if (m && versionValide(m[1]) && fichier(m[2])) {
    e.respondWith(copieDe(u.origin + u.pathname).then(copie => copie || fetch(r, { cache: 'force-cache', redirect: 'error' })));
  }
});

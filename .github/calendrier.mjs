#!/usr/bin/env node
// node scripts/site/calendrier.mjs [chemin/calendrier.json] — à lancer à la racine du site public.
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const flux = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const limite = 4 << 20;
const jour = ms => new Date(ms).toISOString().slice(0, 10);

// Même dimanche qu'ecoWeekKey (calendar.go), en UTC−5 fixe.
function dimanche(date) {
  const d = new Date(Date.parse(date) - 5 * 3600000);
  return jour(d.setUTCDate(d.getUTCDate() - d.getUTCDay()));
}

function annonces(liste) {
  if (!Array.isArray(liste) || !liste.length) throw new Error('Calendrier vide ou illisible');
  return liste.map(e => {
    const { title, date, country, impact, forecast = '', previous = '' } = e || {};
    if (typeof title !== 'string' || !title.trim() || typeof country !== 'string' || !/^[a-z]{3}$/i.test(country)
        || !['High', 'Medium', 'Low', 'Holiday'].includes(impact) || typeof forecast !== 'string' || typeof previous !== 'string')
      throw new Error('Annonce illisible');
    if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(date)
        || !Number.isFinite(Date.parse(date)) || jour(date.slice(0, 10)) !== date.slice(0, 10))
      throw new Error('Date illisible');
    return { title, country, date, impact, forecast, previous };
  });
}

async function recevoir(telecharger) {
  const r = await telecharger(flux, {
    signal: AbortSignal.timeout(20000), redirect: 'error', headers: { 'User-Agent': 'calendar-sync/1.0' },
  });
  if (r.status !== 200) throw new Error('Calendrier indisponible (HTTP ' + r.status + ')');
  const morceaux = [];
  let taille = 0;
  for await (const bloc of r.body) {
    taille += bloc.length;
    if (taille > limite) throw new Error('Calendrier trop volumineux');
    morceaux.push(bloc);
  }
  const texte = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(morceaux));
  return annonces(JSON.parse(texte));
}

export async function publier(fichier = 'calendrier.json', telecharger = fetch) {
  let ancien;
  try { ancien = JSON.parse(await readFile(fichier, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const actuelles = await recevoir(telecharger);
  const fetchedAt = Math.floor(Date.now() / 1000);
  const cle = dimanche(actuelles[0].date);
  if (actuelles.some(e => dimanche(e.date) !== cle)) throw new Error('Semaines différentes dans le flux');
  const precedente = jour(Date.parse(cle) - 7 * 86400000);
  let passees = [];
  if (ancien !== undefined) {
    const liste = annonces(ancien?.events);
    const semaines = [...new Set(liste.map(e => dimanche(e.date)))].sort();
    if (!Number.isSafeInteger(ancien.fetchedAt) || ancien.fetchedAt <= 0 || semaines.length > 2
        || JSON.stringify(semaines) !== JSON.stringify(ancien.weeks)) throw new Error('Ancien calendrier illisible');
    if (ancien.weeks.at(-1) > cle) throw new Error('Semaine reçue antérieure au calendrier publié');
    if (ancien.weeks.includes(precedente)) passees = liste.filter(e => dimanche(e.date) === precedente);
    // Même une semaine calme doit attester que le flux répond encore.
    if (fetchedAt - ancien.fetchedAt <= 12 * 3600 && ancien.weeks.at(-1) === cle
        && JSON.stringify(liste) === JSON.stringify([...passees, ...actuelles])) return false;
  }
  const calendrier = {
    fetchedAt, weeks: passees.length ? [precedente, cle] : [cle], events: [...passees, ...actuelles],
  };
  // La semaine passée n'est plus disponible à la source. Ne jamais tronquer l'unique copie.
  const temporaire = fichier + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporaire, JSON.stringify(calendrier) + '\n');
    await rename(temporaire, fichier);
  } finally { await unlink(temporaire).catch(() => {}); }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(await publier(process.argv[2]) ? 'Calendrier mis à jour' : 'Calendrier inchangé'); }
  catch (e) { console.error('Échec de la mise à jour du calendrier', e.message); process.exitCode = 1; }
}

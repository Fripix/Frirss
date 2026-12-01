// ═══════════════════════════════════════════════════════════════════════
// Favicon cache — two-tier, persistent.
//
// Feed favicons are fetched through the authenticated backend proxy (a plain
// <img> can't send the JWT), so they can't rely on the browser's HTTP cache.
// We keep the resolved value (a data: URL, or a directly-loadable URL) in an
// in-memory map backed by localStorage, keyed by the (normalised) icon URL.
//
// The persistent tier is what kills the reload flash: on startup FeedFavicon
// reads it synchronously and paints the icon immediately, with no re-fetch.
//
// Revérification (1.10.0) : une icône gardée n'est plus éternelle. Passé
// `FAVICON_MAX_AGE_MS` — ou sans date, pour celles gardées avant —, elle reste
// affichée et `refreshFavicon` la redemande une fois en arrière-plan. Sans
// cela, un navigateur qui avait chargé les icônes pendant que FreshRSS servait
// son icône par défaut (un globe, en 200, pour une adresse qu'il n'a pas
// encore — après son changement de format d'adresse) gardait le globe pour
// toujours, alors que FreshRSS avait depuis la vraie icône (2026-11-24).
//
// Taille (1.11.2, issue #37) : une icône se garde à `FAVICON_PX` de côté au
// plus (`shrinkFavicon`), jamais telle que le site la sert. Gardées entières —
// jusqu'à 288 Ko pour 16 px à l'écran —, 381 icônes remplissaient le quota du
// `localStorage` (5 Mo), et toute autre écriture échouait. Au-delà de
// `FAVICON_MAX_CHARS`, une icône ne vaut que pour la session. Quand la taille
// gardée change d'une version à l'autre, tout est redemandé (`SIZE_KEY`).
//
// Ménage (1.11.2, même issue) : une icône que rien n'a demandé depuis un mois
// quitte le stockage (`sweepUnusedFavicons`), une fois par session. Avant,
// elle y restait pour toujours — flux désabonné, ou adresse d'icône changée
// par FreshRSS : la moitié des entrées d'une installation ancienne.
// ═══════════════════════════════════════════════════════════════════════

import { resetFaviconQueue } from './faviconQueue';

const MEM = new Map<string, string>();
const PREFIX = 'frirss_favicon:';
/** Date de la dernière vérification de chaque icône, une seule clé JSON. */
const CHECKED_KEY = 'frirss_faviconChecked';
export const FAVICON_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * Taille des icônes auxquelles se rapportent les dates de `CHECKED_KEY`. Si
 * elle n'est pas `FAVICON_PX`, les icônes ont été gardées par une version qui
 * les gardait autrement : leurs dates ne comptent pas, tout est redemandé.
 */
const SIZE_KEY = 'frirss_faviconSize';
/**
 * Côté maximal, en pixels, d'une icône gardée. Une icône s'affiche en 14 ou
 * 16 px CSS, soit 48 pixels sur l'écran le plus dense (× 3) : elle se garde au
 * double. À la taille exacte de l'affichage (32 px, premier essai), le
 * navigateur la retaillait une seconde fois — 28 pixels dans la barre latérale
 * d'un écran Retina — et elle sortait floue. Le double coûte peu : la place
 * était prise par quelques images de plusieurs centaines de pixels, pas par
 * celles-ci. La plupart des icônes font 96 px ou moins et ne sont pas touchées.
 */
export const FAVICON_PX = 96;
/**
 * Longueur maximale d'une icône gardée dans le stockage. Un PNG de 96 × 96
 * pèse 1 à 14 Ko (18 000 caractères en base64 pour le plus lourd de 68 icônes
 * réelles) ; une photo peut dépasser, elle ne vaut alors que pour la session.
 */
export const FAVICON_MAX_CHARS = 32_000;
/**
 * Sans demande depuis ce délai, une icône gardée est tenue pour abandonnée.
 * Une icône affichée est revérifiée chaque semaine : sa date ne vieillit pas.
 */
export const FAVICON_UNUSED_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Le ménage attend que l'écran ait demandé ses icônes : il ne retire pas celles-là. */
export const FAVICON_SWEEP_DELAY_MS = 60 * 1000;
/** Trop lourde pour le stockage : elle ne vaut que pour la session. */
export function faviconIsOversized(value: string): boolean {
  return value.length > FAVICON_MAX_CHARS;
}

let checked: Record<string, number> | null = null;
/** Adresses déjà redemandées dans cette session (réussite ou échec). */
const tried = new Map<string, Promise<string | null>>();

function checkedTimes(): Record<string, number> {
  if (checked) return checked;
  checked = {};
  try {
    // Dates d'icônes gardées à une autre taille : aucune ne compte.
    if (localStorage.getItem(SIZE_KEY) !== String(FAVICON_PX)) return checked;
    const raw = JSON.parse(localStorage.getItem(CHECKED_KEY) ?? '{}');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [k, v] of Object.entries(raw)) if (typeof v === 'number') checked[k] = v;
    }
  } catch {
    // Valeur abîmée ou stockage absent : tout est à revérifier, sans erreur.
  }
  return checked;
}

function markChecked(url: string, now: number): void {
  const times = checkedTimes();
  times[url] = now;
  try {
    localStorage.setItem(CHECKED_KEY, JSON.stringify(times));
    localStorage.setItem(SIZE_KEY, String(FAVICON_PX));
  } catch {
    // Quota/unavailable — la date vaut pour cette session.
  }
}

let sweepTimer: ReturnType<typeof setTimeout> | null = null;
let sweepPlanned = false;

/** Programme le ménage de la session, à la première icône demandée. */
function planSweep(): void {
  if (sweepPlanned) return;
  sweepPlanned = true;
  sweepTimer = setTimeout(() => { sweepTimer = null; sweepUnusedFavicons(); }, FAVICON_SWEEP_DELAY_MS);
}

/**
 * Retire du stockage les icônes que rien n'a demandé depuis
 * `FAVICON_UNUSED_MAX_AGE_MS` (ou sans date : gardées avant 1.10.0 et jamais
 * réaffichées depuis), et oublie leur date. Celles demandées dans la session
 * restent, quelle que soit leur date : une icône affichée dont le serveur ne
 * répond plus ne doit pas disparaître. Rend le nombre d'icônes retirées.
 */
export function sweepUnusedFavicons(now = Date.now()): number {
  try {
    const times = checkedTimes();
    const unused = (url: string) => {
      const at = times[url];
      return at === undefined || now - at > FAVICON_UNUSED_MAX_AGE_MS;
    };
    const drop: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(PREFIX)) continue;
      const url = key.slice(PREFIX.length);
      if (!MEM.has(url) && unused(url)) drop.push(url);
    }
    for (const url of drop) localStorage.removeItem(PREFIX + url);
    let forgotten = 0;
    for (const url of Object.keys(times)) {
      if (!MEM.has(url) && unused(url)) { delete times[url]; forgotten++; }
    }
    if (forgotten) localStorage.setItem(CHECKED_KEY, JSON.stringify(times));
    return drop.length;
  } catch {
    // Stockage indisponible : rien à ranger.
    return 0;
  }
}

/** Resolved favicon src for a URL (memory → localStorage), or null if unknown. */
export function getFavicon(url: string | undefined): string | null {
  if (!url) return null;
  planSweep();
  const cached = MEM.get(url);
  if (cached) return cached;
  try {
    const stored = localStorage.getItem(PREFIX + url);
    if (stored) {
      MEM.set(url, stored); // promote for the rest of the session
      return stored;
    }
  } catch {
    // localStorage unavailable — memory tier only.
  }
  return null;
}

/** Cache a resolved favicon src (write-through to localStorage), checked now. */
export function setFavicon(url: string | undefined, value: string, now = Date.now()): void {
  if (!url || !value) return;
  planSweep();
  MEM.set(url, value);
  markChecked(url, now);
  try {
    // Trop grosse (réduction impossible) : la session seulement, et l'entrée
    // qu'une version précédente aurait gardée quitte le stockage.
    if (faviconIsOversized(value)) localStorage.removeItem(PREFIX + url);
    else localStorage.setItem(PREFIX + url, value);
  } catch {
    // Plein : les icônes que cette session n'a pas demandées cèdent la place,
    // puis un seul nouvel essai. Sinon la copie en mémoire sert la session.
    try {
      if (dropUnrequested()) localStorage.setItem(PREFIX + url, value);
    } catch {
      // Toujours plein, ou stockage indisponible.
    }
  }
}

/**
 * Retire du stockage les icônes que la session n'a pas demandées, quel que
 * soit leur âge : une icône affichée passe avant une icône abandonnée. Quand
 * FreshRSS change toutes ses adresses d'un coup, anciennes et nouvelles
 * cohabitent un mois ; à 1000 flux cela dépasse le quota, et les nouvelles
 * n'étaient plus gardées. Rend vrai s'il y avait quelque chose à retirer.
 */
function dropUnrequested(): boolean {
  const drop: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(PREFIX) && !MEM.has(key.slice(PREFIX.length))) drop.push(key);
  }
  for (const key of drop) localStorage.removeItem(key);
  return drop.length > 0;
}

/** L'icône gardée doit-elle être redemandée (jamais vérifiée, ou trop ancienne) ? */
export function faviconIsStale(url: string, now = Date.now()): boolean {
  const at = checkedTimes()[url];
  return at === undefined || now - at > FAVICON_MAX_AGE_MS;
}

/**
 * Redemande une icône gardée. `fetchImage` rend un `data:` d'image, ou `null`
 * si la réponse n'en est pas une ou échoue : l'icône gardée reste alors, sans
 * nouvel essai dans la session (la prochaine le refera). Une seule requête par
 * adresse et par session, même quand la barre latérale et la liste affichent
 * la même icône au même moment.
 */
export function refreshFavicon(
  url: string,
  fetchImage: (url: string) => Promise<string | null>,
): Promise<string | null> {
  const pending = tried.get(url);
  if (pending) return pending;
  const run = fetchImage(url)
    .catch(() => null)
    .then((value) => {
      if (value) setFavicon(url, value);
      return value;
    });
  tried.set(url, run);
  return run;
}

/** Tests : oublie la session (et la mémoire, pour simuler un rechargement). */
export function resetFaviconSession({ dropMemory = false }: { dropMemory?: boolean } = {}): void {
  resetFaviconQueue();
  tried.clear();
  checked = null;
  if (sweepTimer) clearTimeout(sweepTimer);
  sweepTimer = null;
  sweepPlanned = false;
  if (dropMemory) MEM.clear();
}

/** Read a Blob as a data: URL (persistable, usable directly as <img src>). */
export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * L'image chargée, prête à être dessinée. On attend l'événement `load`, jamais
 * `decode()` : il ne répond pas tant que la page n'est pas affichée (onglet
 * ouvert en arrière-plan), et dans Safari un décodage demandé mais pas encore
 * rendu fait dessiner du vide. Sa seule présence sert de repère : sans lui
 * (jsdom, navigateur d'avant 2019), aucune image ne se charge ici, et l'icône
 * reste telle quelle.
 */
function loaded(img: HTMLImageElement, src: string): Promise<void> {
  if (typeof img.decode !== 'function') return Promise.reject(new Error('no image support'));
  return new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('unreadable'));
    img.src = src;
  });
}

function drawScaled(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

/** Un dessin vectoriel est net à toutes les tailles, un GIF peut être animé. */
const KEEPS_ITS_FORMAT = /^data:image\/(svg\+xml|gif)[;,]/;

/**
 * Réécrit une icône (`data:`) en PNG de `px` de côté au plus. Jamais
 * agrandie. Une icône déjà assez petite est réécrite à sa taille : un `.ico`
 * embarque souvent plusieurs tailles et pèse cinq à dix fois ses pixels.
 * Rend l'originale quand la réécriture n'est pas plus légère, ou que le
 * navigateur ne sait pas la décoder ou la redessiner : c'est alors
 * `setFavicon` qui refuse de la garder si elle est trop grosse. Un dessin
 * vectoriel ou un GIF qui tient dans le stockage garde son format.
 *
 * La réduction descend par moitiés : d'un seul coup de 512 à 96 px, Safari et
 * Firefox ne lisent qu'un pixel sur cinq et l'icône sort crénelée.
 */
export async function shrinkFavicon(dataUrl: string, px = FAVICON_PX): Promise<string> {
  try {
    if (KEEPS_ITS_FORMAT.test(dataUrl) && !faviconIsOversized(dataUrl)) return dataUrl;
    const img = new Image();
    await loaded(img, dataUrl);
    const natural = Math.max(img.naturalWidth, img.naturalHeight);
    if (!natural) return dataUrl;

    const scale = Math.min(1, px / natural);
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    let source: CanvasImageSource = img;
    let w = img.naturalWidth;
    let h = img.naturalHeight;
    while (Math.max(w, h) > 2 * Math.max(width, height)) {
      w = Math.ceil(w / 2);
      h = Math.ceil(h / 2);
      const half = drawScaled(source, w, h);
      if (!half) return dataUrl;
      source = half;
    }
    const out = drawScaled(source, width, height)?.toDataURL('image/png');
    return out && out.startsWith('data:image/') && out.length < dataUrl.length ? out : dataUrl;
  } catch {
    return dataUrl;
  }
}

import { readBodyText } from './routes/proxy.js';

/**
 * Lecture des réponses d'API que FriRSS consomme lui-même : fournisseurs IA,
 * SSO, Instapaper. `resp.json()` et `resp.text()` n'ont ni plafond ni délai :
 * un fournisseur IA déréglé qui renvoyait 400 Mo arrêtait le serveur entier.
 *
 * 8 Mio : un lot traduit ou un résumé pèse quelques dizaines de Ko, la plus
 * longue liste de modèles connue (OpenRouter) environ 1 Mo.
 */
export const MAX_API_BODY_BYTES = 8 * 1024 * 1024;

/** Le corps en texte. Rejette au-delà du plafond, ou (`AbortError`) après `timeoutMs`. */
export async function readApiText(resp: Response, timeoutMs: number): Promise<string> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  try {
    // Le BOM, que `text()` et `json()` retirent, ferait échouer `JSON.parse`.
    return (await readBodyText(resp, deadline.signal, MAX_API_BODY_BYTES)).replace(/^\uFEFF/, '');
  } finally {
    clearTimeout(timer);
  }
}

export async function readApiJson(resp: Response, timeoutMs: number): Promise<unknown> {
  return JSON.parse(await readApiText(resp, timeoutMs));
}

import { createHash } from 'node:crypto';
import { callProvider } from './providers.js';
import { AiError } from './errors.js';
import type { Availability } from './resolve.js';
import { aiCacheKey, type AiCacheValue } from './store.js';
import { summarySystem, summarySystemWithStyle, summaryUserMessage, DEFAULT_SUMMARY_RATIO } from './prompts.js';
import { splitLangLine } from './lang.js';
import { htmlToText, countWords } from './text.js';
import { runWithFallback, SUMMARY_DEADLINE_MS } from './attempt.js';
import { shareInflight, inflightKey } from './inflight.js';
import { plausibleLang } from './script.js';

export { SUMMARY_DEADLINE_MS };
export const MIN_WORDS = 40;

export interface SummaryRequest {
  userId: number; articleId: string; title: string; html: string;
  resolution: { force?: number | null; feed?: number | null; category?: number | null; preferred?: number | null; adminDefault?: number | null };
  available: Availability[];
  fallback: boolean;
  /** « Régénérer » / « Retraduire » : ni cache lu, ni génération en cours partagée ; le résultat remplace le cache. */
  regenerate?: boolean;
  /** Longueur visée en pour cent de l'article ; validée par la route. */
  ratio?: number;
  /**
   * La consigne que l'admin a attribuée au compte (`summaryStyleFor`), choisie
   * par la route d'après la session — jamais par le corps de la demande. Elle
   * décide de tout : `ratio` ne joue plus.
   */
  style?: { text: string; hash: string } | null;
}
export interface SummaryResponse {
  text: string; lang: string | null; providerId: number; providerName: string; model: string; fromCache: boolean; fellBackFrom?: string;
}

/**
 * Spec §6 et §9. Taille de l'article d'abord, puis la boucle commune
 * (`runWithFallback`, `attempt.ts`) : résolution, cache, plafond, appel, repli.
 *
 * - La clé de cache porte un hash du contenu : `articleId` vient du client, sans
 *   lui un utilisateur pourrait lire ou empoisonner le résumé d'un autre.
 */
export async function summarize(req: SummaryRequest, deps: { call?: typeof callProvider; now?: () => number } = {}): Promise<SummaryResponse> {
  const call = deps.call ?? callProvider;
  const now = deps.now ?? Date.now;
  const deadline = now() + SUMMARY_DEADLINE_MS;
  const text = htmlToText(req.html);
  if (countWords(text) < MIN_WORDS) throw new AiError('technical', 'article_too_short');

  // Le titre fait partie du prompt : deux titres pour un même corps sont deux résumés.
  const ratio = req.ratio ?? DEFAULT_SUMMARY_RATIO;
  const style = req.style ?? null;
  const system = style ? summarySystemWithStyle(style.text) : summarySystem(ratio);
  const contentHash = createHash('sha1').update(`${req.title}\0${text}`).digest('hex').slice(0, 16);

  const generate = async (): Promise<SummaryResponse> => {
    const out = await runWithFallback({
      userId: req.userId, resolution: req.resolution, available: req.available, fallback: req.fallback, deadline, now, skipCacheRead: req.regenerate,
      cacheKeyFor: (cand) => aiCacheKey({ articleId: req.articleId, op: 'summary', providerId: cand.provider.id, model: cand.provider.model, ratio, style: style?.hash, contentHash }),
      call: async (cand, timeoutMs) => {
        const result = await call(cand.provider, cand.key, { system, user: summaryUserMessage(req.title, text, !!style), timeoutMs });
        return { ...splitLangLine(result.text), model: result.model };
      },
      onSuccess: async (_cand, r) => ({ text: r.text, lang: r.lang }),
    });
    const { cand, fellBackFrom } = out;
    const named = { providerId: cand.provider.id, providerName: cand.provider.name, fellBackFrom };
    // La langue annoncée décide de « Déjà en X » (sans appel, côté client) et
    // du sens d'écriture du panneau : une langue que l'écriture du résumé
    // dément (« lang: fr » sur du persan) devient inconnue (M-16). Relue aussi
    // depuis le cache, qui garde ce que le modèle a dit.
    if (out.fromCache) {
      const cached = out.result as AiCacheValue;
      return { text: cached.text, lang: plausibleLang(cached.lang, cached.text), ...named, model: cand.provider.model, fromCache: true };
    }
    const r = out.result as { text: string; lang: string | null; model: string };
    return { text: r.text, lang: plausibleLang(r.lang, r.text), ...named, model: r.model, fromCache: false };
  };

  // Une demande identique à une génération en cours s'y rattache (`inflight.ts`) :
  // même compte, même contenu, même longueur visée (ou même consigne de
  // l'admin), même routage. Une régénération n'y passe pas : elle demande un
  // NOUVEL appel. Sans consigne, `style` est absent du JSON : clé inchangée.
  if (req.regenerate) return generate();
  const key = inflightKey(req.userId, 'summary', { articleId: req.articleId, contentHash, ratio: style ? undefined : ratio, style: style?.hash, resolution: req.resolution, fallback: req.fallback });
  const { value, shared } = await shareInflight(key, generate);
  return shared ? { ...value, fromCache: true } : value;
}

/**
 * La langue que la page déclare, vérifiée — ou rien.
 *
 * Readability lit `<html lang>` ; l'extraction la rend pour que le volet de
 * lecture la pose sur le corps de l'article complet (`lang`, WCAG 3.1.2 :
 * un lecteur d'écran lit alors un article anglais avec une voix anglaise).
 * La valeur vient de la page d'un tiers et finit dans un attribut du DOM :
 * seule une étiquette BCP 47 BIEN FORMÉE passe (RFC 5646, syntaxe stricte,
 * sans la liste des sous-étiquettes enregistrées), espaces de bord retirés,
 * au plus `LANGUAGE_TAG_MAX` caractères. Rien n'est corrigé ni deviné :
 * « english », « en_US », « fr, en » ne donnent rien. Les codes qui ne
 * nomment aucune langue (`und`, `mul`, `mis`, `zxx`) ne donnent rien non plus.
 *
 * Même règle que le serveur (`server/languageTag.ts`), qui la vérifie avant
 * de la rendre. Le client la revérifie à la réception et au rendu : une copie
 * gardée dans IndexedDB n'est pas plus sûre que la réponse reçue. Le serveur
 * et le client ne partagent pas de code ; `server/test/languageTag.test.ts`
 * vérifie que les deux règles ne divergent pas.
 */
export const LANGUAGE_TAG_MAX = 35;

// langue (2-3 lettres, extlang éventuels) - écriture - région - variantes -
// extensions - usage privé.
const WELL_FORMED = /^[a-z]{2,3}(?:-[a-z]{3}){0,3}(?:-[a-z]{4})?(?:-(?:[a-z]{2}|\d{3}))?(?:-(?:[a-z\d]{5,8}|\d[a-z\d]{3}))*(?:-[a-wy-z\d](?:-[a-z\d]{2,8})+)*(?:-x(?:-[a-z\d]{1,8})+)?$/i;
const NO_LANGUAGE = /^(?:und|mul|mis|zxx)(?:-|$)/i;

export function languageTag(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const tag = value.trim();
  if (!tag || tag.length > LANGUAGE_TAG_MAX) return undefined;
  if (!WELL_FORMED.test(tag) || NO_LANGUAGE.test(tag)) return undefined;
  return tag;
}

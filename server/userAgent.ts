/**
 * L'agent que l'extraction annonce au site (campagne 1.11.5-r2, #18).
 *
 * Sans `User-Agent`, le `fetch` de Node envoie « node », que TechCrunch
 * refuse (403) : « Article complet indisponible » sur tout le site. FriRSS se
 * nomme, sans se faire passer pour un navigateur : « FriRSS », sans version
 * (stable d'une release à l'autre) ni adresse. Mesuré le 2026-12-19 sur les
 * pages d'accueil d'une centaine de sites d'actualité et de blogs : aucun ne
 * refuse « FriRSS » quand il acceptait « node », TechCrunch l'accepte. Les
 * formes plus longues se faisaient refuser ailleurs : avec une adresse (`+https://…`), Les Échos
 * (403) et le Washington Post (flux HTTP/2 coupé) ; `Mozilla/5.0
 * (compatible; FriRSS…)`, le Guardian (403). Un site qui refuse tout client
 * hors navigateur (Korben, Phoronix, The Hacker News) reste refusé.
 *
 * Envoyé par `/api/extract`, et par `/api/proxy` pour la page que le repli
 * du navigateur demande quand le serveur n'a pas pu la lire
 * (`X-Proxy-Accept: text/html`, relecture du lot, M2).
 */
export const EXTRACT_USER_AGENT = 'FriRSS';

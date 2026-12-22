/**
 * Quelles navigations le service worker sert avec la coque en cache
 * (`navigateFallback: '/index.html'`, `vite.config.js`).
 *
 * Seules les adresses que l'application produit elle-même : `/` et `/?…`
 * (`formatArticleLink`, `src/lib/articleLink.ts` ; le client ne fait aucun
 * `pushState` d'URL). Tout autre chemin va au réseau.
 *
 * Issue #47 : la coque était servie à TOUTE navigation hors `/api/`, y compris
 * au retour de la connexion d'un proxy d'accès placé sur le même hôte
 * (`/cdn-cgi/access/authorized` de Cloudflare Access, `/oauth2/…`
 * d'oauth2-proxy, `/outpost.goauthentik.io/…` d'Authentik), qui doit atteindre
 * le réseau pour poser son cookie : la reconnexion n'aboutissait jamais.
 * Lister ces chemins un par un en oublierait ; autoriser les nôtres suffit.
 * `/` lui-même est servi par la route de précache (`directoryIndex`).
 */
export const NAVIGATE_FALLBACK_ALLOWLIST: RegExp[] = [/^\/(?:\?|$)/];
/** Jamais l'API, même si une adresse de l'app y ressemblait un jour. */
export const NAVIGATE_FALLBACK_DENYLIST: RegExp[] = [/^\/api\//];

/**
 * La règle de `NavigationRoute` (workbox) : le chemin et la requête doivent
 * correspondre à une entrée autorisée et à aucune entrée exclue.
 */
export function servesAppShell(pathAndSearch: string): boolean {
  return NAVIGATE_FALLBACK_ALLOWLIST.some((re) => re.test(pathAndSearch))
    && !NAVIGATE_FALLBACK_DENYLIST.some((re) => re.test(pathAndSearch));
}

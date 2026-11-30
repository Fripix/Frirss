/**
 * Message à montrer pour chaque refus d'un enregistrement Instapaper (codes de
 * `server/routes/instapaper.ts`). Un code inconnu, ou pas de réponse du tout,
 * se dit « injoignable » : c'est ce que l'utilisateur peut en faire de plus juste.
 */
export function instapaperErrorKey(code: string | null): string {
  switch (code) {
    // `invalid_token` : jeton vide, trop long ou mal copié, refusé par FriRSS
    // avant même de joindre Instapaper. Le même message qu'un jeton refusé.
    case 'token_invalid':
    case 'invalid_token': return 'instapaper.errors.tokenInvalid';
    case 'not_connected': return 'instapaper.errors.notConnected';
    case 'rate_limited': return 'instapaper.errors.rateLimited';
    case 'rejected':
    case 'invalid_url': return 'instapaper.errors.rejected';
    case 'forbidden': return 'instapaper.errors.forbidden';
    default: return 'instapaper.errors.unreachable';
  }
}

import { describe, it, expect } from 'vitest';
import { instapaperErrorKey } from './instapaperErrors';

describe('instapaperErrorKey', () => {
  // Relecture 1.11.1 : un jeton mal copié (trop long, retour à la ligne) se
  // lisait « Instapaper ne répond pas ».
  it('un jeton refusé par FriRSS se dit comme un jeton refusé par Instapaper', () => {
    expect(instapaperErrorKey('invalid_token')).toBe('instapaper.errors.tokenInvalid');
    expect(instapaperErrorKey('token_invalid')).toBe('instapaper.errors.tokenInvalid');
  });
  it('un code inconnu ou absent reste « injoignable »', () => {
    expect(instapaperErrorKey('???')).toBe('instapaper.errors.unreachable');
    expect(instapaperErrorKey(null)).toBe('instapaper.errors.unreachable');
  });
});

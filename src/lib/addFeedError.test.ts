import { describe, it, expect } from 'vitest';
import { addFeedFailure } from './addFeedError';

const http = (status: number) => ({ response: { status } });

/*
 * « Ajouter un flux » n'avait qu'un message : « Erreur lors de l'ajout du
 * flux », que l'adresse soit refusée par FreshRSS, que le serveur soit
 * injoignable ou que le plafond de requêtes soit atteint. On dit ce qu'on
 * sait — le code de la réponse — sans deviner au-delà.
 */
describe('addFeedFailure', () => {
  it('400 : FreshRSS a refusé l’adresse', () => {
    expect(addFeedFailure(http(400))).toBe('refused');
  });

  it('429 : le plafond de requêtes', () => {
    expect(addFeedFailure(http(429))).toBe('rate-limit');
  });

  it('aucune réponse, ou une passerelle en panne : FreshRSS est injoignable', () => {
    expect(addFeedFailure(new Error('Network Error'))).toBe('unreachable');
    for (const status of [502, 503, 504]) expect(addFeedFailure(http(status))).toBe('unreachable');
  });

  it('tout le reste : pas de cause annoncée', () => {
    expect(addFeedFailure(http(500))).toBe('failed');
    expect(addFeedFailure(http(403))).toBe('failed');
  });
});

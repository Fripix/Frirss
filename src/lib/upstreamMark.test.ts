// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { isFreshrssRefusal, isOuterRefusal, noteProxyAnswer, __resetUpstreamMarkForTests } from './upstreamMark';

const answer = (status: number, mark?: string, data: unknown = '') => ({ status, headers: mark === undefined ? {} : { 'x-frirss-upstream': mark }, data });
const error = (status: number, mark?: string, data?: unknown) => ({ response: answer(status, mark, data) });

beforeEach(() => { localStorage.clear(); __resetUpstreamMarkForTests(); });

describe('qui a refusé : FreshRSS, ou un portail devant FriRSS ?', () => {
  it('serveur qui marque ses réponses : seul un 401 marqué est celui de FreshRSS', () => {
    noteProxyAnswer(answer(200, '1'));
    expect(isFreshrssRefusal(error(401, '1'))).toBe(true);
    expect(isFreshrssRefusal(error(401))).toBe(false);
    expect(isOuterRefusal(error(401))).toBe(true);
    expect(isOuterRefusal(error(401, '1'))).toBe(false);
  });

  it('après un rechargement, le premier 401 sans marque est reconnu', () => {
    noteProxyAnswer(answer(200, '1'));
    __resetUpstreamMarkForTests(); // page rechargée, stockage gardé
    expect(isFreshrssRefusal(error(401))).toBe(false);
  });

  it('serveur plus ancien, ou en-tête retiré en route : comme avant', () => {
    expect(isFreshrssRefusal(error(401))).toBe(true);
    noteProxyAnswer(answer(200, undefined, { items: [] }));
    expect(isFreshrssRefusal(error(401))).toBe(true);
    expect(isOuterRefusal(error(401))).toBe(false);
  });

  it('retour à un serveur sans marque : une réponse réussie sans elle l’oublie', () => {
    noteProxyAnswer(answer(200, '1'));
    noteProxyAnswer(answer(200, undefined, { items: [] }));
    expect(isFreshrssRefusal(error(401))).toBe(true);
    __resetUpstreamMarkForTests();
    expect(isFreshrssRefusal(error(401))).toBe(true);
  });

  it('un échec sans marque ne fait rien oublier (c’est peut-être le portail)', () => {
    noteProxyAnswer(answer(200, '1'));
    for (const status of [401, 403, 502]) noteProxyAnswer(answer(status));
    noteProxyAnswer(undefined);
    expect(isFreshrssRefusal(error(401))).toBe(false);
  });

  it('la page de connexion d’un portail reçue en 200 ne fait rien oublier', () => {
    noteProxyAnswer(answer(200, '1'));
    for (const data of ['<!doctype html><title>Connexion</title>', '', null, new Blob(['<html>'])]) noteProxyAnswer(answer(200, undefined, data));
    expect(isFreshrssRefusal(error(401))).toBe(false);
  });

  it('une réponse de FriRSS lui-même, en erreur comprise, suffit à savoir qu’il marque', () => {
    noteProxyAnswer(answer(502, '0'));
    expect(isFreshrssRefusal(error(401))).toBe(false);
  });

  it('le 401 de FriRSS (session expirée) n’est ni l’un ni l’autre', () => {
    const own = error(401, '0', { error: 'Session expired' });
    noteProxyAnswer(own.response);
    expect(isFreshrssRefusal(own)).toBe(false);
    expect(isOuterRefusal(own)).toBe(false);
  });

  it('en-têtes d’axios (lecture par `get`), autre statut, ou pas de réponse', () => {
    noteProxyAnswer({ status: 200, headers: { get: (n: string) => (n === 'x-frirss-upstream' ? '1' : null) } });
    expect(isFreshrssRefusal(error(401))).toBe(false);
    expect(isFreshrssRefusal(error(500, '1'))).toBe(false);
    expect(isFreshrssRefusal(new Error('réseau'))).toBe(false);
    expect(isOuterRefusal(null)).toBe(false);
  });

  it('stockage bloqué : la session s’en souvient quand même', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    noteProxyAnswer(answer(200, '1'));
    expect(isFreshrssRefusal(error(401))).toBe(false);
    spy.mockRestore();
  });
});

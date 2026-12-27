import { describe, it, expect, vi } from 'vitest';
import { askOidcReturn, completeOidcReturn, receiveOidcToken, OIDC_RETRY_WAITS_MS, OIDC_GETME_TIMEOUT_MS } from './oidcReturn';
import type { User } from '../types';

const user = { id: 1, username: 'alice' } as unknown as User;
const networkError = () => Object.assign(new Error('Network Error'), { response: undefined });
const httpError = (status: number, data: unknown) => ({ response: { status, data } });

function setup(getMe: () => Promise<User>) {
  const deps = {
    getMe: vi.fn(getMe),
    setAuth: vi.fn(),
    logout: vi.fn(),
    wait: vi.fn(async () => {}),
    onUnavailable: vi.fn(),
    currentToken: vi.fn(() => 'tok' as string | null),
  };
  return deps;
}

describe('completeOidcReturn — le retour SSO ne déconnecte pas sur une panne passagère', () => {
  it('enregistre l’utilisateur dès le premier succès', async () => {
    const d = setup(async () => user);
    await completeOidcReturn('tok', d);
    expect(d.setAuth).toHaveBeenCalledWith('tok', user);
    expect(d.logout).not.toHaveBeenCalled();
    expect(d.wait).not.toHaveBeenCalled();
  });

  it('réessaie après deux erreurs réseau puis réussit, sans jamais déconnecter', async () => {
    let n = 0;
    const d = setup(async () => {
      if (++n <= 2) throw networkError();
      return user;
    });
    await completeOidcReturn('tok', d);
    expect(d.getMe).toHaveBeenCalledTimes(3);
    expect(d.setAuth).toHaveBeenCalledWith('tok', user);
    expect(d.logout).not.toHaveBeenCalled();
    expect(d.wait.mock.calls.map((c) => (c as unknown[])[0])).toEqual([1000, 2000]);
  });

  it('traite un 5xx comme une panne passagère', async () => {
    let n = 0;
    const d = setup(async () => {
      if (++n === 1) throw httpError(503, { error: 'down' });
      return user;
    });
    await completeOidcReturn('tok', d);
    expect(d.setAuth).toHaveBeenCalledWith('tok', user);
    expect(d.logout).not.toHaveBeenCalled();
  });

  it('déconnecte aussitôt sur un 401 de session invalide', async () => {
    const d = setup(async () => {
      throw httpError(401, { error: 'Session expired' });
    });
    await completeOidcReturn('tok', d);
    expect(d.getMe).toHaveBeenCalledTimes(1);
    expect(d.logout).toHaveBeenCalledTimes(1);
    expect(d.setAuth).not.toHaveBeenCalled();
    expect(d.onUnavailable).not.toHaveBeenCalled();
  });

  it('déconnecte aussitôt sur tout autre 4xx : le jeton est inutilisable', async () => {
    const d = setup(async () => {
      throw httpError(403, { error: 'Forbidden' });
    });
    await completeOidcReturn('tok', d);
    expect(d.getMe).toHaveBeenCalledTimes(1);
    expect(d.logout).toHaveBeenCalledTimes(1);
  });

  it('abandonne après quatre réessais (1, 2, 4, 8 s), déconnecte et le dit à l’écran de connexion', async () => {
    const d = setup(async () => {
      throw networkError();
    });
    await completeOidcReturn('tok', d);
    expect(d.getMe).toHaveBeenCalledTimes(5);
    expect(d.wait.mock.calls.map((c) => (c as unknown[])[0])).toEqual([1000, 2000, 4000, 8000]);
    expect(OIDC_RETRY_WAITS_MS).toEqual([1000, 2000, 4000, 8000]);
    expect(d.logout).toHaveBeenCalledTimes(1);
    expect(d.onUnavailable).toHaveBeenCalledTimes(1);
    expect(d.setAuth).not.toHaveBeenCalled();
  });

  // Avec un serveur muet, chaque lecture attendait le délai par défaut
  // (75 s) : 5 × 75 s + 15 s ≈ 6,5 min avant l'échec final, qui déconnectait
  // une session que l'utilisateur avait pu poursuivre. `/api/auth/me` ne fait
  // aucun appel amont : un délai court tient la règle « serveur avant client ».
  it('lit l’utilisateur avec un délai court, propre à ces réessais', async () => {
    const d = setup(async () => user);
    await completeOidcReturn('tok', d);
    expect(d.getMe).toHaveBeenCalledWith({ timeout: OIDC_GETME_TIMEOUT_MS });
    expect(OIDC_GETME_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
    const worst = 5 * OIDC_GETME_TIMEOUT_MS + OIDC_RETRY_WAITS_MS.reduce((a, b) => a + b, 0);
    expect(worst).toBeLessThanOrEqual(90_000);
  });

  it('s’arrête sans rien faire si la session a changé pendant les réessais (déconnexion)', async () => {
    const d = setup(async () => { throw networkError(); });
    d.wait.mockImplementation(async () => { d.currentToken.mockReturnValue(null); });
    await completeOidcReturn('tok', d);
    expect(d.getMe).toHaveBeenCalledTimes(1);
    expect(d.setAuth).not.toHaveBeenCalled();
    expect(d.logout).not.toHaveBeenCalled();
    expect(d.onUnavailable).not.toHaveBeenCalled();
  });

  it('n’enregistre pas l’utilisateur si un autre jeton a remplacé celui-ci pendant la lecture', async () => {
    const d = setup(async () => { d.currentToken.mockReturnValue('autre'); return user; });
    await completeOidcReturn('tok', d);
    expect(d.setAuth).not.toHaveBeenCalled();
    expect(d.logout).not.toHaveBeenCalled();
  });

  it('ne déconnecte pas une autre session sur un 401 arrivé après le changement', async () => {
    const d = setup(async () => { d.currentToken.mockReturnValue('autre'); throw httpError(401, { error: 'Session expired' }); });
    await completeOidcReturn('tok', d);
    expect(d.logout).not.toHaveBeenCalled();
  });
});

// Sans cookie lisible, la page demande au serveur : un proxy qui ajoute
// `HttpOnly` à tous les cookies cache le nôtre, et un serveur d'avant la 1.12.0
// n'en pose pas (page neuve gardée par le service worker, retour en arrière).
describe('askOidcReturn — à qui est ce retour ?', () => {
  const ask = (answers: (() => Promise<void>)[]) => {
    const deps = { confirm: vi.fn(async () => answers.shift()!()), wait: vi.fn(async () => {}) };
    return { deps, verdict: askOidcReturn('tok', deps) };
  };
  const ok = async () => {};
  const fail = (err: unknown) => async () => { throw err; };

  it('à ce navigateur quand le serveur a lu son cookie', async () => {
    const { deps, verdict } = ask([ok]);
    expect(await verdict).toBe('ours');
    expect(deps.confirm).toHaveBeenCalledWith('tok', { timeout: OIDC_GETME_TIMEOUT_MS });
  });

  it('à ce navigateur quand le serveur est trop ancien pour répondre', async () => {
    expect(await ask([fail(httpError(404, { error: 'not_found' }))]).verdict).toBe('ours');
  });

  it('étranger sur tout autre refus, sans réessayer', async () => {
    for (const status of [400, 401, 403, 415]) {
      const { deps, verdict } = ask([fail(httpError(status, {}))]);
      expect(await verdict, String(status)).toBe('foreign');
      expect(deps.confirm).toHaveBeenCalledTimes(1);
    }
  });

  it('réessaie une panne passagère, puis tranche', async () => {
    const { deps, verdict } = ask([fail(networkError()), fail(httpError(502, 'bad gateway')), ok]);
    expect(await verdict).toBe('ours');
    expect(deps.wait.mock.calls.map((c) => (c as unknown[])[0])).toEqual([1000, 2000]);
  });

  it('ne conclut rien quand le serveur reste muet', async () => {
    const { deps, verdict } = ask(Array.from({ length: 5 }, () => fail(networkError())));
    expect(await verdict).toBe('unavailable');
    expect(deps.confirm).toHaveBeenCalledTimes(5);
  });
});

describe('receiveOidcToken — ce que la page fait du jeton', () => {
  const setup2 = (confirm: () => Promise<void>, session: string | null) => ({
    confirm: vi.fn(confirm), wait: vi.fn(async () => {}), currentToken: vi.fn(() => session), sessionEnded: vi.fn(() => false), adopt: vi.fn(), refuse: vi.fn(),
  });
  const foreign = async () => { throw httpError(403, { code: 'foreign_return' }); };

  it('adopte aussitôt, sans rien demander, un jeton prouvé par le cookie', () => {
    const d = setup2(foreign, 'ancienne');
    void receiveOidcToken('tok', true, d);
    // Avant tout `await` : la suite du démarrage lit déjà la bonne session.
    expect(d.adopt).toHaveBeenCalledTimes(1);
    expect(d.confirm).not.toHaveBeenCalled();
  });

  it('jeton étranger, session ouverte : rien ne bouge, rien ne s’affiche', async () => {
    const d = setup2(foreign, 'la mienne');
    await receiveOidcToken('tok', false, d);
    expect(d.adopt).not.toHaveBeenCalled();
    expect(d.refuse).not.toHaveBeenCalled();
  });

  it('jeton étranger, sans session : l’écran de connexion dit que le SSO a échoué', async () => {
    const d = setup2(foreign, null);
    await receiveOidcToken('tok', false, d);
    expect(d.adopt).not.toHaveBeenCalled();
    expect(d.refuse).toHaveBeenCalledWith('foreign_return');
  });

  it('cookie caché par un proxy ou serveur ancien : le retour aboutit', async () => {
    for (const confirm of [async () => {}, async () => { throw httpError(404, { error: 'not_found' }); }]) {
      const d = setup2(confirm, null);
      await receiveOidcToken('tok', false, d);
      expect(d.adopt).toHaveBeenCalledTimes(1);
      expect(d.refuse).not.toHaveBeenCalled();
    }
  });

  it('serveur muet : la session ouverte reste, l’écran de connexion le dit', async () => {
    const down = async () => { throw networkError(); };
    const open = setup2(down, 'la mienne');
    await receiveOidcToken('tok', false, open);
    expect(open.adopt).not.toHaveBeenCalled();
    expect(open.refuse).not.toHaveBeenCalled();
    const closed = setup2(down, null);
    await receiveOidcToken('tok', false, closed);
    expect(closed.refuse).toHaveBeenCalledWith('unavailable');
  });

  it('une connexion faite pendant la question l’emporte', async () => {
    const d = setup2(async () => { d.currentToken.mockReturnValue('mot de passe'); }, null);
    await receiveOidcToken('tok', false, d);
    expect(d.adopt).not.toHaveBeenCalled();
    expect(d.refuse).not.toHaveBeenCalled();
  });

  // Une session morte dans le navigateur : les autres lectures du démarrage
  // reçoivent un 401 et la vident pendant la question. Le bon jeton était jeté.
  it('l’ancienne session tombe pendant la question : le retour aboutit', async () => {
    const d = setup2(async () => { d.currentToken.mockReturnValue(null); d.sessionEnded.mockReturnValue(true); }, 'morte');
    await receiveOidcToken('tok', false, d);
    expect(d.adopt).toHaveBeenCalledTimes(1);
    expect(d.refuse).not.toHaveBeenCalled();
  });

  it('l’ancienne session tombe, jeton étranger ou serveur muet : l’écran de connexion le dit', async () => {
    for (const [fail, said] of [[foreign, 'foreign_return'], [async () => { throw networkError(); }, 'unavailable']] as const) {
      const d = setup2(async () => { d.currentToken.mockReturnValue(null); d.sessionEnded.mockReturnValue(true); await fail(); }, 'morte');
      await receiveOidcToken('tok', false, d);
      expect(d.adopt).not.toHaveBeenCalled();
      expect(d.refuse).toHaveBeenCalledWith(said);
    }
  });

  it('une déconnexion voulue pendant la question l’emporte', async () => {
    const d = setup2(async () => { d.currentToken.mockReturnValue(null); }, 'la mienne');
    await receiveOidcToken('tok', false, d);
    expect(d.adopt).not.toHaveBeenCalled();
    expect(d.refuse).not.toHaveBeenCalled();
  });

  it('l’ancienne session tombe, puis connexion par mot de passe : elle l’emporte', async () => {
    const d = setup2(async () => { d.currentToken.mockReturnValue('mot de passe'); }, 'morte');
    await receiveOidcToken('tok', false, d);
    expect(d.adopt).not.toHaveBeenCalled();
    expect(d.refuse).not.toHaveBeenCalled();
  });
});

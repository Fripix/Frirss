import { createOuterAuthGuard, PROBE_PATH, XHR_HEADERS, type OuterAuthStorage } from '../lib/outerAuth';

/**
 * Le garde du proxy d'accès placé devant FriRSS (issue #47), câblé sur le
 * navigateur. Logique et tests : `src/lib/outerAuth.ts`.
 */
export function sessionStore(): OuterAuthStorage | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    return {
      get: (k) => sessionStorage.getItem(k),
      set: (k, v) => sessionStorage.setItem(k, v),
      remove: (k) => sessionStorage.removeItem(k),
    };
  } catch {
    return null;
  }
}

export const outerAuthGuard = createOuterAuthGuard({
  // `redirect: 'manual'` : une redirection vers l'hôte de connexion n'est pas
  // suivie (la CSP la bloquerait), elle se lit comme `opaqueredirect`.
  probe: async () => {
    const res = await fetch(PROBE_PATH, {
      redirect: 'manual',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { ...XHR_HEADERS },
    });
    return { type: res.type, status: res.status };
  },
  navigate: (url) => window.location.assign(url),
  // Chargés à la demande : les clients axios, importés partout, n'entraînent
  // ainsi ni le store d'interface ni i18n (ni leurs effets au chargement).
  notify: (signIn) => {
    void Promise.all([import('../stores/uiStore'), import('../i18n')]).then(([{ useUiStore }, { default: i18n }]) => {
      useUiStore.getState().pushToast(i18n.t('connection.outerAuthExpired'), {
        tone: 'error',
        action: { label: i18n.t('login.login'), run: signIn },
      });
    });
  },
  online: () => typeof navigator === 'undefined' || navigator.onLine !== false,
  now: () => Date.now(),
  search: () => (typeof location === 'undefined' ? '' : location.search),
  storage: sessionStore(),
});

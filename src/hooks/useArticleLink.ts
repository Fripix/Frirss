import { useEffect, useRef, useState } from 'react';
import i18n from '../i18n';
import { getServers } from '../api/backend';
import { useFeedStore } from '../stores/feedStore';
import { useAuthStore } from '../stores/authStore';
import { useUiStore } from '../stores/uiStore';
import { formatArticleLink, parseArticleLink, takeStashedArticleLink, type ArticleLink } from '../lib/articleLink';
import type { ServerConnection } from '../types';

// Un lien reçu à l'ouverture ne se lit qu'une fois par chargement de page
// (ou de nouveau après une session expirée, voir la déconnexion).
let linkRead = false;
let pending = false;
// L'adresse du lien en attente (`?server=…&article=…`), et son tour : un lien
// relu après une session expirée ne doit pas être réglé par le précédent.
let linkSearch = '';
let linkRun = 0;
// Après une session expirée, la lecture refusée des préférences se termine
// encore (`finally`) : ce signal-là ne vaut pas pour la session suivante.
let prefsFromNextSession = false;

/** Un signal d'App attendu une fois : la suite part dès qu'il est donné. */
function signal() {
  let given = false;
  let waiters: (() => void)[] = [];
  return {
    give(): void {
      given = true;
      const w = waiters;
      waiters = [];
      w.forEach((resolve) => resolve());
    },
    wait(): Promise<void> {
      return given ? Promise.resolve() : new Promise((resolve) => waiters.push(resolve));
    },
    reset(): void {
      given = false;
      waiters = [];
    },
  };
}
const startupView = signal();
const prefsApplied = signal();
// Bascule de serveur en cours : l'ouverture attend le rendu qui l'applique.
let serverWaiter: { target: string; resolve: () => void } | null = null;
// Fait renoncer au lien en attente, sans message (geste du lecteur, déconnexion).
let giveWay: (() => void) | null = null;

/** Le lien cède la place : rien n'est ouvert ni dit. */
class GaveWay extends Error {}

/** Vrai tant qu'un lien d'article reçu à l'ouverture attend d'être suivi. */
export function isArticleLinkPending(): boolean {
  return pending;
}

/**
 * Appelé par `App.tsx` une fois la vue de départ posée. Avant, son
 * `selectView` refermerait l'article ouvert par le lien.
 */
export function markStartupViewReady(): void {
  startupView.give();
}

/**
 * Appelé par `App.tsx` une fois les préférences du compte appliquées (ou leur
 * lecture échouée). Avant, leur `selectView` ou le mode aléatoire feraient
 * abandonner le lien sans un mot — cas d'un navigateur neuf.
 */
export function markPrefsApplied(): void {
  if (prefsFromNextSession && !useAuthStore.getState().backendToken) return;
  prefsFromNextSession = false;
  prefsApplied.give();
}

/** Tests seulement : remet à zéro la lecture du lien. */
export function resetArticleLinkForTests(): void {
  linkRead = false;
  pending = false;
  linkSearch = '';
  prefsFromNextSession = false;
  startupView.reset();
  prefsApplied.reset();
  serverWaiter = null;
  giveWay = null;
}

function notFound(): void {
  useUiStore.getState().pushToast(i18n.t('toast.articleNotFound'), { tone: 'error' });
}

function openFailed(): void {
  useUiStore.getState().pushToast(i18n.t('toast.articleOpenFailed'), { tone: 'error' });
}

/**
 * Le lecteur a ouvert autre chose : un article, un flux, une recherche. La
 * remise à zéro d'une bascule (tout à `null`, recherche vide), le recalage des
 * préférences (`selectView(null, …)`) et le mode aléatoire n'en sont pas.
 */
function isReaderGesture(
  now: ReturnType<typeof useFeedStore.getState>,
  before: ReturnType<typeof useFeedStore.getState>,
): boolean {
  return (now.selectedArticle !== null && now.selectedArticle !== before.selectedArticle)
    || (now.selectedFeed !== null && now.selectedFeed !== before.selectedFeed)
    || (now.searchQuery !== '' && now.searchQuery !== before.searchQuery);
}

/** `until(p)` attend `p`, ou rejette avec `GaveWay` si le lien cède la place avant. */
async function followLink(link: ArticleLink | 'invalid', until: <T>(p: Promise<T>) => Promise<T>): Promise<void> {
  if (link === 'invalid') return notFound();
  // Rien ne bouge avant la vue de départ : sinon la bascule poserait la vue
  // du serveur quitté sur le nouveau.
  await until(startupView.wait());
  // Dès que la liste est à l'écran, le lecteur peut ouvrir autre chose.
  const stopWatching = useFeedStore.subscribe((now, before) => {
    if (isReaderGesture(now, before)) giveWay?.();
  });
  try {
    const activeBefore = String(useAuthStore.getState().activeServerId);
    if (link.server !== null && link.server !== activeBefore) {
      let servers: ServerConnection[];
      try {
        servers = await until(getServers());
      } catch (err) {
        if (err instanceof GaveWay) throw err;
        return openFailed();
      }
      // L'utilisateur a changé de serveur entre-temps : le lien est abandonné.
      if (String(useAuthStore.getState().activeServerId) !== activeBefore) return;
      const target = servers.find((s) => String(s.id) === link.server);
      if (!target) return notFound();
      // Attendre le rendu du nouveau serveur : l'effet de rechargement d'App
      // (`resetAndReload`, qui efface l'article ouvert) passe avant le nôtre.
      const reloaded = new Promise<void>((resolve) => { serverWaiter = { target: link.server!, resolve }; });
      useAuthStore.getState().switchServer({ id: target.id, url: target.url });
      useUiStore.getState().pushToast(i18n.t('toast.serverOpened', { name: target.name || target.url }));
      // À garder même si le test d'ordre ne voit pas son retrait (ordre des
      // microtâches de React 19) : sans lui, rien ne garantit cet ordre.
      await until(reloaded);
    }
    await until(prefsApplied.wait());
  } finally {
    // `openArticleById` ouvre lui-même l'article et voit seul les gestes suivants.
    stopWatching();
  }
  const result = await until(useFeedStore.getState().openArticleById(link.article));
  if (result === 'notFound') notFound();
  else if (result === 'failed') openFailed();
}

/**
 * Recopie l'article ouvert dans l'adresse, d'après l'état des stores. Rien
 * tant qu'un lien attend (l'adresse le garde), rien si l'adresse est déjà la
 * bonne. Remplace l'entrée courante et garde son `history.state`.
 */
function syncAddress(): void {
  const { isAuthenticated, activeServerId, servers } = useAuthStore.getState();
  if (!isAuthenticated || pending) return;
  const articleId = useFeedStore.getState().selectedArticle?.id ?? null;
  const target = formatArticleLink(articleId, activeServerId, servers.length);
  if (target === location.pathname + location.search) return;
  history.replaceState(history.state, '', target);
}

/**
 * Ouvre l'article d'un lien `/?server=…&article=…` reçu au démarrage, puis
 * l'adresse du navigateur montre l'article ouvert, pour qu'on puisse la
 * copier ou la mettre en favori. On remplace l'entrée courante sans jamais en
 * ajouter, et on garde `history.state` tel quel : le geste « retour »
 * d'Android y lit sa profondeur (`frirssDepth`).
 */
export function useArticleLink(): void {
  const articleId = useFeedStore((s) => s.selectedArticle?.id ?? null);
  const activeServerId = useAuthStore((s) => s.activeServerId);
  const serverCount = useAuthStore((s) => s.servers.length);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  // Change quand le lien est réglé : l'adresse se réécrit alors une fois.
  const [linkSettled, setLinkSettled] = useState(0);

  // Déclaré avant l'effet d'adresse : au premier rendu connecté, le lien doit
  // être lu avant que l'adresse ne soit réécrite.
  useEffect(() => {
    if (!isAuthenticated || linkRead) return;
    linkRead = true;
    // Toujours vidé : le lien gardé ne sert qu'une fois.
    const stashed = takeStashedArticleLink();
    const link = parseArticleLink(location.search) ?? (stashed === null ? null : parseArticleLink(stashed));
    if (link === null) return;
    pending = true;
    linkSearch = parseArticleLink(location.search) === null ? (stashed ?? '') : location.search;
    const run = ++linkRun;
    const gaveWay = new Promise<never>((_, reject) => { giveWay = () => reject(new GaveWay()); });
    gaveWay.catch(() => {}); // seulement lu par `until`
    const until = <T,>(p: Promise<T>) => Promise.race([p, gaveWay]);
    void followLink(link, until)
      .catch((err) => { if (!(err instanceof GaveWay)) openFailed(); })
      .finally(() => {
        if (run !== linkRun) return;
        pending = false;
        giveWay = null;
        serverWaiter = null;
        setLinkSettled((n) => n + 1);
      });
  }, [isAuthenticated]);

  // Déconnexion voulue : l'adresse oublie l'article, et un lien en attente
  // aussi. Sinon l'écran de connexion le garderait, et le compte suivant le
  // rouvrirait. Session expirée (premier 401) : le lecteur n'a rien demandé,
  // l'adresse garde le lien, relu une fois reconnecté.
  const wasAuthenticated = useRef(isAuthenticated);
  useEffect(() => {
    if (wasAuthenticated.current && !isAuthenticated) {
      const wasPending = pending;
      giveWay?.();
      if (useAuthStore.getState().sessionEnded) {
        // Un lien gardé (connexion externe) n'était pas dans l'adresse.
        if (wasPending && location.search !== linkSearch) {
          history.replaceState(history.state, '', '/' + linkSearch);
        }
        linkRead = false;
        // La nouvelle session attend de nouveau sa vue de départ et ses préférences.
        startupView.reset();
        prefsApplied.reset();
        prefsFromNextSession = true;
        serverWaiter = null;
      } else if (location.pathname + location.search !== '/') {
        history.replaceState(history.state, '', '/');
      }
    }
    wasAuthenticated.current = isAuthenticated;
  }, [isAuthenticated]);

  useEffect(() => {
    if (serverWaiter && String(activeServerId) === serverWaiter.target) {
      const { resolve } = serverWaiter;
      serverWaiter = null;
      resolve();
    }
  }, [activeServerId]);

  // Pendant une bascule de serveur demandée par un lien, l'adresse peut
  // montrer un instant `/?server=<nouveau>&article=<ancien>` : `resetAndReload`
  // ferme aussitôt l'article et l'adresse suit. Sans conséquence.
  useEffect(syncAddress, [articleId, activeServerId, serverCount, isAuthenticated, linkSettled]);

  // Android : un article fermé dans l'app (bouton, glissé, Échap) rend son
  // entrée par `history.go(-1)`, qui ramène sur l'entrée de la liste. Or
  // l'adresse l'avait réécrite à l'ouverture, et l'article est déjà fermé :
  // l'effet ci-dessus ne repasse pas. On recale donc l'adresse à chaque
  // `popstate`, après celui des couches (une microtâche plus tard).
  useEffect(() => {
    if (!isAuthenticated) return;
    const onPop = () => queueMicrotask(syncAddress);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [isAuthenticated]);
}

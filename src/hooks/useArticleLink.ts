import { useEffect, useState } from 'react';
import i18n from '../i18n';
import { getServers } from '../api/backend';
import { useFeedStore } from '../stores/feedStore';
import { useAuthStore } from '../stores/authStore';
import { useUiStore } from '../stores/uiStore';
import { formatArticleLink, parseArticleLink, takeStashedArticleLink, type ArticleLink } from '../lib/articleLink';
import type { ServerConnection } from '../types';

// Un lien reçu à l'ouverture ne se lit qu'une fois par chargement de page.
let linkRead = false;
let pending = false;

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
  prefsApplied.give();
}

/** Tests seulement : remet à zéro la lecture du lien. */
export function resetArticleLinkForTests(): void {
  linkRead = false;
  pending = false;
  startupView.reset();
  prefsApplied.reset();
  serverWaiter = null;
}

function notFound(): void {
  useUiStore.getState().pushToast(i18n.t('toast.articleNotFound'), { tone: 'error' });
}

function openFailed(): void {
  useUiStore.getState().pushToast(i18n.t('toast.articleOpenFailed'), { tone: 'error' });
}

async function followLink(link: ArticleLink | 'invalid'): Promise<void> {
  if (link === 'invalid') return notFound();
  const activeBefore = String(useAuthStore.getState().activeServerId);
  if (link.server !== null && link.server !== activeBefore) {
    let servers: ServerConnection[];
    try {
      servers = await getServers();
    } catch {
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
    await reloaded;
  }
  await Promise.all([startupView.wait(), prefsApplied.wait()]);
  const result = await useFeedStore.getState().openArticleById(link.article);
  if (result === 'notFound') notFound();
  else if (result === 'failed') openFailed();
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
    void followLink(link).finally(() => {
      pending = false;
      setLinkSettled((n) => n + 1);
    });
  }, [isAuthenticated]);

  useEffect(() => {
    if (serverWaiter && String(activeServerId) === serverWaiter.target) {
      const { resolve } = serverWaiter;
      serverWaiter = null;
      resolve();
    }
  }, [activeServerId]);

  useEffect(() => {
    if (!isAuthenticated || isArticleLinkPending()) return;
    const target = formatArticleLink(articleId, activeServerId, serverCount);
    if (target === location.pathname + location.search) return;
    history.replaceState(history.state, '', target);
  }, [articleId, activeServerId, serverCount, isAuthenticated, linkSettled]);
}

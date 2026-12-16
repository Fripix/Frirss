import { useEffect } from 'react';
import { useFeedStore } from '../stores/feedStore';
import { useAuthStore } from '../stores/authStore';
import { formatArticleLink } from '../lib/articleLink';

/**
 * Vrai tant qu'un lien d'article reçu à l'ouverture attend d'être suivi.
 * Faux pour l'instant : la lecture du lien arrive dans une étape suivante.
 */
export function isArticleLinkPending(): boolean {
  return false;
}

/**
 * L'adresse du navigateur montre l'article ouvert (`/?article=…`), pour qu'on
 * puisse la copier ou la mettre en favori. On remplace l'entrée courante sans
 * jamais en ajouter, et on garde `history.state` tel quel : le geste « retour »
 * d'Android y lit sa profondeur (`frirssDepth`).
 */
export function useArticleLink(): void {
  const articleId = useFeedStore((s) => s.selectedArticle?.id ?? null);
  const activeServerId = useAuthStore((s) => s.activeServerId);
  const serverCount = useAuthStore((s) => s.servers.length);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  useEffect(() => {
    if (!isAuthenticated || isArticleLinkPending()) return;
    const target = formatArticleLink(articleId, activeServerId, serverCount);
    if (target === location.pathname + location.search) return;
    history.replaceState(history.state, '', target);
  }, [articleId, activeServerId, serverCount, isAuthenticated]);
}

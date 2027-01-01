import type { TFunction } from 'i18next';
import type { Article } from '../types';
import { useUiStore } from '../stores/uiStore';
import { articleTitle } from './articleTitle';

/** Le système sait-il partager ? Sinon, `shareArticle` copie le lien. */
export const canShare = (): boolean => typeof navigator !== 'undefined' && typeof navigator.share === 'function';

/** Partager un article par le système, ou copier son lien là où il ne sait pas. */
export async function shareArticle(article: Article, t: TFunction): Promise<void> {
  if (!article.url) return;
  const { pushToast } = useUiStore.getState();
  try {
    if (canShare()) {
      await navigator.share({ title: articleTitle(article, t), url: article.url });
      return;
    }
    await navigator.clipboard.writeText(article.url);
    pushToast(t('toast.linkCopied'));
  } catch (err) {
    // Un partage refusé par l'utilisateur n'est pas une erreur à annoncer.
    if (err instanceof DOMException && err.name === 'AbortError') return;
    pushToast(t('toast.copyFailed'), { tone: 'error' });
  }
}

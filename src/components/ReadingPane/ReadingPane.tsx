import { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback, type ReactNode, type Ref, type CSSProperties, type FormEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { isOffline } from '../../lib/network';
import { effectiveAutoExtract } from '../../lib/effectiveAutoExtract';
import { isExtractableUrl, worthAutoExtracting } from '../../lib/extractFailures';
import { useTranslation } from 'react-i18next';
import { keyLabel } from '../../lib/keyLabel';
import { edgeInsets } from '../../lib/clampToViewport';
import { shownTags } from '../../lib/feedTags';
import { createPortal, flushSync } from 'react-dom';
import { useFeedStore, READ_LATER_LABEL } from '../../stores/feedStore';
import { useThemeStore } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';
import i18n from '../../i18n';
import { serverViewKey } from '../../lib/feedOverride';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { buildArticleBody, displayedHtml, readingMinutes } from '../../lib/articleBody';
import { classifyArrivedImages, watchTallImages } from '../../lib/tallImage';
import { autoExtractComing, declaredLanguageContradicted, extractShown, readingBodyKind, showsSkeleton, showsReadingTime } from '../../lib/readingBody';
import { displayAuthor } from '../../lib/articleAuthor';
import ReadingProgress from './ReadingProgress';
import { pageArticle, PAGE_ARTICLE_EVENT, type PageArticle } from '../../lib/pageArticle';
import { restoreReadingSpot, trackReadingSpot } from '../../lib/readingSpot';
import type { Article } from '../../types';
import { articleTitle } from '../../lib/articleTitle';
import type { ExtractedContent } from '../../utils/extractContent';
import { peekExtract, getExtract, getOutdatedExtract, putExtract, revalidateIfStale } from '../../lib/extractCache';
import { revealScrollTop } from '../../lib/listScroll';
import { scrollsHorizontallyWithin } from '../../lib/horizontalScroller';
import { prefersReducedMotion } from '../../lib/reducedMotion';
import { createVelocityTracker, releaseDuration, rubberBand, swipeOutcome } from '../../lib/swipeGesture';
import { isFocusToggleTarget } from '../../lib/readingFocus';
import { focusSidebar } from '../../lib/focusSidebar';
import { articleVideoRef, facadeMarkup, youtubeThumbnail } from '../../lib/youtube';
import { READ_LATER_PREFIX, STARRED_PREFIX } from '../../lib/savedCategories';
import { nameOf, nameOwners, takenBy } from '../../lib/labelNames';
import NameRefusal from '../NameRefusal';
import { readableTextOn } from '../../lib/readableText';
import { planHeroWarm, runHeroWarm } from '../../lib/heroWarm';
import { rememberImageSize } from '../../lib/imageAspect';
import { formatArticleDate } from '../../utils/dates';
import { IMAGE_CACHE_NAME, PREPARED_IMAGE_CACHE_NAME } from '../../lib/storageEstimate';
import SavedCategoryPicker from '../ArticleList/SavedCategoryPicker';
import BottomSheet from '../BottomSheet';
import FeedFavicon from '../FeedFavicon';
import SummarizePill, { SummarizeIcon } from './SummarizePill';
import AiSummary, { type AiSummaryProps } from './AiSummary';
import { fillSwipeGhost, removeSwipeGhost, type GhostAi, type GhostLabel } from './swipeGhost';
import { expandOnFirstSummary } from './aiPanelExpand';
import ArticleEnd from './ArticleEnd';
import { useAiStore, aiEnabled } from '../../stores/aiStore';
import { requestAiSummary, requestAiTranslation, saveToInstapaper, instapaperErrorCode, type AiSummaryResult, type AiProviderView } from '../../api/backend';
import { useInstapaperStore, instapaperConnected, INSTAPAPER_SAVE_EVENT } from '../../stores/instapaperStore';
import { instapaperErrorKey } from '../../lib/instapaperErrors';
import { useAuthStore } from '../../stores/authStore';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { stripMediaForSummary, fitSummaryPayload } from '../../lib/aiPayload';
import { mathAsPlain } from '../../lib/mathText';
import { aiErrorMessage } from '../../lib/aiErrorKey';
import { nextProvider } from '../../lib/aiRetry';
import { sharedSummaryRequest, sharedTranslationRequest, summaryRequestKey, summaryTranslationKey } from './aiPending';
import { AI_LANGUAGES, isAiLanguage, languageName, sameLanguage, targetLanguage, type AiLanguage } from '../../lib/aiLanguages';
import { languageTag } from '../../lib/languageTag';
import { aiRouting } from '../../lib/aiRouting';
import { autoFor, panelFor } from '../../lib/aiAuto';
import { useArticleTranslation, plainText, type TranslateChoice } from './useArticleTranslation';
import { AI_TRANSLATE_PROBE, AI_SUMMARIZE_PROBE, answerTranslateProbe } from '../../lib/aiTranslateProbe';
import TranslateMenu from './TranslateMenu';
import { useLongPress } from '../../hooks/useLongPress';
import { useBackLayer } from '../../hooks/useAndroidBack';
import { useToolbarFold } from '../../hooks/useToolbarFold';
import ReadLaterIcon from '../ReadLaterIcon';
import { useToolbarShown } from '../../hooks/useToolbarShown';
import { separatorsBefore } from '../../lib/toolbarItems';
import { useToolbarCommands, type ToolbarOffer } from '../../lib/toolbarCommands';
import axios from 'axios';
import { safeHref } from '../../lib/safeHref';
import { openExternal } from '../../lib/openExternal';
import { followInPageAnchor } from '../../lib/inPageAnchor';
import { footnoteOf } from '../../lib/footnote';
import { extractReason } from '../../lib/extractReason';
import NoteBubble from './NoteBubble';
import { useMenuKeys } from '../../hooks/useMenuKeys';
import { clampReadingBody, READING_BODY_BOUNDS } from '../../lib/readingFontSize';
// extractFullContent is loaded on demand (code-split) — see handleExtract.

// Référence stable : un `?? []` dans le sélecteur zustand en créerait une neuve à
// chaque lecture (config encore nulle) et boucle en « maximum update depth ».
const NO_AI_PROVIDERS: AiProviderView[] = [];
const NO_AI_TRANSLATION: AiSummaryProps['translation'] = { status: 'idle', text: null, lang: null, error: null };
// Temps passé sur un article avant que son résumé automatique ne parte (spec
// §8 : la demande est « annulée si l'article change »).
const AUTO_SUMMARY_DELAY_MS = 1000;
// Les 28 langues de « Traduire en… », dans l'ordre de la liste (le menu les trie).
const TRANSLATE_LANGUAGES = [...AI_LANGUAGES];

// Body placeholder shown while an auto-extract feed loads the full text.
// La prop d'injection est un objet de MODULE, pas un littéral dans le JSX :
// React 19 réécrit `innerHTML` dès que l'objet `dangerouslySetInnerHTML`
// change d'identité, même à contenu identique (voir `src/lib/articleBody.ts`).
const SKELETON_HTML =
  '<div class="reading-skeleton">' +
    '<div class="rs-img"></div>' +
    ['96%', '88%', '92%', '70%', '90%', '85%', '94%', '60%']
      .map((w) => `<div class="rs-line" style="width:${w}"></div>`)
      .join('') +
  '</div>';
const SKELETON_PROP = { __html: SKELETON_HTML };

/**
 * L'image est-elle déjà en cache — gardée à l'affichage ou préparée pour le
 * hors ligne (les deux caches que lit la route d'images du service worker) ?
 *
 * `caches.match(url, { cacheName })` plutôt que `caches.open()` : la seconde
 * CRÉERAIT le cache s'il n'existe pas encore. `caches` est absent de jsdom et
 * d'un contexte non sécurisé — l'absence vaut « non », jamais une erreur.
 */
async function isImageCached(url: string): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    return !!(await caches.match(url, { cacheName: IMAGE_CACHE_NAME }))
      || !!(await caches.match(url, { cacheName: PREPARED_IMAGE_CACHE_NAME }));
  } catch {
    return false;
  }
}

/**
 * Charger une image **exactement comme le rendu le ferait** : en affectant
 * `src` sur un élément `<img>` détaché. La requête porte alors
 * `destination === 'image'`, donc la route Workbox la met en cache — ce qu'un
 * `fetch()` programmatique ne produit pas, et que la CSP (`connect-src 'self'`)
 * bloquerait de toute façon en cross-origin.
 *
 * Renvoie les dimensions naturelles mesurées, ou `null` si l'image a échoué —
 * ce qu'un hébergeur qui refuse le lien direct fait couramment.
 *
 * Le délai de garde n'annule rien : il rend seulement sa place au runner. Une
 * requête qui ne répond jamais immobiliserait sinon l'une des deux voies pour
 * la durée de la session, et chaque article traversé en laisserait une de plus.
 */
const WARM_IMAGE_TIMEOUT = 10_000;

function warmImage(url: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') { resolve(null); return; }
    const img = new Image();
    let done = false;
    const finish = (value: { width: number; height: number } | null) => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      img.onload = null;
      img.onerror = null;
      resolve(value);
    };
    const guard = setTimeout(() => finish(null), WARM_IMAGE_TIMEOUT);
    img.decoding = 'async';
    img.onload = () => finish({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => finish(null);
    img.src = url;
  });
}

interface SwipeTouch {
  startX?: number;
  startY?: number;
  decided?: boolean;
  active?: boolean;
  preview?: HTMLDivElement | null;
  previewSide?: number;
  adj?: Article;
  /** Où le doigt s'est posé : un bloc qui défile de côté y garde son geste (M-11). */
  origin?: Element | null;
  /** Course du doigt au moment où le sens du geste a été décidé : le contenu
   *  part de sa place au lieu de sauter de ces quelques pixels. */
  offset?: number;
  /** Course du doigt depuis ce moment, signée. */
  travel?: number;
  /** Y a-t-il un article après / avant celui-ci ? Lu une fois, à la décision. */
  hasNext?: boolean;
  hasPrev?: boolean;
  /** Doigt posé pendant l'animation du geste précédent : le geste commencera
   *  au premier mouvement qui suit, au lieu d'être perdu. */
  waiting?: boolean;
}

/** Le nom du flux au-dessus du titre ; un bouton quand il mène quelque part. */
function SourceName({ name, onOpen }: { name: string; onOpen?: () => void }) {
  const look = {
    dir: 'auto',
    title: name,
    className: `text-xs font-semibold uppercase tracking-wide min-w-0 truncate text-start${onOpen ? ' source-link' : ''}`,
    style: { color: 'var(--list-source)' },
  } as const;
  return onOpen ? <button type="button" onClick={onOpen} {...look}>{name}</button> : <span {...look}>{name}</span>;
}

interface ReadingPaneProps {
  showBack?: boolean;
}

/** Deux serveurs numérotent chacun leurs articles. */
const spotKey = (articleId: string) => serverViewKey(useAuthStore.getState().activeServerId, articleId);

/** Remet l'article où on l'avait laissé, sur cet appareil ou un autre, et le dit. */
function resumeReading(box: HTMLElement, id: string) {
  const past = useUiStore.getState().readingSpots[spotKey(id)];
  return restoreReadingSpot(box, id, typeof past?.count === 'number' ? past : undefined, () => {
    useUiStore.getState().pushToast(i18n.t('readingPane.resumed'), {
      action: { label: i18n.t('readingPane.fromStart'), run: () => { if (useFeedStore.getState().selectedArticle?.id === id) box.scrollTop = 0; } },
    });
  });
}

export default function ReadingPane({ showBack }: ReadingPaneProps) {
  const { t, i18n } = useTranslation();
  const { selectedArticle, selectArticle, toggleRead, toggleStar, toggleReadLater, categoryIds, folderIds, selectNextArticle, selectPrevArticle } = useFeedStore();
  const theme = useThemeStore((s) => s.theme);
  const getLabelColor = useThemeStore((s) => s.getLabelColor);
  const setFontSize = useThemeStore((s) => s.setFontSize);
  const feedSettings = useUiStore((s) => s.feedSettings);
  // L'infobulle d'« Ouvrir l'original » donne la touche réelle : « (O) » en dur restait
  // faux une fois le raccourci réassigné.
  const openOriginalKey = useUiStore((s) => s.shortcuts.openOriginal);
  const autoExtractDefault = useUiStore((s) => s.autoExtractDefault);
  const readingFocus = useUiStore((s) => s.readingFocus);
  // Le même que la flèche bas et le balayage (`selectNextArticle`).
  const nextInList = useFeedStore((s) => {
    const at = s.selectedArticle ? s.articles.findIndex((a) => a.id === s.selectedArticle?.id) : -1;
    return s.articles[at + 1] ?? null;
  });
  // L'icône du flux dans l'en-tête de l'article suit celle de la liste (#38) :
  // coupée dans la liste, elle l'est aussi ici.
  const showListFavicons = useUiStore((s) => s.showListFavicons);
  const sidebarVisible = useUiStore((s) => s.sidebarVisible);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const inlineVideos = useUiStore((s) => s.inlineVideos);
  const limitReadingColumn = useUiStore((s) => s.limitReadingColumn);
  const readingColumnWidth = useUiStore((s) => s.readingColumnWidth);
  // Which saved-category picker is open (null = none).
  const [filing, setFiling] = useState<{ prefix: string; x: number; y: number } | null>(null);
  const toggleReadingFocus = useUiStore((s) => s.toggleReadingFocus);
  const setReadingFocus = useUiStore((s) => s.setReadingFocus);
  const mobileReadingFontSize = useUiStore((s) => s.mobileReadingFontSize);
  const setMobileReadingFontSize = useUiStore((s) => s.setMobileReadingFontSize);
  const bodySize = parseInt(theme.fontSizes['reading-body']) || 14;

  // Partager / copier le lien. Le volet ne proposait que « ouvrir l'original » :
  // dans la PWA iOS installée, envoyer un article à quelqu'un obligeait à
  // l'ouvrir d'abord dans Safari. `navigator.share` là où il existe, le
  // presse-papiers partout ailleurs.
  // L'URL brute est partagée ou copiée telle quelle, sans `safeHref` : ni
  // `navigator.share` ni le presse-papiers ne l'exécutent — ce sont un `href`
  // et `window.open` qui le feraient, et ceux-là sont filtrés.
  const pushToast = useUiStore((s) => s.pushToast);
  const dismissToast = useUiStore((s) => s.dismissToast);
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const shareArticle = useCallback(async (article: Article) => {
    if (!article.url) return;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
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
  }, [pushToast, t]);

  // « Enregistrer sur Instapaper » : seulement si le compte a branché son jeton
  // (Préférences → Compte). Le serveur fait l'appel ; le navigateur ne parle
  // qu'à FriRSS. Une adresse `http(s)` seulement, comme « Ouvrir l'original ».
  const instapaperOn = useInstapaperStore(instapaperConnected);
  const openPreferencesFromPane = useThemeStore((s) => s.openPreferences);
  // L'article en cours d'envoi : un second clic pendant l'appel ne repart pas.
  const [instapaperSaving, setInstapaperSaving] = useState<string | null>(null);
  const instapaperSavingRef = useRef<string | null>(null);
  const saveArticleToInstapaper = useCallback(async (article: Article) => {
    const url = safeHref(article.url);
    if (!url || instapaperSavingRef.current) return;
    instapaperSavingRef.current = article.id;
    setInstapaperSaving(article.id);
    try {
      // Le titre brut, pas « Sans titre » : vide, Instapaper le devine lui-même.
      await saveToInstapaper(url, article.title ?? '');
      pushToast(t('instapaper.saved'));
    } catch (err) {
      const code = instapaperErrorCode(err);
      const fixInPrefs = code === 'token_invalid' || code === 'not_connected' || code === 'forbidden';
      pushToast(t(instapaperErrorKey(code)), {
        tone: 'error',
        ...(fixInPrefs ? { action: { label: t('instapaper.openSettings'), run: () => openPreferencesFromPane('account') } } : {}),
      });
      // Jeton oublié ailleurs (autre appareil) : l'état local suit le serveur.
      if (code === 'not_connected') void useInstapaperStore.getState().load();
    } finally {
      instapaperSavingRef.current = null;
      setInstapaperSaving(null);
    }
  }, [pushToast, t, openPreferencesFromPane]);

  // Full content extraction state
  const [extractedContent, setExtractedContent] = useState<ExtractedContent | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  // L'erreur vient-elle de l'extraction AUTOMATIQUE ? Elle se dit alors en une
  // ligne discrète sous l'article, pas en bandeau rouge (idée T2-2).
  const [extractErrorAuto, setExtractErrorAuto] = useState(false);
  // L'article dont « Réessayer » de cette ligne discrète a relancé
  // l'extraction : l'échec de la nouvelle tentative se dit à la même place
  // (`role="alert"`), pas en bandeau tout en haut, loin du clic.
  const [inlineRetryFor, setInlineRetryFor] = useState<string | null>(null);
  const lastExtractedId = useRef<string | null>(null);
  // Article dont une extraction réseau est EN COURS. La garde de
  // `handleExtract` le lit, pas l'état `extracting` : au rendu qui suit un
  // changement d'article, la fermeture voit encore le `true` du précédent (sa
  // remise à zéro n'arrive qu'au rendu d'après), et l'extraction automatique
  // du nouvel article était ignorée sans retour — ni extrait, ni erreur, ni
  // résumé automatique, qui attend l'une ou l'autre. Par article : l'arrivée
  // tardive de A ne libère pas la garde de B.
  const extractingId = useRef<string | null>(null);
  // Article auquel appartiennent `extractedContent` / `extractError`. EN ÉTAT,
  // posé dans le même lot que ce qu'il qualifie : au rendu qui suit un
  // changement d'article, ces deux-là sont encore ceux du précédent, et un
  // `useRef` (`lastExtractedId`) a déjà pris l'avance. Le résumé automatique
  // ne doit pas apparier l'extrait de A avec l'id de B.
  const [extractFor, setExtractFor] = useState<string | null>(null);
  // L'article dont un « Article complet » a été demandé, posé dès la demande :
  // `extracting` ne l'est qu'après la lecture du cache local, et un résumé
  // automatique pouvait partir sur l'aperçu dans l'intervalle.
  const [extractAskedFor, setExtractAskedFor] = useState<string | null>(null);
  // L'article dont le lecteur a demandé lui-même l'article complet (bouton,
  // palette, « Réessayer ») : sa demande passe outre la garde L-04, qui
  // n'écarte un extrait trop court que de l'extraction automatique. Sans elle,
  // « Article complet » ne changeait rien à l'écran et le bouton passait
  // pourtant à « Contenu RSS » (relecture 1.9.0).
  const [extractForcedFor, setExtractForcedFor] = useState<string | null>(null);
  const extractForced = !!selectedArticle && extractForcedFor === selectedArticle.id;
  // L'extrait est-il ce que le volet montre ? Le bouton et la palette disent
  // ce qui est réellement affiché, pas seulement qu'un extrait existe.
  // Mémorisé : la décision lit tout le texte (5,5 ms sur 170 Ko), et chaque
  // pas de la barre de progression de lecture re-rend le volet.
  const rssContent = selectedArticle?.content;
  const extractedHtml = extractedContent?.content;
  const showingExtract = useMemo(
    () => extractedHtml !== undefined && extractShown(rssContent, extractedHtml, extractForced),
    [rssContent, extractedHtml, extractForced],
  );
  // La langue que la page de l'extrait déclare, revérifiée (elle vient
  // d'IndexedDB), et écartée quand le texte la dément nettement (un gabarit
  // figé sur `lang="en"` au-dessus d'un billet français). Mémorisée : la
  // vérification lit le début du texte.
  const extractLang = extractedContent?.lang;
  const pageLang = useMemo(() => {
    const tag = languageTag(extractLang);
    return tag && extractedHtml !== undefined && !declaredLanguageContradicted(tag, extractedHtml) ? tag : undefined;
  }, [extractLang, extractedHtml]);

  // Résumé IA — un état par article affiché ; remis à zéro quand il change.
  const aiOn = useAiStore(aiEnabled);
  const aiProviders = useAiStore((s) => s.config?.providers) ?? NO_AI_PROVIDERS;
  // La boîte « Résumé IA » que le rendu montrera pour un article voisin : lue
  // par le fantôme du balayage, mise à jour après chaque rendu (`swipeGhost`).
  const ghostAiRef = useRef<(adj: Article) => GhostAi | null>(() => null);
  const [aiStatus, setAiStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [aiResult, setAiResult] = useState<AiSummaryResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  // Le fournisseur que le serveur nomme dans l'erreur du résumé : « Réessayer avec… ».
  const [aiErrorProvider, setAiErrorProvider] = useState<number | undefined>(undefined);
  const aiInFlight = useRef<string | null>(null);
  const aiRatio = useUiStore((s) => s.aiSummaryRatio);
  const aiAutoSummary = useUiStore((s) => s.aiAutoSummary);
  const aiCategoryAutoSummary = useUiStore((s) => s.aiCategoryAutoSummary);
  const aiCategoryAutoTranslate = useUiStore((s) => s.aiCategoryAutoTranslate);
  const aiAutoSummaryTranslate = useUiStore((s) => s.aiAutoSummaryTranslate);
  const aiCategoryAutoSummaryTranslate = useUiStore((s) => s.aiCategoryAutoSummaryTranslate);
  const aiPanelAlways = useUiStore((s) => s.aiPanelAlways);
  const aiCategoryPanel = useUiStore((s) => s.aiCategoryPanel);
  const subscriptions = useFeedStore((s) => s.subscriptions);
  const selectedFeedId = useFeedStore((s) => s.selectedFeed?.id);
  const autoSummarisedId = useRef<string | null>(null);
  const autoTranslatedId = useRef<string | null>(null);
  // Le dernier résumé traduit automatiquement : une fois par résumé reçu, si
  // bien que « Texte source » ne relance rien, et qu'un nouveau résumé
  // (« Résumer avec X », « Régénérer ») est traduit à son tour.
  const autoSummaryTranslatedFor = useRef<AiSummaryResult | null>(null);
  // L'article auquel appartient `aiResult`. Au premier rendu après un
  // changement d'article, le résumé affiché est encore celui de l'article
  // quitté (sa remise à zéro n'est que programmée) : sans cette garde, la
  // traduction automatique l'envoyait pour le nouvel article — un appel que
  // personne n'avait demandé, et le texte de l'un affiché sur l'autre.
  const aiResultFor = useRef<string | null>(null);
  // Une demande faite pendant l'extraction de l'article complet attend
  // l'extrait (`waitingForBody`) : partie sur l'aperçu du flux, elle donnait un
  // résumé du chapô ou une traduction jetée à l'arrivée de l'extrait — un
  // appel perdu, peut-être payant. Elle est rejouée, une fois, avec les
  // fonctions du rendu courant. Une place par sorte — un résumé ET une
  // traduction peuvent attendre ensemble —, vidées au changement d'article.
  const waitingForBodyRef = useRef(false);
  const [note, setNote] = useState<{ anchor: HTMLElement; html: string; articleId?: string } | null>(null);
  const closeNote = useCallback(() => setNote(null), []);
  const deferredSummary = useRef<{ providerId?: number; regenerate?: boolean } | null>(null);
  const deferredTranslate = useRef<{ choice?: TranslateChoice } | null>(null);
  const [translateQueued, setTranslateQueued] = useState(false);
  // Traduction du résumé affiché. `aiTranslationSeq` désigne la demande dont
  // la réponse est encore attendue : changer d'article, recevoir un autre
  // résumé ou revenir au texte source l'incrémente, et une réponse d'une
  // demande antérieure est ignorée.
  const [aiTranslation, setAiTranslation] = useState<AiSummaryProps['translation']>(NO_AI_TRANSLATION);
  const aiTranslationSeq = useRef(0);
  const aiTranslationLanguage = useUiStore((s) => s.aiTranslationLanguage);
  const aiTargetLang: AiLanguage = aiTranslationLanguage === 'ui' ? targetLanguage(i18n.language) : aiTranslationLanguage;
  const isAdmin = useAuthStore((s) => s.backendUser?.role === 'admin');
  const online = useOnlineStatus();
  // Aucun fournisseur utilisable pour cet utilisateur : une pastille qui ne
  // rendrait que « Aucun fournisseur disponible » n'a rien à faire à l'écran.
  const aiUsable = aiOn && aiProviders.some((p) => p.available);

  useEffect(() => {
    setAiStatus('idle'); setAiResult(null); setAiError(null); setAiErrorProvider(undefined); aiInFlight.current = null;
    setAiTranslation(NO_AI_TRANSLATION); aiTranslationSeq.current++;
    // Le résumé automatique est « une fois par VISITE » : le résumé qu'on vient
    // d'effacer doit pouvoir repartir si l'on revient sur cet article. Déclaré
    // avant l'effet de déclenchement, qui le repose dans la même passe. Même
    // règle pour la traduction automatique.
    autoSummarisedId.current = null;
    autoTranslatedId.current = null;
    aiResultFor.current = null;
    deferredSummary.current = null;
    deferredTranslate.current = null;
    setTranslateQueued(false);
  }, [selectedArticle?.id]);

  const [readSettingsOpen, setReadSettingsOpen] = useState(false); // mobile text-size popover
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const slideDirRef = useRef<string | null>(null); // mirrors slideDir state for use in effects

  // Reset extraction state when article changes. If we already have the
  // extracted content cached (e.g. returning to a previously-read article),
  // show it immediately — no null flash, no re-extraction delay.
  useEffect(() => {
    const id = selectedArticle?.id;
    if (!id || id === lastExtractedId.current) return;
    const cached = peekExtract(id);
    if (cached) {
      lastExtractedId.current = id;
      setExtractedContent(cached);
      setExtractFor(id);
    } else {
      setExtractedContent(null);
      setExtractFor(null);
      // L'extrait affiché vient d'être effacé : `lastExtractedId` ne désigne
      // plus rien à l'écran. Le garder ferait sortir ce même effet en tête au
      // retour sur cet article (A → B sans extrait → A) : ni extrait affiché,
      // ni extraction relancée, ni résumé automatique, qui attend l'extraction.
      lastExtractedId.current = null;
    }
    setExtractError(null);
    setExtracting(false);
    setExtractForcedFor(null);
    setInlineRetryFor(null);
    // Une demande d'extrait ne vaut que tant que son extraction tourne : ratée
    // ou évincée du cache pendant qu'on lisait ailleurs, elle faisait attendre
    // pour toujours toute demande au retour (`waitingForBody`).
    setExtractAskedFor(extractingId.current === id ? id : null);
  }, [selectedArticle?.id]);

  // Appareil qu'on tourne : le volet est recréé, la lecture reprend où elle en
  // était (`lib/readingSpot.ts`).
  useEffect(() => {
    const id = selectedArticle?.id;
    const box = scrollContainerRef.current;
    if (!id || !box) return;
    const key = spotKey(id);
    return trackReadingSpot(box, id, () => useFeedStore.getState().selectedArticle?.id === id, {
      known: () => useUiStore.getState().readingSpots[key],
      keep: (mark) => useUiStore.getState().setReadingSpot(key, mark),
    });
  }, [selectedArticle?.id]);

  // Barre d'espace (`useKeyboardNav`). Tenue, elle descend sans passer au suivant.
  useEffect(() => {
    const onPage = (e: Event) => {
      const { up, repeat } = (e as CustomEvent<PageArticle>).detail;
      const box = scrollContainerRef.current;
      // Article complet encore attendu : l'extrait tient à l'écran, ce n'est pas la fin.
      if (box && !pageArticle(box, up) && !up && !repeat && !waitingForBodyRef.current) useFeedStore.getState().selectNextArticle();
    };
    window.addEventListener(PAGE_ARTICLE_EVENT, onPage);
    return () => window.removeEventListener(PAGE_ARTICLE_EVENT, onPage);
  }, []);

  // Article change — fade animation on tap, no animation on swipe
  const prevArticleIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedArticle?.id) return;
    let releaseSpot: (() => void) | undefined;
    if (!slideDirRef.current) {
      // Tap: trigger fade-in animation + scroll to top
      const el = articleRef.current;
      if (el) {
        // Sens du mouvement : l'animation était un fondu d'opacité pur, sans
        // déplacement — rien ne disait qu'on avançait dans une liste, ni dans
        // quel sens. Un article situé plus haut dans la liste entre par le
        // haut. Position inconnue (recherche, ouverture directe) : on garde le
        // sens par défaut plutôt que d'inventer un mouvement.
        const list = useFeedStore.getState().articles;
        const from = list.findIndex((a) => a.id === prevArticleIdRef.current);
        const to = list.findIndex((a) => a.id === selectedArticle.id);
        el.dataset.enter = from >= 0 && to >= 0 && to < from ? 'up' : 'down';
        el.classList.remove('article-enter');
        void el.offsetWidth; // force reflow to re-trigger animation
        el.classList.add('article-enter');
      }
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
        releaseSpot = resumeReading(scrollContainerRef.current, selectedArticle.id);
      }
    }
    prevArticleIdRef.current = selectedArticle.id;
    // Swipe: scroll + animation handled by the swipe handler
    return releaseSpot;
  }, [selectedArticle?.id]);

  // Auto-extract for feeds with autoExtract enabled
  useEffect(() => {
    if (!selectedArticle?.url || !selectedArticle?.sourceId) return;
    if (lastExtractedId.current === selectedArticle.id) return;
    // Jamais une vidéo YouTube : elle n'a pas d'article à extraire (L-03).
    const autoExtract = effectiveAutoExtract(autoExtractDefault, feedSettings, selectedArticle.sourceId)
      && isExtractableUrl(selectedArticle.url);
    if (autoExtract) {
      const timer = setTimeout(() => {
        void handleExtract({ auto: true });
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [selectedArticle?.id, selectedArticle?.sourceId, feedSettings, autoExtractDefault]); // eslint-disable-line react-hooks/exhaustive-deps

  // Préchargement de fond : préparer les articles suivants pour que passer à
  // eux soit instantané. Uniquement sur les flux à extraction automatique (les
  // autres ont déjà leur corps en mémoire). Séquentiel et différé pour ne pas
  // concurrencer l'article courant ; l'extrait rejoint le cache LRU borné, donc
  // la mémoire reste plafonnée.
  //
  // Deux travaux, deux portées, et la différence est celle du TRANSPORT :
  //
  //  • Le TEXTE, sur DIX articles (N+1 … N+10), et sur les seuls flux à
  //    extraction automatique. Il passe par le **proxy backend**, plafonné par
  //    utilisateur et par minute, où l'extraction de fond puise déjà — d'où la
  //    boucle SÉQUENTIELLE : une requête à la fois, et rien ne part si le
  //    balayage reprend. Ce qui avait saturé le proxy plus tôt dans le cycle
  //    1.4.10 n'était pas la taille de cette fenêtre mais le téléchargement des
  //    images du corps *par le même proxy* : dix extractions plus quatre
  //    requêtes d'image chacune partaient d'un coup, et le balayage suivant
  //    attendait derrière la file — 2 à 7 s sur iPhone au lieu de ~0,9 s. Les
  //    images ont quitté le proxy (ci-dessous) ; le texte seul y tient, une
  //    requête par article. **Ne pas élargir davantage, ni paralléliser.**
  //
  //  • Les IMAGES d'en-tête, sur DIX articles, et **hors du proxy**. Rien ne
  //    réécrit le `src` d'une image d'article : le navigateur va la chercher
  //    directement à son origine, et le service worker la met en cache
  //    (`destination === 'image'`). Réchauffer, c'est faire exactement cela sur
  //    une `new Image()` détachée. Aucun octet ne traverse le backend, d'où une
  //    fenêtre généreuse et un plafond de deux requêtes en vol qui suffit.
  //
  // Le délai d'une seconde couvre les deux : pendant un balayage rapide,
  // l'effet est démonté avant que quoi que ce soit ne parte.
  useEffect(() => {
    const cur = selectedArticle;
    if (!cur?.id) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      if (isOffline()) return;
      const { articles } = useFeedStore.getState();
      const ui = useUiStore.getState();
      const fs = ui.feedSettings;
      const idx = articles.findIndex((a) => a.id === cur.id);
      if (idx < 0) return;

      // Images : lancé sans être attendu, il n'a rien à voir avec l'extraction
      // et n'emprunte pas le même chemin.
      void runHeroWarm(
        planHeroWarm({ articles, currentId: cur.id }),
        {
          isCached: isImageCached,
          warm: warmImage,
          remember: (url, m) => rememberImageSize(url, m.width, m.height),
          cancelled: () => cancelled,
        },
      );

      const upcoming = articles
        .slice(idx + 1, idx + 11) // N+1 … N+10, comme les images
        // Ni vidéo, ni page déjà en échec cette session (L-03).
        .filter((a) => worthAutoExtracting(a.url) && effectiveAutoExtract(ui.autoExtractDefault, fs, a.sourceId) && !peekExtract(a.id));
      if (upcoming.length === 0) return;
      const { extractFullContent } = await import('../../utils/extractContent');
      for (const a of upcoming) {
        if (cancelled) break;
        if (peekExtract(a.id)) continue;
        // Déjà persisté ? Le remonter en mémoire et épargner le réseau.
        if (await getExtract(a.id)) continue;
        try {
          const result = await extractFullContent(a.url!);
          if (!cancelled) await putExtract(a.id, result);
        } catch { /* échecs de préchargement ignorés */ }
      }
    }, 1000); // laisser l'article courant se charger d'abord
    return () => { cancelled = true; clearTimeout(timer); };
  }, [selectedArticle?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const breakpoint = useBreakpoint();
  const isMobileOrTablet = breakpoint !== 'desktop';

  // ── Swipe left/right for next/prev article (mobile/tablet) ──────
  // 100% DOM-based — no React state for positions/animations to avoid conflicts
  const swipeXRef = useRef(0);
  const swipeTouchRef = useRef<SwipeTouch>({});
  const contentWrapperRef = useRef<HTMLDivElement>(null);
  const animatingRef = useRef(false);

  // Touch handlers — native for passive:false on touchmove
  useEffect(() => {
    if (!isMobileOrTablet) return;
    const el = scrollContainerRef.current;
    if (!el) return;

    function cleanupPreview(t?: SwipeTouch) {
      removeSwipeGhost(t?.preview);
      if (t) t.preview = null;
    }

    // Vitesse du doigt au moment où il se lève : un coup vif mais court
    // valide le geste, et le relâcher dure le temps de finir à cette vitesse.
    const speed = createVelocityTracker();

    function begin(e: TouchEvent) {
      // Remove any lingering ghost from a previous swipe still waiting on
      // extraction — snaps it to its end so two swipes never overlap.
      contentWrapperRef.current?.querySelectorAll('.swipe-ghost').forEach((g) => removeSwipeGhost(g));
      speed.reset();
      swipeTouchRef.current = {
        startX: e.touches[0].clientX,
        startY: e.touches[0].clientY,
        decided: false,
        active: false,
        preview: null,
        previewSide: 0,
        origin: e.target instanceof Element ? e.target : null,
      };
    }

    function onTouchStart(e: TouchEvent) {
      // Deux doigts, c'est un zoom : rien à suivre ici.
      if (e.touches.length > 1) { swipeTouchRef.current = {}; return; }
      // L'article précédent finit de glisser : ce contact n'est pas perdu, le
      // geste commencera au premier mouvement qui suit la fin de l'animation.
      if (animatingRef.current) { swipeTouchRef.current = { waiting: true }; return; }
      begin(e);
    }

    function onTouchMove(e: TouchEvent) {
      let t = swipeTouchRef.current;
      // Un second doigt s'est posé : le geste revient au zoom du navigateur.
      if (e.touches.length > 1) {
        swipeTouchRef.current = {};
        const realEl = scrollContainerRef.current;
        if (t.active && realEl) springBack(t, realEl, contentWrapperRef.current?.clientWidth || window.innerWidth, 0);
        return;
      }
      if (t.waiting) {
        if (animatingRef.current) return;
        begin(e);
        t = swipeTouchRef.current;
      }
      if (t.startX === undefined || t.startY === undefined) return;

      const dx = e.touches[0].clientX - t.startX;
      const dy = e.touches[0].clientY - t.startY;

      if (!t.decided) {
        // Generous horizontal swipe detection:
        // - Lower threshold (8px) for faster decision
        // - Accept any gesture that's even slightly more horizontal than vertical
        //   (~55° cone: adx > ady * 0.7)
        // - CRITICAL: when decided horizontal, fall through to e.preventDefault()
        //   on the SAME touchmove event — otherwise browser starts vertical scroll
        const adx = Math.abs(dx);
        const ady = Math.abs(dy);
        // Wait for a clearer gesture before committing — deciding on the very
        // first pixels mis-locks an intended horizontal swipe to "vertical"
        // whenever the finger jitters down at the start.
        if (adx < 12 && ady < 12) return;

        if (adx > ady * 0.7 && el && scrollsHorizontallyWithin(t.origin ?? null, el, dx)) {
          t.decided = true;
          t.active = false;           // a wide table / <pre> scrolls sideways itself (M-11)
          return;
        } else if (adx > ady * 0.7) {
          t.decided = true;
          t.active = true;            // horizontal-ish (generous ~55° cone) → swipe
          t.offset = dx;              // le contenu part de sa place, sans saut
        } else if (ady > adx * 1.4) {
          t.decided = true;
          t.active = false;           // clearly vertical → native scroll
          return;
        } else {
          return;                     // still ambiguous → keep waiting, don't lock
        }

        // Pre-render adjacent article when swipe direction is decided
        {
          const state = useFeedStore.getState();
          const idx = state.articles.findIndex(a => a.id === state.selectedArticle?.id);
          // Absent de la liste (page rechargée sur un article lu, `idx` -1) : le
          // suivant est le premier, comme `selectNextArticle` et l'aperçu.
          t.hasNext = idx < state.articles.length - 1;
          t.hasPrev = idx > 0;
        }
        if (contentWrapperRef.current) {
          const state = useFeedStore.getState();
          const idx = state.articles.findIndex(a => a.id === state.selectedArticle?.id);
          const goingNext = dx < 0;
          const adj = goingNext ? state.articles[idx + 1] : state.articles[idx - 1];
          const w = contentWrapperRef.current.clientWidth;

          if (adj) {
            const side = goingNext ? 1 : -1;
            const preview = document.createElement('div');
            preview.className = 'swipe-ghost edge-px-0';
            preview.style.cssText = `
              position:absolute;inset:0;
              transform:translateX(${side * w}px);
              background:var(--panel-bg);
              z-index:1;overflow-y:auto;pointer-events:none;
            `;
            const uiNow = useUiStore.getState();
            const adjAuto = effectiveAutoExtract(uiNow.autoExtractDefault, uiNow.feedSettings, adj.sourceId) && worthAutoExtracting(adj.url);
            const adjExtract = peekExtract(adj.id);
            fillSwipeGhost(preview, adj, {
              autoExtract: adjAuto,
              extractedHtml: adjExtract?.content ?? null,
              byline: adjExtract?.byline,
              icon: uiNow.showListFavicons ? { url: state.subscriptions.find((s) => s.id === adj.sourceId)?.iconUrl } : null,
              columnWidth: uiNow.limitReadingColumn ? uiNow.readingColumnWidth : null,
              ai: ghostAiRef.current(adj),
              labels: userLabelsOf(adj, state.categoryIds, state.folderIds).map((l) => labelPill(l, useThemeStore.getState().getLabelColor(l))),
              t: (k, o) => i18n.t(k, o),
              skeletonHtml: SKELETON_HTML,
            });
            contentWrapperRef.current.appendChild(preview);
            t.preview = preview;
            t.previewSide = side;
            t.adj = adj; // navigate to THIS exact article on commit (avoids
                         // index drift between preview and the React render)
          }
        }
        // Fall through to e.preventDefault() below ↓
      }
      if (!t.active) return;

      e.preventDefault(); // Block vertical scroll during horizontal swipe
      const travel = dx - (t.offset ?? 0);
      t.travel = travel;
      speed.add(e.touches[0].clientX, performance.now());

      // Move main container + preview via DOM (instant, no React)
      const w = contentWrapperRef.current?.clientWidth || window.innerWidth;
      // Rien à montrer de ce côté (premier ou dernier article, ou geste
      // inversé après le rendu de l'aperçu) : la page résiste au lieu de
      // suivre le doigt dans le vide.
      const shown = canGo(t, travel) ? travel : rubberBand(travel, w);
      swipeXRef.current = shown;
      const realEl = scrollContainerRef.current;
      if (realEl) {
        realEl.style.transition = 'none';
        realEl.style.transform = 'translateX(' + shown + 'px)';
      }
      if (t.preview) {
        t.preview.style.transition = 'none';
        t.preview.style.transform = 'translateX(' + ((t.previewSide ?? 0) * w + shown) + 'px)';
      }
    }

    /** Peut-on aller dans le sens de `travel` ? Un article existe de ce côté,
     *  et l'aperçu rendu (s'il y en a un) est bien le sien. */
    function canGo(t: SwipeTouch, travel: number): boolean {
      const side = travel < 0 ? 1 : -1;
      if (!(side === 1 ? t.hasNext : t.hasPrev)) return false;
      return !t.preview || t.previewSide === side;
    }

    function onTouchEnd() {
      const t = swipeTouchRef.current;
      swipeTouchRef.current = {};
      if (!t.active) return;

      const w = contentWrapperRef.current?.clientWidth || window.innerWidth;
      const realEl = scrollContainerRef.current;
      if (!realEl) return;

      // Validé par la distance (20 % de la largeur) ou par un coup vif ; annulé
      // si le doigt est reparti en sens inverse (`swipeOutcome`).
      const travel = t.travel ?? 0;
      const velocity = speed.velocity(performance.now());
      const outcome = swipeOutcome({ dx: travel, width: w, velocity });

      if (outcome !== 0 && canGo(t, travel)) {
        const goingNext = outcome === -1;
        animatingRef.current = true;
        // Le temps de finir la course à la vitesse du doigt, entre 160 et 300 ms.
        const ms = prefersReducedMotion() ? 0 : releaseDuration(w - Math.abs(swipeXRef.current), velocity);
        const dur = ms ? `transform ${ms}ms var(--ease-drawer)` : 'none';

        // Animate current article out, preview in — same timing = lockstep
        realEl.style.transition = dur;
        realEl.style.transform = 'translateX(' + (goingNext ? -w : w) + 'px)';
        if (t.preview) {
          t.preview.style.transition = dur;
          t.preview.style.transform = 'translateX(0)';
        }

        // After animation: swap React content, keep preview while images load
        setTimeout(() => {
          slideDirRef.current = goingNext ? 'left' : 'right';
          let seededFromCache = false;
          // Commit the new article SYNCHRONOUSLY so the real container shows it
          // before we reset the transform and fade the preview — otherwise the
          // preview fade briefly reveals the OLD article ("flash then reload").
          flushSync(() => {
            // Swap the extracted content IN THE SAME commit as the navigation.
            // If the incoming article is already cached, show it straight away
            // (instant, no preview hold); otherwise clear so we don't render the
            // OLD extracted body for a frame (wrong article / reading time).
            const cached = t.adj ? peekExtract(t.adj.id) : undefined;
            if (cached && t.adj) {
              lastExtractedId.current = t.adj.id;
              setExtractedContent(cached);
              setExtractFor(t.adj.id);
              seededFromCache = true;
            } else {
              setExtractedContent(null);
              setExtractFor(null);
            }
            setExtractError(null);
            if (t.adj) useFeedStore.getState().selectArticle(t.adj);
            else if (goingNext) selectNextArticle(); else selectPrevArticle();
          });

          // Wait for React to render new article behind the preview
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              const el2 = scrollContainerRef.current;
              if (el2) {
                el2.scrollTop = 0;
                const opened = useFeedStore.getState().selectedArticle?.id;
                if (opened) resumeReading(el2, opened);
                el2.style.transition = 'none';
                el2.style.transform = '';
              }
              swipeXRef.current = 0;
              slideDirRef.current = null;
              // Release the gesture lock as soon as the new article is in
              // place — don't make the next swipe wait for images to load.
              animatingRef.current = false;

              // Fade the preview once the real article is settled.
              // `immediate` skips the image-load wait — used when the content is
              // already cached (the article was rendered before → reveal now).
              const startFade = (immediate = false) => {
                const done = () => {
                  if (t.preview) {
                    t.preview.style.transition = 'opacity 0.12s ease';
                    t.preview.style.opacity = '0';
                    setTimeout(() => cleanupPreview(t), 130);
                  }
                };
                // L'attente porte sur le CHARGEMENT des premières images, pas
                // sur leur décodage : attendre `decode()` retenait le fantôme
                // bien plus longtemps sur iPhone, et le glissement paraissait
                // bloqué.
                const imgs = el2 ? el2.querySelectorAll<HTMLImageElement>('.article-content img') : [];
                const visible = Array.from(imgs).slice(0, 3);
                if (immediate || visible.length === 0 || visible.every(i => i.complete)) {
                  done();
                } else {
                  let settled = false;
                  const finish = () => { if (!settled) { settled = true; done(); } };
                  visible.forEach(i => {
                    if (!i.complete) {
                      i.addEventListener('load', finish, { once: true });
                      i.addEventListener('error', finish, { once: true });
                    }
                  });
                  setTimeout(finish, 1500); // repli
                }
              };

              // Cached incoming article → reveal immediately (no image wait).
              if (seededFromCache) {
                requestAnimationFrame(() => requestAnimationFrame(() => startFade(true)));
                return;
              }

              // If the feed auto-extracts, keep the preview up until the full
              // content is in (or 1.5s), so we reveal the extracted article
              // directly instead of flashing the RSS body then reflowing.
              const newArt = useFeedStore.getState().selectedArticle;
              const uiNow = useUiStore.getState();
              const needsExtract = newArt && effectiveAutoExtract(uiNow.autoExtractDefault, uiNow.feedSettings, newArt.sourceId) && worthAutoExtracting(newArt.url)
                && lastExtractedId.current !== newArt.id;
              if (needsExtract) {
                const t0 = Date.now();
                const poll = setInterval(() => {
                  if (lastExtractedId.current === newArt.id || Date.now() - t0 > 1500
                      || !t.preview || !t.preview.parentElement) {
                    clearInterval(poll);
                    requestAnimationFrame(() => requestAnimationFrame(() => startFade()));
                  }
                }, 60);
              } else {
                startFade();
              }
            });
          });
        }, ms + 20);

      } else {
        springBack(t, realEl, w, velocity);
      }
    }

    function springBack(t: SwipeTouch, realEl: HTMLElement, w: number, velocity: number) {
      const ms = prefersReducedMotion() ? 0 : releaseDuration(Math.abs(swipeXRef.current), velocity, 160, 280);
      const dur = ms ? `transform ${ms}ms var(--ease-drawer)` : 'none';
      realEl.style.transition = dur;
      realEl.style.transform = 'translateX(0px)';

      if (t.preview) {
        t.preview.style.transition = dur;
        t.preview.style.transform = 'translateX(' + ((t.previewSide ?? 0) * w) + 'px)';
      }

      swipeXRef.current = 0;
      setTimeout(() => {
        realEl.style.transition = '';
        realEl.style.transform = '';
        cleanupPreview(t);
      }, ms + 20);
    }

    // Le système reprend le contact (iOS : bandeau d'appel, centre de
    // notifications) : rien n'est décidé, l'article revient en place. Sans
    // cela il restait décalé, fantôme visible, jusqu'au balayage suivant.
    function onTouchCancel() {
      const t = swipeTouchRef.current;
      swipeTouchRef.current = {};
      const realEl = scrollContainerRef.current;
      if (!t.active || !realEl) return;
      springBack(t, realEl, contentWrapperRef.current?.clientWidth || window.innerWidth, 0);
    }

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchCancel, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
      const t = swipeTouchRef.current;
      cleanupPreview(t);
    };
  }, [isMobileOrTablet, selectNextArticle, selectPrevArticle, i18n]);

  // Demandé au milieu du texte, l'échec de l'article complet s'affichait dans
  // un encadré tout en haut, hors de l'écran : le lecteur ne voyait que son
  // texte bouger. L'encadré reste (il porte « Réessayer »), et tant qu'il est
  // hors de vue un message le dit en bas de l'écran. Une seule annonce : le
  // message a sa région (`Toaster`), l'encadré n'est une alerte que s'il se voit.
  const extractBoxRef = useRef<HTMLDivElement>(null);
  const [extractBoxAlert, setExtractBoxAlert] = useState(false);
  const extractBoxFor = extractError && !extractErrorAuto && inlineRetryFor !== selectedArticle?.id ? extractFor : null;
  /** L'encadré tient-il en entier entre le haut du volet et la barre du bas ? */
  const extractBoxSeen = useCallback(() => {
    const box = scrollContainerRef.current;
    const alert = extractBoxRef.current;
    if (!box || !alert) return true;
    const view = box.getBoundingClientRect();
    const bar = contentWrapperRef.current?.parentElement?.querySelector<HTMLElement>('.reading-bottombar');
    const bottom = bar ? Math.min(view.bottom, bar.getBoundingClientRect().top) : view.bottom;
    const at = alert.getBoundingClientRect();
    return at.top >= view.top && at.bottom <= bottom;
  }, []);
  // Où était le corps avant que l'encadré apparaisse ou parte au-dessus : Safari
  // ne retient pas la ligne lue tout seul.
  const readLineRef = useRef<number | null>(null);
  const bodyTop = () => scrollContainerRef.current?.querySelector('.reading-body-enter')?.getBoundingClientRect().top;
  const keepReadLine = useCallback(() => { readLineRef.current = bodyTop() ?? null; }, []);
  useLayoutEffect(() => {
    const before = readLineRef.current;
    readLineRef.current = null;
    const seen = extractBoxSeen();
    const box = scrollContainerRef.current;
    const now = bodyTop();
    // Corps encore entier à l'écran : l'encadré le pousse à la vue de tous, comme avant.
    if (box && before !== null && now !== undefined && before < box.getBoundingClientRect().top) box.scrollTop += now - before;
    if (!extractBoxFor || !extractError) return;
    setExtractBoxAlert(seen);
    if (seen) return;
    const id = pushToast(extractError, { tone: 'error' });
    // Nouvelle tentative, article suivant, volet fermé : le message s'en va.
    return () => dismissToast(id);
  }, [extractBoxFor, extractError, extractBoxSeen, pushToast, dismissToast]);

  // `auto` : l'extraction automatique de l'ouverture. Elle ne redemande pas
  // une page dont l'extraction a échoué pendant la session, et son échec se
  // dit discrètement ; demandée par le lecteur (bouton, palette, « Réessayer »),
  // elle insiste (`retry`) et l'échec se dit en clair (L-03, idée T2-2).
  const handleExtract = useCallback(async (opts: { auto?: boolean; inline?: boolean } = {}) => {
    if (!selectedArticle?.url || extractingId.current === selectedArticle.id) return;
    const auto = !!opts.auto;
    const id = selectedArticle.id;
    const stillCurrent = () => useFeedStore.getState().selectedArticle?.id === id;
    if (!auto) {
      setExtractForcedFor(id);
      setInlineRetryFor(opts.inline ? id : null);
      // Un encadré d'échec déjà passé au-dessus va disparaître : la ligne lue
      // ne doit pas remonter.
      if (extractBoxRef.current && !extractBoxSeen()) keepReadLine();
    }
    // 1) Memory hit → instant (e.g. swiping back, prefetched).
    const inMem = peekExtract(id);
    if (inMem) {
      lastExtractedId.current = id;
      setExtractError(null);
      setExtractedContent(inMem);
      setExtractFor(id);
      revalidateIfStale(id, selectedArticle.url).catch(() => {}); // SWR refresh
      return;
    }
    setExtractError(null);
    setExtractAskedFor(id);
    // 2) Persistent store (IndexedDB) → near-instant, no network (survives
    //    reloads, works offline once cached).
    const fromDb = await getExtract(id);
    if (fromDb) {
      if (!stillCurrent()) return;
      lastExtractedId.current = id;
      setExtractedContent(fromDb);
      setExtractFor(id);
      revalidateIfStale(id, selectedArticle.url).catch(() => {}); // SWR refresh
      return;
    }
    // 3) Live fetch + parse, then persist (memory + IndexedDB).
    extractingId.current = id;
    setExtracting(true);
    try {
      // Dynamic import keeps Readability + DOMPurify out of the main bundle.
      const { extractFullContent } = await import('../../utils/extractContent');
      const result = await putExtract(id, await extractFullContent(selectedArticle.url, { retry: !auto }));
      if (!stillCurrent()) return;
      lastExtractedId.current = id;
      setExtractedContent(result);
      setExtractFor(id);
    } catch (err) {
      // Un extrait d'une version antérieure n'est pas servi en ligne (on
      // réextrait) ; si la réextraction échoue, il reste l'article complet
      // qu'on avait — celui que le hors-ligne sert — plutôt que l'erreur sur
      // le contenu du flux (M-03).
      const older = await getOutdatedExtract(id).catch(() => undefined);
      if (older) {
        if (stillCurrent()) {
          lastExtractedId.current = id;
          setExtractedContent(older);
          setExtractFor(id);
        }
      } else if (stillCurrent()) {
        if (!auto && !opts.inline) keepReadLine();
        setExtractFor(id);
        setExtractErrorAuto(auto);
        // La raison, quand elle est connue : « Réessayer » ne sert à rien sur une page disparue.
        const why = extractReason(err, isOffline());
        const said = why && t(`readingPane.extractReason.${why.reason}`, { status: why.status });
        setExtractError(said ? (auto ? `${t('readingPane.extractUnavailable')} ${said}` : said) : t(auto ? 'readingPane.extractUnavailable' : 'readingPane.extractError'));
      }
    } finally {
      // Seule l'extraction en cours d'affichage éteint l'indicateur : celle
      // d'un article quitté ne coupe pas celle du suivant.
      if (extractingId.current === id) {
        extractingId.current = null;
        setExtracting(false);
      }
    }
  }, [selectedArticle, t, extractBoxSeen, keepReadLine]);

  // « Réessayer » de la ligne discrète a échoué : la ligne, démontée pendant
  // la tentative, revient où la hauteur du contenu la met — au téléphone,
  // souvent dans les 52 px que couvre la barre du bas, où seul un lecteur
  // d'écran l'annonçait (M-06). Elle est ramenée au-dessus de la barre, au
  // plus juste, comme une ligne de la liste vers la sélection.
  const inlineErrorRef = useRef<HTMLParagraphElement>(null);
  const inlineRetryFailedFor = extractError && !extractErrorAuto && inlineRetryFor && inlineRetryFor === extractFor ? inlineRetryFor : null;
  useLayoutEffect(() => {
    if (!inlineRetryFailedFor) return;
    const line = inlineErrorRef.current;
    const box = scrollContainerRef.current;
    if (!line || !box) return;
    const view = box.getBoundingClientRect();
    const bar = contentWrapperRef.current?.parentElement?.querySelector<HTMLElement>('.reading-bottombar');
    const rowBox = line.getBoundingClientRect();
    const next = revealScrollTop({
      scrollTop: box.scrollTop,
      viewTop: view.top,
      viewBottom: bar ? Math.min(view.bottom, bar.getBoundingClientRect().top) : view.bottom,
      rowTop: rowBox.top,
      rowBottom: rowBox.bottom,
    });
    if (next !== null) box.scrollTop = next;
  }, [inlineRetryFailedFor]);

  // `regenerate` : « Régénérer » — même fournisseur, sans le cache du serveur,
  // dans une demande partagée à part (`summaryRequestKey`).
  const handleSummarize = useCallback(async (providerId?: number, opts?: { auto?: boolean; regenerate?: boolean }) => {
    if (!selectedArticle || aiInFlight.current === selectedArticle.id) return;
    // Le résumé automatique ne part qu'une fois l'extrait réglé (`waitingForBody`
    // dans son effet) ; une demande du lecteur faite pendant l'extraction
    // l'attend aussi, panneau sur « Résumé… ».
    if (!opts?.auto && waitingForBodyRef.current) {
      deferredSummary.current = { providerId, regenerate: opts?.regenerate };
      setAiStatus('loading'); setAiError(null); setAiErrorProvider(undefined);
      return;
    }
    const id = selectedArticle.id;
    // L'extrait n'est celui de cet article que si l'extraction lui appartient.
    const fullText = extractFor === id ? extractedContent?.content : undefined;
    // Et il n'est résumé que s'il est ce que le volet MONTRE (`displayedHtml`) :
    // un extrait écarté par la garde L-04 laissait résumer un morceau de page
    // sous un corps qui affichait le flux.
    const shownText = displayedHtml(selectedArticle.content, fullText ?? null, { forced: extractForced });
    aiInFlight.current = id;
    setAiStatus('loading'); setAiError(null); setAiErrorProvider(undefined);
    try {
      const regenerate = opts?.regenerate === true;
      const html = fitSummaryPayload(stripMediaForSummary(mathAsPlain(shownText)));
      const key = summaryRequestKey({ user: useAuthStore.getState().backendUser?.id, articleId: id, providerId, html, ratio: aiRatio, regenerate });
      const r = await sharedSummaryRequest(key, () => requestAiSummary({
        articleId: id, title: selectedArticle.title,
        html,
        provider: providerId,
        ratio: aiRatio,
        ...(regenerate ? { regenerate: true } : {}),
        ...aiRouting(selectedArticle.sourceId, useFeedStore.getState().subscriptions, useUiStore.getState()),
        // « Résumer avec X » replie comme les autres demandes (décision du
        // propriétaire, 2026-10-20) : si X échoue, le suivant répond et l'en-tête
        // dit « X indisponible ».
      }));
      if (useFeedStore.getState().selectedArticle?.id !== id) return;
      setAiResult(r); setAiStatus('done'); aiResultFor.current = id;
      // La traduction était celle du résumé précédent.
      setAiTranslation(NO_AI_TRANSLATION); aiTranslationSeq.current++;
    } catch (err) {
      if (useFeedStore.getState().selectedArticle?.id !== id) return;
      const resp = axios.isAxiosError(err) ? err.response : undefined;
      // Résumé automatique : un article trop court n'a rien à résumer, et
      // personne n'a rien demandé — pas de message.
      if (opts?.auto && resp?.status === 400 && (resp.data as { error?: string } | undefined)?.error === 'article_too_short') {
        setAiStatus('idle');
        return;
      }
      // Le résumé déjà affiché (`aiResult`) reste : un « Résumer avec… » raté ne l'efface pas.
      const msg = aiErrorMessage(resp?.status, resp?.data as Parameters<typeof aiErrorMessage>[1], isAdmin, i18n.language);
      setAiError(t(msg.key, msg.params));
      setAiErrorProvider(msg.providerId);
      setAiStatus('error');
    } finally {
      if (aiInFlight.current === id) aiInFlight.current = null;
    }
  }, [selectedArticle, extractedContent, extractFor, extractForced, t, i18n, isAdmin, aiRatio]);

  // Traduire le résumé affiché. « Traduire » vise la langue cible ; « Traduire
  // en… » une autre langue ; « Traduire avec… » force un fournisseur pour la
  // langue de la traduction affichée (sinon la cible) et, comme « Résumer avec
  // X », garde le réglage de repli : si X échoue, le statut dit « X
  // indisponible ». Les demandes en vol sont partagées (`aiPending.ts`).
  // « Retraduire » passe la langue et le fournisseur affichés avec
  // `regenerate` : le serveur ignore son cache et le remplace.
  // « Traduire » (sans choix) sur un résumé déjà dans la langue cible ne
  // lance rien : « Déjà en X », sans appel ni unité du plafond. Un choix
  // explicite (« Traduire en… ») part toujours. `automatic` (traduction du
  // résumé à son arrivée) tait les « Déjà en X » : personne n'a rien demandé.
  const handleTranslateSummary = useCallback(async (choice?: { lang?: AiLanguage; providerId?: number; regenerate?: boolean }, opts?: { automatic?: boolean }) => {
    if (!selectedArticle || !aiResult || aiTranslation.status === 'loading') return;
    const id = selectedArticle.id;
    const text = aiResult.text;
    // Une traduction affichée (réussie, ou gardée après un « Retraduire » raté).
    const shown = aiTranslation.text !== null && aiTranslation.lang !== null ? aiTranslation : null;
    const shownLang = shown?.lang ?? null;
    const lang = choice?.lang ?? (choice?.providerId !== undefined ? shownLang : null) ?? aiTargetLang;
    const regenerate = choice?.regenerate === true;
    if (!regenerate && choice?.lang === undefined && !shown && sameLanguage(aiResult.lang, lang)) {
      if (!opts?.automatic) pushToast(t('ai.translation.alreadyTarget', { lang: languageName(lang, i18n.language) }));
      return;
    }
    // « Retraduire » garde la traduction à l'écran pendant la demande et,
    // en cas d'échec, l'alerte s'y ajoute — comme pour l'article.
    const held = regenerate ? shown : null;
    const seq = ++aiTranslationSeq.current;
    setAiTranslation(held ? { ...held, status: 'loading', error: null, errorProviderId: undefined, errorLang: undefined } : { ...NO_AI_TRANSLATION, status: 'loading' });
    try {
      const key = summaryTranslationKey({ user: useAuthStore.getState().backendUser?.id, articleId: id, lang, providerId: choice?.providerId, text, regenerate });
      const r = await sharedTranslationRequest(key, () => requestAiTranslation({
        articleId: id, scope: 'summary', targetLang: lang, segments: [text],
        provider: choice?.providerId,
        ...(regenerate ? { regenerate: true } : {}),
        ...aiRouting(selectedArticle.sourceId, useFeedStore.getState().subscriptions, useUiStore.getState(), { op: 'translate' }),
      }));
      if (aiTranslationSeq.current !== seq) return;
      if (r.same) {
        setAiTranslation(NO_AI_TRANSLATION);
        if (!opts?.automatic) pushToast(t('ai.translation.alreadyTarget', { lang: languageName(lang, i18n.language) }));
        return;
      }
      // Le résumé part comme un segment HTML : `&amp;` ou `<em>` rendus par le
      // modèle s'afficheraient tels quels dans un résumé rendu en texte.
      setAiTranslation({
        status: 'done', text: r.segments.map((s) => plainText(s, text)).join('\n\n'), lang, error: null,
        providerId: r.providerId, providerName: r.providerName, fellBackFrom: r.fellBackFrom,
      });
    } catch (err) {
      if (aiTranslationSeq.current !== seq) return;
      const resp = axios.isAxiosError(err) ? err.response : undefined;
      const msg = aiErrorMessage(resp?.status, resp?.data as Parameters<typeof aiErrorMessage>[1], isAdmin, i18n.language, { op: 'translate', noResponse: axios.isAxiosError(err) && !err.response });
      setAiTranslation(held
        ? { ...held, status: 'error', error: t(msg.key, msg.params), errorProviderId: msg.providerId, errorLang: lang }
        : { ...NO_AI_TRANSLATION, status: 'error', error: t(msg.key, msg.params), errorProviderId: msg.providerId, errorLang: lang });
    }
  }, [selectedArticle, aiResult, aiTranslation, aiTargetLang, isAdmin, t, i18n, pushToast]);

  const showSummarySource = useCallback(() => {
    aiTranslationSeq.current++;
    setAiTranslation(NO_AI_TRANSLATION);
  }, []);

  // Raccourci clavier et palette : `useKeyboardNav` / `CommandPalette` diffusent
  // l'événement, et c'est ici — où vivent l'état et la requête — qu'on y répond.
  // Mêmes gardes que le bouton : IA utilisable, en ligne, un article ouvert.
  // (`handleSummarize` ignore déjà une demande en cours pour cet article.)
  // Un résumé déjà affiché n'est pas redemandé : après « Résumer avec X », la
  // touche le remplacerait par celui du fournisseur routé — peut-être un
  // nouvel appel payant. Pour en changer, il y a « Résumer avec… ».
  useEffect(() => {
    if (!aiUsable || !online || !selectedArticle || aiResult) return;
    const onSummarizeEvent = () => {
      // L'écouteur n'est retiré qu'au passage des effets, juste APRÈS
      // l'affichage du résumé : une touche dans cet intervalle relançait un
      // second résumé (test intermittent sous charge). Le résumé de cet
      // article déjà là, rien ne part.
      if (aiResultFor.current === selectedArticle.id) return;
      expandOnFirstSummary();
      void handleSummarize();
    };
    window.addEventListener('frirss:ai-summarize', onSummarizeEvent);
    // La palette ne propose « Résumer » que si quelqu'un répond ici : mêmes
    // gardes, rien en cours pour cet article, et pas de résumé déjà là — la
    // même fenêtre qu'au-dessus, avant le retrait de l'écouteur.
    const onProbe = (e: Event) => {
      if (aiInFlight.current === selectedArticle.id || deferredSummary.current) return;
      if (aiResultFor.current === selectedArticle.id) return;
      answerTranslateProbe(e);
    };
    window.addEventListener(AI_SUMMARIZE_PROBE, onProbe);
    return () => {
      window.removeEventListener('frirss:ai-summarize', onSummarizeEvent);
      window.removeEventListener(AI_SUMMARIZE_PROBE, onProbe);
    };
  }, [aiUsable, online, selectedArticle, aiResult, handleSummarize]);

  // Raccourci « Enregistrer sur Instapaper » (`i`, discussion #36) : mêmes
  // conditions que le bouton — compte branché, adresse web, en ligne. Un envoi
  // déjà en cours fait ignorer la touche (garde de saveArticleToInstapaper).
  useEffect(() => {
    if (!selectedArticle || !instapaperOn || !online || !safeHref(selectedArticle.url)) return;
    const onSave = () => { void saveArticleToInstapaper(selectedArticle); };
    window.addEventListener(INSTAPAPER_SAVE_EVENT, onSave);
    return () => window.removeEventListener(INSTAPAPER_SAVE_EVENT, onSave);
  }, [selectedArticle, instapaperOn, online, saveArticleToInstapaper]);

  // Résumé et traduction automatiques : la règle du flux, sinon d'une de ses
  // catégories, sinon (résumé seulement) le réglage global — `autoFor`.
  const autoPrefs = { feedSettings, aiCategoryAutoSummary, aiCategoryAutoTranslate, aiAutoSummary, aiCategoryAutoSummaryTranslate, aiAutoSummaryTranslate };
  // Le panneau « Résumé IA » : toujours là, ou seulement avec une demande ou un
  // résumé (flux > catégories > réglage global — `panelFor`). Il ne conditionne
  // QUE son rendu : la touche, la palette et le bouton « Résumer » vont chercher
  // le résumé sans lui, et c'est leur demande qui le fait apparaître. L'état
  // repart à zéro à l'article suivant, et le panneau avec lui.
  const panelAlwaysHere = panelFor(selectedArticle?.sourceId, subscriptions, { ...autoPrefs, aiCategoryPanel, aiPanelAlways });
  // Résumé automatique attendu : le panneau est déjà là, vide, pour ne pas voir
  // passer le bouton « Résumer » pendant le délai.
  const autoSummary = !!selectedArticle && autoFor('summary', selectedArticle.sourceId, subscriptions, autoPrefs);
  const autoSummaryPending = autoSummary && online && autoSummarisedId.current !== selectedArticle?.id;
  const showAiPanel = aiUsable && (aiStatus !== 'idle' || aiResult !== null || (panelAlwaysHere && autoSummaryPending));
  // Rien demandé : un petit bouton après les étiquettes de l'article (choix du mainteneur).
  const showSummarizePill = aiUsable && !showAiPanel && panelAlwaysHere;
  useLayoutEffect(() => {
    ghostAiRef.current = (adj) => {
      if (!aiUsable) return null;
      // Mêmes règles que pour l'article affiché : panneau toujours là pour ce
      // flux, ou résumé automatique qui partira dès l'arrivée de l'article.
      const loading = online && autoFor('summary', adj.sourceId, subscriptions, autoPrefs);
      if (!loading && !panelFor(adj.sourceId, subscriptions, { ...autoPrefs, aiCategoryPanel, aiPanelAlways })) return null;
      return { providers: aiProviders, targetLang: aiTargetLang, loading };
    };
  });
  // Bouton de l'article éteint par réglage et rien demandé : « Résumer » en tient lieu —
  // bouton de la barre d'outils au bureau, première rangée de la feuille « … »
  // au doigt (ni `s` ni la palette ne sont à portée d'un téléphone). Il
  // disparaît dès que la demande part : le panneau prend alors le relais. Pas
  // non plus quand un résumé automatique va partir pour cet article (mêmes
  // entrées que l'effet plus bas) : il clignoterait pendant le délai à chaque
  // article.
  const showSummarizeBarBtn = aiUsable && !showAiPanel && !panelAlwaysHere && !autoSummaryPending;
  const summarizeFromBar = () => { expandOnFirstSummary(); void handleSummarize(); };
  // Le bouton (barre ou article) disparaît sous le focus quand la demande part : le
  // focus passe au titre du panneau qui prend le relais, pas sur la page
  // (M-17). Seulement si le bouton l'avait, et si rien d'autre ne l'a pris.
  const aiPanelRef = useRef<HTMLDivElement>(null);
  const focusAiPanel = useRef(false);
  useEffect(() => {
    if (!showAiPanel || !focusAiPanel.current) return;
    focusAiPanel.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    aiPanelRef.current?.querySelector<HTMLElement>('.ai-summary button')?.focus();
  }, [showAiPanel]);
  const autoTranslate = !!selectedArticle && autoFor('translate', selectedArticle.sourceId, subscriptions, autoPrefs);
  // Si l'extraction automatique s'applique à ce flux, on attend qu'elle ait
  // abouti ou échoué POUR CET ARTICLE (et non pour le précédent, dont l'état
  // reste visible un rendu). Avant son départ, rien n'est « terminé » : rien
  // d'automatique ne peut donc partir devant l'extraction — la traduction, liée
  // au corps, porterait sinon sur l'aperçu du flux.
  // Le RÉGLAGE (global ou du flux), seul : c'est lui qui dit si un extrait
  // affiché a été demandé ou non (avis « Article complet », L-06).
  const autoExtractSetting = !!selectedArticle?.sourceId
    && effectiveAutoExtract(autoExtractDefault, feedSettings, selectedArticle.sourceId);
  // …et ce qui part vraiment : jamais pour une vidéo YouTube (L-03), qui
  // sinon attendait une extraction qui ne viendra pas.
  const autoExtractApplies = autoExtractSetting && isExtractableUrl(selectedArticle?.url);
  const autoSettled = !autoExtractApplies
    || (!extracting && extractFor === selectedArticle?.id && (!!extractedContent || !!extractError));
  // L'article complet arrive : extraction en cours (automatique ou « Article
  // complet »), ou demandée / automatique et pas encore réglée pour CET article. Pas
  // `!autoSettled` : après « Contenu RSS », l'extrait est retiré mais rien ne
  // repart — tout attendait alors pour toujours.
  const waitingForBody = extracting
    || ((autoExtractApplies || extractAskedFor === selectedArticle?.id) && extractFor !== selectedArticle?.id);
  waitingForBodyRef.current = waitingForBody;

  // Résumé automatique à l'ouverture, une fois par visite. Déclaré APRÈS les
  // effets de remise à zéro (IA et extraction) : dans la même passe ils
  // s'exécutent dans l'ordre, et la remise à zéro ne doit pas écraser l'état
  // « en cours » posé ici.
  //
  // Il ne part qu'après AUTO_SUMMARY_DELAY_MS sur l'article : changer d'article
  // n'annule que l'AFFICHAGE d'une réponse, pas l'appel au fournisseur, qui est
  // facturé et compté dans le plafond. Sans ce délai, parcourir la liste à la
  // flèche ou au balayage enverrait un appel par article survolé. Le minuteur
  // est annulé par le nettoyage de l'effet : changement d'article, démontage
  // ou garde qui bascule — rien ne part. L'article n'est marqué « résumé »
  // qu'au départ réel de la demande.
  useEffect(() => {
    const art = selectedArticle;
    if (!art || !autoSummary || !aiUsable || !online || aiStatus !== 'idle' || !autoSettled || waitingForBody) return;
    if (autoSummarisedId.current === art.id) return;
    const timer = setTimeout(() => {
      autoSummarisedId.current = art.id;
      void handleSummarize(undefined, { auto: true });
    }, AUTO_SUMMARY_DELAY_MS);
    return () => clearTimeout(timer);
  }, [selectedArticle, autoSummary, aiUsable, online, aiStatus, autoSettled, waitingForBody, handleSummarize]);

  // ── Corps de l'article ────────────────────────────────────────────────────
  // Mémoïsé, et il FAUT que ce soit avant le retour anticipé ci-dessous : les
  // hooks se comptent, pas se choisissent.
  //
  // Deux raisons, dont la seconde est un vrai défaut d'affichage :
  //
  //  1. la chaîne est lourde — DOMPurify analyse l'article entier — et elle
  //     tournait à chaque rendu, donc à chaque événement de défilement ;
  //  2. surtout, l'objet passé à `dangerouslySetInnerHTML` doit garder son
  //     IDENTITÉ. React 19 n'écarte une prop que si `nextProp === lastProp`,
  //     puis réaffecte `innerHTML` sans comparer `__html` : un littéral
  //     `{{ __html: … }}` dans le JSX reconstruisait donc tout le corps à
  //     chaque rendu, détruisant et recréant chaque <img> — le clignotement
  //     observé en PWA iOS pendant le défilement. Mémoïser la seule chaîne
  //     n'y suffirait pas : c'est l'objet qui doit survivre.
  const videoPlayLabel = t('readingPane.videoPlay');
  const videoOpenLabel = t('readingPane.videoOpen');
  const body = useMemo(
    () => buildArticleBody({
      rssHtml: selectedArticle?.content,
      extractedHtml: extractedContent?.content ?? null,
      inlineVideos,
      // L'article complet peut porter la langue de sa page (`lang`) ; les
      // libellés de la façade, eux, sont dans celle de l'interface.
      videoLabels: { play: videoPlayLabel, open: videoOpenLabel, lang: i18n.language },
      videoUrl: selectedArticle?.url,
      extractForced,
    }),
    [selectedArticle?.content, extractedContent?.content, inlineVideos, videoPlayLabel, videoOpenLabel, i18n.language, selectedArticle?.url, extractForced],
  );

  // Traduction de l'article (spec §17.1, §17.3). Elle porte sur le corps
  // affiché AVANT la chaîne d'affichage — extrait ou flux, image d'en-tête
  // réinjectée —, et le HTML traduit repasse par `buildArticleBody` : façades
  // vidéo, sanitiseur, images différées et direction par bloc, comme
  // l'original. Le corps traduit garde l'identité stable de `bodyProp`.
  const sourceHtml = useMemo(
    () => displayedHtml(selectedArticle?.content, extractedContent?.content ?? null, { forced: extractForced }),
    [selectedArticle?.content, extractedContent?.content, extractForced],
  );
  const translationSourceId = selectedArticle?.sourceId;
  const articleRouting = useCallback(
    () => aiRouting(translationSourceId, useFeedStore.getState().subscriptions, useUiStore.getState(), { op: 'translate' }),
    [translationSourceId],
  );
  const articleTranslation = useArticleTranslation({
    articleId: selectedArticle?.id ?? null, title: selectedArticle?.title ?? '', bodyHtml: sourceHtml,
    targetLang: aiTargetLang, routing: articleRouting, enabled: aiUsable && online,
  });
  // Traduction automatique à l'ouverture : même forme que le résumé (délai,
  // extraction réglée, une fois par visite), indépendante de lui — les deux
  // peuvent partir sur le même article. Elle ne part pas sans rien à traduire,
  // ni quand une traduction est déjà là ou en cours ; un `same` reste muet
  // (`automatic`), une erreur s'affiche.
  const { translate: translateArticle, state: articleTranslationState, canTranslate: articleCanTranslate } = articleTranslation;
  /** « Traduire » demandé par le lecteur : attend l'extrait s'il arrive (voir `deferred`). */
  const translateWhenReady = useCallback((choice?: TranslateChoice) => {
    if (waitingForBodyRef.current) {
      deferredTranslate.current = { choice };
      setTranslateQueued(true);
      return;
    }
    translateArticle(choice);
  }, [translateArticle]);
  // L'extrait est là (ou a échoué) : la demande en attente part, avec le corps à jour.
  useEffect(() => {
    if (waitingForBody) return;
    const summary = deferredSummary.current;
    const translation = deferredTranslate.current;
    deferredSummary.current = null;
    deferredTranslate.current = null;
    if (summary) void handleSummarize(summary.providerId, summary.regenerate ? { regenerate: true } : undefined);
    if (translation) {
      setTranslateQueued(false);
      translateArticle(translation.choice);
    }
  }, [waitingForBody, handleSummarize, translateArticle]);
  useEffect(() => {
    const art = selectedArticle;
    if (!art || !autoTranslate || !aiUsable || !online || !autoSettled || waitingForBody) return;
    if (articleTranslationState !== 'idle' || !articleCanTranslate) return;
    if (autoTranslatedId.current === art.id) return;
    const timer = setTimeout(() => {
      autoTranslatedId.current = art.id;
      translateArticle(undefined, { automatic: true });
    }, AUTO_SUMMARY_DELAY_MS);
    return () => clearTimeout(timer);
  }, [selectedArticle, autoTranslate, aiUsable, online, autoSettled, waitingForBody, articleTranslationState, articleCanTranslate, translateArticle]);
  // Traduction automatique du résumé : dès qu'un résumé arrive, s'il n'est pas
  // dans la langue cible, quand la ligne le demande (« Traduire le résumé »,
  // flux > catégorie > global) ou quand l'article lui-même est traduit
  // automatiquement — un résumé anglais au-dessus d'un article traduit en
  // français n'aurait pas de sens. Pas de délai : le résumé, lui, a déjà
  // attendu (ou a été demandé). Une fois par résumé reçu.
  const autoSummaryTranslate = !!selectedArticle
    && (autoTranslate || autoFor('summaryTranslate', selectedArticle.sourceId, subscriptions, autoPrefs));
  useEffect(() => {
    if (!autoSummaryTranslate || !aiUsable || !online || aiStatus !== 'done' || !aiResult) return;
    if (aiResultFor.current !== selectedArticle?.id) return;
    if (aiTranslation.status !== 'idle' || autoSummaryTranslatedFor.current === aiResult) return;
    autoSummaryTranslatedFor.current = aiResult;
    if (sameLanguage(aiResult.lang, aiTargetLang)) return;
    void handleTranslateSummary(undefined, { automatic: true });
  }, [autoSummaryTranslate, aiUsable, online, aiStatus, aiResult, aiTranslation.status, aiTargetLang, handleTranslateSummary, selectedArticle?.id]);
  const translatedBody = useMemo(
    () => (articleTranslation.html === null ? null : buildArticleBody({
      rssHtml: articleTranslation.html,
      extractedHtml: null,
      translated: true,
      inlineVideos,
      // Le corps traduit porte la langue de la traduction (`lang`) ; les
      // libellés de la façade, eux, sont dans celle de l'interface.
      videoLabels: { play: videoPlayLabel, open: videoOpenLabel, lang: i18n.language },
      videoUrl: selectedArticle?.url,
    })),
    [articleTranslation.html, inlineVideos, videoPlayLabel, videoOpenLabel, selectedArticle?.url, i18n.language],
  );
  const showTranslatedBody = articleTranslation.showing === 'translation' && translatedBody !== null;
  const translationShown = useRef(false);
  translationShown.current = showTranslatedBody;

  // Raccourci `t` et palette : mêmes gardes que le bouton « Traduire
  // l'article » (IA utilisable, en ligne, du texte à traduire, rien en cours).
  // Une traduction tenue après « Texte source » est remontrée sans appel si
  // elle est dans la langue cible ; dans une autre langue, une nouvelle demande
  // part (la règle de `translate()`). Une traduction déjà affichée, elle,
  // laisse l'événement sans effet : la touche ne fait qu'une chose et ne
  // revient jamais au texte source.
  useEffect(() => {
    if (!aiUsable || !online || !selectedArticle || showTranslatedBody || translateQueued) return;
    if (!articleCanTranslate || articleTranslationState === 'loading') return;
    const onTranslateEvent = () => translateWhenReady();
    window.addEventListener('frirss:ai-translate', onTranslateEvent);
    // La palette ne propose l'entrée que si quelqu'un répond ici : mêmes
    // gardes, et pas de traduction déjà là — l'écouteur n'est retiré qu'au
    // passage des effets, juste APRÈS son affichage.
    const onProbe = (e: Event) => { if (!translationShown.current) answerTranslateProbe(e); };
    window.addEventListener(AI_TRANSLATE_PROBE, onProbe);
    return () => {
      window.removeEventListener('frirss:ai-translate', onTranslateEvent);
      window.removeEventListener(AI_TRANSLATE_PROBE, onProbe);
    };
  }, [aiUsable, online, selectedArticle, showTranslatedBody, translateQueued, articleCanTranslate, articleTranslationState, translateWhenReady]);
  const shownBodyHtml = showTranslatedBody ? translatedBody.html : body.html;
  // Le sens du texte AFFICHÉ (REG-446) : une traduction française d'un article
  // arabe est de gauche à droite.
  const shownBodyDir = showTranslatedBody ? translatedBody.dir : body.dir;
  const bodyProp = useMemo(() => ({ __html: shownBodyHtml }), [shownBodyHtml]);
  // Image très haute (issue #46) : classée à son arrivée, d'après ses
  // dimensions naturelles (`tallImage.ts`). L'écoute vit avec le nœud du corps
  // (ref à nettoyage) ; à chaque réécriture, celles qui sortent déjà du cache
  // sont classées avant d'être peintes.
  const bodyElRef = useRef<HTMLDivElement | null>(null);
  const watchBody = useCallback((el: HTMLDivElement | null) => {
    bodyElRef.current = el;
    if (!el) return;
    const stop = watchTallImages(el);
    return () => {
      stop();
      bodyElRef.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    if (bodyElRef.current) classifyArrivedImages(bodyElRef.current);
  }, [bodyProp]);

  // Le menu « Traduire en… / avec… » de l'article : chevron sur ordinateur,
  // appui long sur le bouton de la barre et rangées de la feuille « … » au
  // doigt. Il n'existe que si une traduction peut partir.
  const [translateMenuOpen, setTranslateMenuOpen] = useState(false);
  const translateChevron = useRef<HTMLButtonElement>(null);
  // Pendant une demande, le chevron est inerte mais reste focalisable
  // (`aria-disabled`, pas `disabled`) : c'est là que le focus revient après un
  // choix, et un navigateur retire le focus d'un bouton qui devient `disabled`
  // — il tombait sur la page (campagne 1.11.5-r3, anomalie 14).
  const translateMenuReachable = aiUsable && online && articleTranslation.canTranslate;
  const translateMenuAllowed = translateMenuReachable && articleTranslation.state !== 'loading';
  const translateMenuBusy = translateMenuReachable && !translateMenuAllowed;
  const translateMenuShown = translateMenuOpen && translateMenuAllowed;
  if (translateMenuOpen && !translateMenuShown) setTranslateMenuOpen(false);
  // Le focus revient à ce qui a ouvert le menu, après un choix comme après une
  // fermeture : le chevron sur ordinateur ; au doigt, où le chevron n'est pas
  // rendu, l'élément qui avait le focus à l'ouverture s'il est encore là (une
  // rangée de la feuille « … » ne l'est plus), sinon le bouton de la barre.
  const translateBarBtn = useRef<HTMLButtonElement>(null);
  const translateOpener = useRef<Element | null>(null);
  const openTranslateMenuFromTouch = () => {
    translateOpener.current = document.activeElement;
    setTranslateMenuOpen(true);
  };
  const returnTranslateFocus = useCallback(() => {
    if (!isMobileOrTablet) {
      translateChevron.current?.focus();
      return;
    }
    const opener = translateOpener.current;
    translateOpener.current = null;
    const target = opener instanceof HTMLElement && opener !== document.body && opener.isConnected ? opener : translateBarBtn.current;
    target?.focus();
  }, [isMobileOrTablet]);
  const closeTranslateMenu = useCallback(() => {
    setTranslateMenuOpen(false);
    returnTranslateFocus();
  }, [returnTranslateFocus]);
  const translatePress = useLongPress(() => { if (translateMenuAllowed) openTranslateMenuFromTouch(); });

  // Un article de flux YouTube EST la vidéo : on la montre en tête, sauf si le
  // corps porte déjà la même (l'injection ci-dessus l'a alors transformée en
  // façade).
  const headFacadeHtml = useMemo(() => {
    const ref = inlineVideos ? articleVideoRef(selectedArticle?.url || '') : null;
    if (!ref || body.videoIds.includes(ref.id)) return '';
    return facadeMarkup(ref, youtubeThumbnail(ref.id), { play: videoPlayLabel, open: videoOpenLabel });
  }, [inlineVideos, selectedArticle?.url, body.videoIds, videoPlayLabel, videoOpenLabel]);
  const headFacadeProp = useMemo(() => ({ __html: headFacadeHtml }), [headFacadeHtml]);

  // Repli des libellés de la barre d'outils par MESURE (voir `useToolbarFold` et
  // le commentaire de `.toolbar-label` dans index.css). `deps` : tout ce qui
  // change un libellé ou fait apparaître la barre. Avant le retour anticipé
  // ci-dessous (règle des hooks) : d'où `selectedArticle?.` et non `article.`.
  // Font control targets the mobile-specific size on touch, the (synced)
  // theme value on desktop — so adjusting on a phone never resizes desktop.
  const fontVal = isMobileOrTablet ? mobileReadingFontSize : bodySize;
  const { min: fontMin, max: fontMax } = isMobileOrTablet ? READING_BODY_BOUNDS.touch : READING_BODY_BOUNDS.desktop;
  const decFont = () => (isMobileOrTablet ? setMobileReadingFontSize(mobileReadingFontSize - 1) : decreaseFont());
  const incFont = () => (isMobileOrTablet ? setMobileReadingFontSize(mobileReadingFontSize + 1) : increaseFont());

  // Barre personnalisable (Préférences → Mise en page), desktop seulement.
  // Masquer RETIRE ; les séparateurs suivent les groupes affichés.
  const shown = useToolbarShown();
  const { labels: allLabels, toggleArticleLabel } = useFeedStore();
  const showBackBtn = !!showBack && shown('back');
  const showReadBtn = shown('read');
  const showStarBtn = shown('star');
  const showReadLaterBtn = shown('readLater');
  const showLabelsBtn = shown('labels');
  const showFullBtn = !!selectedArticle?.url && shown('fullContent');
  const showSummarizeBtn = showSummarizeBarBtn && shown('summarize');
  const showTranslateBtn = aiUsable && shown('translate');
  const showOriginalBtn = !!safeHref(selectedArticle?.url) && shown('original');
  const showShareBtn = !!selectedArticle?.url && shown('share');
  const showInstapaperBtn = instapaperOn && !!safeHref(selectedArticle?.url) && shown('instapaper');
  const showFocusBtn = shown('focus');
  const showFontBtn = shown('fontSize');
  const markGroup = showReadBtn || showStarBtn || showReadLaterBtn;
  const toolGroup = showFullBtn || showSummarizeBtn || showTranslateBtn || showOriginalBtn || showShareBtn || showInstapaperBtn;
  const [, sepLabels, sepTools] = separatorsBefore([markGroup, showLabelsBtn, toolGroup]);
  const readingBarEmpty = !showBackBtn && !markGroup && !showLabelsBtn && !toolGroup && !showFocusBtn && !showFontBtn;
  // ☰ de secours (L-10, relecture 1.9.0). En 2 colonnes et en grille,
  // l'article ouvert cache la liste (`showBack`) : « Retour » masqué et barre
  // latérale fermée, plus rien ne permettait d'en sortir sans clavier. Desktop
  // seulement (Retour est toujours là ailleurs), pas en focus lecture, qui
  // cache la barre latérale de toute façon et se quitte d'un double-clic.
  const showSidebarRescue = !isMobileOrTablet && !!showBack && !showBackBtn && !sidebarVisible && !readingFocus;
  const openSidebarFromPane = () => { flushSync(toggleSidebar); focusSidebar(); };
  const sidebarRescueIcon = (
    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5M3.75 17.25h16.5" />
    </svg>
  );

  // Chaque bouton de la barre, masqué ou non, a sa commande dans la palette
  // (`toolbarCommands.ts`) : mêmes conditions que le bouton, même gestionnaire.
  // Résumer et Traduire gardent `action:aiSummarize` / `action:aiTranslate`.
  useToolbarCommands(() => {
    const a = selectedArticle;
    if (!a) return [];
    const offers: ToolbarOffer[] = [
      { command: 'read', item: 'read', label: t(a.read ? 'preferences.shortcuts.markUnread' : 'preferences.shortcuts.markRead') },
      { command: 'star', item: 'star', label: t(a.starred ? 'articleRow.removeStar' : 'articleRow.addStar') },
      { command: 'readLater', item: 'readLater', label: t(a.labels?.includes(READ_LATER_LABEL) ? 'articleRow.removeReadLater' : 'palette.readLaterAdd') },
      // Créer une étiquette : la palette ne la propose qu'avec un nom saisi
      // (`palette.labelCreate`). Sans elle, masquer « Étiquettes » rendait
      // impossible toute étiquette nouvelle — greader n'en crée qu'en posant.
      { command: 'newLabel', item: 'labels', label: t('palette.labelCreate', { name: '' }) },
      { command: 'focus', item: 'focus', label: t(readingFocus ? 'readingPane.focusExit' : 'readingPane.focusEnter') },
    ];
    if (showBack) offers.push({ command: 'back', item: 'back', label: t('readingPane.back') });
    // Même liste que `LabelMenu` : ni les catégories, ni « À lire plus tard ».
    for (const label of allLabels) {
      if (label.id === READ_LATER_LABEL || categoryIds.includes(label.id)) continue;
      const name = label.id.split('/label/').pop() ?? label.id;
      const has = !!a.labels?.includes(label.id);
      offers.push({ command: `label:${label.id}`, item: 'labels', label: t(has ? 'palette.labelRemove' : 'palette.labelAdd', { name }) });
    }
    if (a.url && !extracting) {
      offers.push({ command: 'fullContent', item: 'fullContent', label: showingExtract ? t('readingPane.showRss') : t('readingPane.fullContent') });
    }
    if (showTranslatedBody) offers.push({ command: 'showSource', item: 'translate', label: t('ai.showSource') });
    if (safeHref(a.url)) offers.push({ command: 'original', item: 'original', label: t('preferences.shortcuts.openOriginal') });
    if (a.url) offers.push({ command: 'share', item: 'share', label: canNativeShare ? t('readingPane.share') : t('readingPane.copyLink') });
    if (instapaperOn && safeHref(a.url) && online && !instapaperSaving) offers.push({ command: 'instapaper', item: 'instapaper', label: t('instapaper.save') });
    if (fontVal > fontMin) offers.push({ command: 'fontDown', item: 'fontSize', label: t('sidebar.reduceText') });
    if (fontVal < fontMax) offers.push({ command: 'fontUp', item: 'fontSize', label: t('sidebar.enlargeText') });
    return offers;
  }, (command, arg) => {
    const a = selectedArticle;
    if (!a) return;
    if (command === 'read') void toggleRead(a);
    else if (command === 'star') void toggleStar(a);
    else if (command === 'readLater') void toggleReadLater(a);
    else if (command === 'focus') toggleReadingFocus();
    else if (command === 'back') selectArticle(null);
    else if (command.startsWith('label:')) void toggleArticleLabel(a, command.slice('label:'.length));
    else if (command === 'newLabel' && arg?.trim()) void toggleArticleLabel(a, `user/-/label/${arg.trim()}`);
    else if (command === 'fullContent') {
      if (showingExtract) { setExtractedContent(null); lastExtractedId.current = null; } else void handleExtract();
    }
    else if (command === 'showSource') tr.showSource();
    // La même ouverture que la touche O (`openExternal`, REG-027), pas une copie.
    else if (command === 'original') openExternal(a.url);
    else if (command === 'share') void shareArticle(a);
    else if (command === 'instapaper') void saveArticleToInstapaper(a);
    else if (command === 'fontDown') decFont();
    else if (command === 'fontUp') incFont();
  });

  const toolbarRef = useRef<HTMLDivElement>(null);
  useToolbarFold(toolbarRef, [
    !!selectedArticle, isMobileOrTablet, aiUsable, showSummarizeBarBtn,
    articleTranslationState, showTranslatedBody, extracting, showingExtract,
    selectedArticle?.read, selectedArticle?.starred, i18n.language, shown,
    // La barre se démonte et se remonte quand elle se vide ou se remplit
    // (Retour seul visible et passage en 2 colonnes, article sans URL…) :
    // sans ceci, la nouvelle barre ne recevait jamais son repli.
    readingBarEmpty, showBack, showSidebarRescue,
    // Le bouton Instapaper apparaît quand le compte branche son jeton.
    showInstapaperBtn,
  ]);

  if (!selectedArticle) {
    return (
      <div className="h-full flex items-center justify-center edge-px-0" style={{ background: 'var(--panel-bg)' }}>
        <div className="text-center">
          <svg
            className="w-12 h-12 mx-auto mb-3"
            style={{ color: 'var(--panel-border)' }}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={1}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18a8.967 8.967 0 00-6 2.292m0-14.25v14.25" />
          </svg>
          <p className="text-sm" style={{ color: 'var(--list-summary)' }}>
            {t('readingPane.noArticle')}
          </p>
          {/* Filet : en Focus sans article (ni liste ni barre latérale, pas
              de barre d'outils), seul Échap en sortait — rien au doigt sur un
              iPad en paysage. */}
          {readingFocus && (
            <button
              type="button"
              data-focus-exit
              onClick={() => setReadingFocus(false)}
              className="mt-2 min-h-[44px] px-3 text-sm font-medium underline underline-offset-2"
              style={{ color: 'var(--accent)' }}
            >
              {t('readingPane.focusExit')}
            </button>
          )}
        </div>
      </div>
    );
  }

  const article = selectedArticle;
  // Sans auteur de FreshRSS, celui de l'article complet affiché (m11).
  // L'icône du flux devant son nom (issue #38) : la même que dans la barre
  // latérale et la liste, gardée par le serveur. Sans abonnement connu (flux
  // retiré depuis), la pastille-lettre.
  const feedIconUrl = article ? subscriptions.find((s) => s.id === article.sourceId)?.iconUrl : undefined;
  const author = displayAuthor(article?.author, extractFor === article?.id ? extractedContent?.byline : undefined, showingExtract);
  const date = formatArticleDate(article.published);

  // Traduction de l'article : le bouton (barre d'outils, barre du bas), son
  // libellé et la notice au-dessus du corps.
  const tr = articleTranslation;
  // Une demande qui attend l'extrait s'affiche comme partie : « Traduction… ».
  const trLoading = tr.state === 'loading' || translateQueued;
  const shownTitle = showTranslatedBody && tr.title ? tr.title : articleTitle(article, t);
  // Langue du texte affiché (WCAG 3.1.2, idée I4 de la campagne 1.11.5-r3).
  // Traduit : celle de la traduction, une étiquette BCP 47 de la liste fermée
  // (`AI_LANGUAGES`) ; une traduction partielle garde la fin dans la langue
  // d'origine, son corps n'en porte donc aucune. Original : seulement l'article
  // complet affiché, dans la langue que sa page déclare (`<html lang>`, rendue
  // par l'extraction), revérifiée ici — elle vient d'IndexedDB —, sauf si le
  // texte la dément nettement (`pageLang`). Le contenu RSS
  // et le titre n'en portent pas : FreshRSS ne la donne pas, rien n'est deviné.
  const shownTitleLang = showTranslatedBody && tr.title && isAiLanguage(tr.lang) ? tr.lang : undefined;
  const shownBodyLang = showTranslatedBody
    ? (!tr.partial && isAiLanguage(tr.lang) ? tr.lang : undefined)
    : (showingExtract ? pageLang : undefined);
  // Pendant une demande, même par-dessus une traduction affichée (« Traduire
  // en → allemand » sur du français), le bouton dit « Traduction… » et attend :
  // basculer sur la source le temps que les lots arrivent ne voulait rien dire.
  const translateLabel = trLoading ? t('ai.translating') : showTranslatedBody ? t('ai.showSource') : t('ai.translateArticle');
  // « Texte source » reste possible hors ligne : la traduction est déjà là.
  const translateDisabled = trLoading || (!showTranslatedBody && (!online || !tr.canTranslate));
  const translateTitle = !showTranslatedBody && !tr.canTranslate ? t('ai.translation.nothing') : translateLabel;
  // « Réessayer avec… » sous l'erreur de traduction : seulement quand le serveur
  // a nommé le fournisseur fautif (502 / 422) — le suivant, dans l'ordre de l'admin.
  const retryNext = tr.error && tr.errorProvider !== undefined ? nextProvider(aiProviders, tr.errorProvider) : null;
  const translateAction = showTranslatedBody ? tr.showSource : () => translateWhenReady();
  const trLangName = tr.lang ? languageName(tr.lang, i18n.language) : '';
  let trNotice: string | null = null;
  let trPartial: string | null = null;
  if (trLoading) {
    trNotice = tr.progress && tr.progress.total > 1
      ? t('ai.translation.batch', { n: tr.progress.done + 1, m: tr.progress.total })
      : t('ai.translating');
  } else if (tr.state === 'same' && !tr.automatic) {
    trNotice = t('ai.translation.alreadyTarget', { lang: trLangName });
  } else if (tr.state === 'done' && showTranslatedBody && (tr.partialOf || tr.fellBackFrom)) {
    // Une traduction qui s'est déroulée comme prévu n'a pas de bandeau : sa
    // mention vit dans les métadonnées (`translatedChipFor`). Le bandeau ne reste
    // que pour ce qui doit se voir — une bascule (décision du 2026-10-20) et
    // une traduction partielle, qui garde « Traduit en {langue} par Y ».
    trNotice = [
      t('ai.translation.done', { lang: trLangName, name: tr.providerName ?? '' }),
      tr.fellBackFrom ? t('ai.fellBack', { name: tr.fellBackFrom }) : null,
    ].filter(Boolean).join(t('ai.separator'));
    if (tr.partialOf) trPartial = t('ai.translation.partial', { count: tr.partialOf.translated, m: tr.partialOf.total });
  }
  // « Traduit par Y » dans les métadonnées : même gabarit de puce que le temps
  // de lecture, mais en teintes neutres — c'est un état, pas une alerte. Jamais
  // tronquée en dessous de son texte (c'est la ligne d'auteur qui cède, sur
  // ordinateur) ; en variante compacte elle a sa propre ligne et ne se tronque
  // que si elle dépasse celle-ci. `title` porte le texte entier dans les deux.
  const translatedChipFor = (compact: boolean) => {
    if (!showTranslatedBody || !tr.providerName) return null;
    const label = t('ai.translation.by', { name: tr.providerName });
    return (
      <span
        title={label}
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap ${compact ? 'max-w-full' : 'flex-shrink-0'}`}
        style={{ color: 'var(--reading-meta)', background: 'var(--list-active)', border: '1px solid var(--panel-border)' }}
      >
        <TranslateIcon className="w-3 h-3 flex-shrink-0" />
        <span className={compact ? 'min-w-0 truncate' : ''}>{label}</span>
      </span>
    );
  };
  const chipCompact = translatedChipFor(true);

  function decreaseFont() {
    setFontSize('reading-body', String(clampReadingBody(bodySize - 1, false)));
  }
  function increaseFont() {
    setFontSize('reading-body', String(clampReadingBody(bodySize + 1, false)));
  }


  // Ce que le volet montre : l'extraction si elle est là, sinon le contenu du
  // flux — qui est DÉJÀ en mémoire, arrivé avec la liste. Le squelette ne
  // couvre plus que le cas où il n'y a réellement rien (flux sans contenu, en
  // attente de l'extraction). Jusqu'à la 1.4.10, un flux à extraction
  // automatique affichait le squelette même quand du texte était disponible :
  // c'est ce qui donnait à l'application son air de charger sans arrêt.
  // La règle vit dans `src/lib/readingBody.ts`, testée à part.
  //
  // L-06 : la porte (`effectiveAutoExtract`), plus le drapeau du flux relu
  // directement — oubli de la migration 1.6.0. Avec le seul réglage global,
  // l'avis « Article complet » suivait chaque extraction automatique, et un
  // flux sans contenu n'avait pas de squelette. Le squelette ne tient que tant
  // qu'une extraction peut encore arriver : pas après son échec, ni après
  // « Contenu RSS », qui retire l'extrait sans rien relancer (r3, anomalie 16).
  const bodyState = {
    rssHtml: article?.content,
    extractedHtml: extractedContent?.content ?? null,
    autoExtract: autoExtractComing({ applies: autoExtractApplies, extracting, settledFor: extractFor, articleId: article?.id }),
    forced: extractForced,
  };
  const showSkeleton = showsSkeleton(bodyState);

  // Durée de lecture du contenu AFFICHÉ. Elle grandit donc quand l'extraction
  // remplace le contenu du flux : le corps change sous les yeux du lecteur, la
  // pastille le suit. La cacher jusqu'à l'extraction n'avait de sens que tant
  // qu'il n'y avait rien à mesurer — désormais, seul le squelette la retient.
  const readingTime = readingMinutes(body.words);
  const showReadingTime = showsReadingTime(bodyState);

  // Le nom du flux l'ouvre. Du texte quand on y est déjà, ou sans abonnement.
  const sourceFeed = article && article.sourceId !== selectedFeedId ? subscriptions.find((f) => f.id === article.sourceId) : undefined;
  const openSource = sourceFeed ? () => { setReadingFocus(false); useFeedStore.getState().selectView(sourceFeed); } : undefined;
  // Un mot-clé se cherche dans la vue ouverte. L'article qui cache la liste
  // (téléphone, grille, Focus) se referme pour montrer les résultats.
  const searchKeyword = (tag: string) => {
    setReadingFocus(false);
    if (showBack || breakpoint === 'mobile') selectArticle(null);
    void useFeedStore.getState().search(tag);
  };

  // One listener for every facade (head + inline): swap in the real player.
  // The iframe is built through the DOM API, so the sanitizer never sees it.
  const handleVideoClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    // Un lien `#…` du corps défile dans le volet, sans toucher l'historique
    // (sur Android, le saut de fragment fermait l'article ; relecture 1.12.0-r2).
    // Un appel de note l'ouvre sur place, en bulle.
    const call = (e.target as Element).closest?.<HTMLElement>('a[href*="#"]');
    if (call && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      const html = footnoteOf(call, e.currentTarget, article?.url);
      if (html) {
        e.preventDefault();
        setNote({ anchor: call, html, articleId: article?.id });
        return;
      }
    }
    if (followInPageAnchor(e.nativeEvent, e.currentTarget, scrollContainerRef.current, article?.url)) return;
    const facade = (e.target as Element).closest?.('.yt-facade') as HTMLElement | null;
    if (!facade) return;
    const id = facade.getAttribute('data-yt-id');
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();

    if (isOffline()) {
      if (!facade.querySelector('.yt-facade__offline')) {
        const note = document.createElement('div');
        note.className = 'yt-facade__offline';
        note.textContent = t('readingPane.videoOffline');
        facade.appendChild(note);
      }
      return;
    }

    const start = facade.getAttribute('data-yt-start');
    const params = new URLSearchParams({ autoplay: '1' });
    if (start) params.set('start', start);
    const frame = document.createElement('iframe');
    frame.className = 'yt-facade__frame';
    frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?${params}`;
    // `autoplay` must be delegated here: for a cross-origin iframe the feature
    // is off by default, so autoplay=1 in the URL alone leaves the player
    // paused and costs the user a second click. (iOS still blocks autoplay with
    // sound at OS level — nothing to do about that.)
    frame.allow = 'autoplay; accelerometer; encrypted-media; picture-in-picture; fullscreen';
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.allowFullscreen = true;
    facade.replaceChildren(frame);
  };

  return (
    <div
      className="reading-pane h-full flex flex-col relative"
      style={{ background: 'var(--panel-bg)' }}
      // Pas sur téléphone, où le Focus ne change rien à l'écran : un double
      // toucher dans la marge l'allumait en douce, et il apparaissait sans
      // article après une rotation.
      onDoubleClick={(e) => { if (breakpoint !== 'mobile' && isFocusToggleTarget(e.target as Element)) toggleReadingFocus(); }}
    >
      {/* Mobile: no top toolbar — actions live in the bottom bar. Just a thin
          progress line at the very top. */}
      {/* Aussi sur desktop quand tous les boutons du volet sont masqués :
          la barre n'est plus rendue, la progression reste. */}
      {(isMobileOrTablet || readingBarEmpty) && (
        <ReadingProgress articleId={selectedArticle?.id} container={scrollContainerRef} className="top-0 z-10" />
      )}

      {/* Sticky toolbar (desktop) */}
      {!isMobileOrTablet && !readingBarEmpty && (
      <div
        ref={toolbarRef}
        className="reading-toolbar flex-shrink-0 px-2 md:px-4 py-1.5 flex items-center gap-1 relative overflow-x-auto min-h-[45px]"
        style={{
          background: 'var(--panel-header-bg)',
          borderBottom: '1px solid var(--panel-border)',
        }}
      >
        {/* ☰ de secours, dans la barre quand elle est là. */}
        {showSidebarRescue && (
          <button
            type="button"
            onClick={openSidebarFromPane}
            className="toolbar-icon-btn p-1.5 rounded-lg transition-colors hover-tint mr-1"
            style={{ color: 'var(--list-summary)' }}
            title={t('sidebar.showSidebar')}
            aria-label={t('sidebar.showSidebar')}
          >
            {sidebarRescueIcon}
          </button>
        )}

        {/* Back (2-panel mode) */}
        {showBackBtn && (
          <button
            onClick={() => selectArticle(null)}
            className="toolbar-icon-btn p-1.5 rounded-lg transition-colors hover-tint mr-1"
            style={{ color: 'var(--accent)' }}
            title={t('readingPane.back')}
            aria-label={t('readingPane.back')}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
          </button>
        )}

        {/* Desktop: full inline action toolbar. Mobile has its own bottom bar
            (see below). */}
        {/* Mark read / unread */}
        {showReadBtn && <ActionBtn
          icon={article.read ? (
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75" />
            </svg>
          ) : (
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 9v.906a2.25 2.25 0 01-1.183 1.981l-6.478 3.488M2.25 9v.906a2.25 2.25 0 001.183 1.981l6.478 3.488m8.839 2.51l-4.66-2.51m0 0l-1.023-.55a2.25 2.25 0 00-2.134 0l-1.022.55m0 0l-4.661 2.51m16.5 1.615a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V8.844a2.25 2.25 0 011.183-1.981l7.5-4.039a2.25 2.25 0 012.134 0l7.5 4.039a2.25 2.25 0 011.183 1.98V17.25z" />
            </svg>
          )}
          label={article.read ? t('readingPane.markUnread') : t('readingPane.markRead')}
          active={!article.read}
          activeColor="var(--accent)"
          onClick={() => toggleRead(article)}
        />}

        {/* Star — l'appui long (classer) disparaît avec le bouton. */}
        {showStarBtn && <ActionBtn
          icon={
            <svg
              className="w-4 h-4"
              fill={article.starred ? 'currentColor' : 'none'}
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z" />
            </svg>
          }
          label={t('readingPane.star')}
          active={article.starred}
          activeColor="var(--star-color)"
          highlight
          onClick={() => toggleStar(article)}
          onFile={(a) => setFiling({ prefix: STARRED_PREFIX, ...a })}
        />}

        {/* Read Later */}
        {showReadLaterBtn && <ActionBtn
          icon={
            <ReadLaterIcon filled={article.labels?.includes(READ_LATER_LABEL)} className="w-4 h-4" strokeWidth={1.5} />
          }
          label={t('readingPane.readLater')}
          active={article.labels?.includes(READ_LATER_LABEL)}
          activeColor="var(--readlater-color)"
          highlight
          onClick={() => toggleReadLater(article)}
          onFile={(a) => setFiling({ prefix: READ_LATER_PREFIX, ...a })}
        />}

        {sepLabels && <ToolbarSeparator />}

        {/* Labels */}
        {showLabelsBtn && <LabelMenu article={article} />}

        {sepTools && <ToolbarSeparator />}

        {/* Extract full content */}
        {showFullBtn && (
          <button
            onClick={showingExtract ? () => { setExtractedContent(null); lastExtractedId.current = null; } : () => { void handleExtract(); }}
            disabled={extracting}
            className="action-btn flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold transition-all duration-200"
            style={{
              color: showingExtract ? 'var(--accent)' : 'var(--reading-meta)',
              background: showingExtract ? 'var(--accent-glow)' : 'transparent',
              border: showingExtract ? '1.5px solid color-mix(in srgb, var(--accent) 30%, transparent)' : '1.5px solid transparent',
            }}
            title={showingExtract ? t('readingPane.showRss') : t('readingPane.fullContent')}
          >
            {extracting ? (
              <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182" />
              </svg>
            ) : (
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
              </svg>
            )}
            <span className="toolbar-label">{extracting ? t('readingPane.extracting') : showingExtract ? t('readingPane.showRss') : t('readingPane.fullContent')}</span>
          </button>
        )}

        {showSummarizeBtn && (
          <button
            type="button"
            onClick={(e) => {
              focusAiPanel.current = document.activeElement === e.currentTarget;
              summarizeFromBar();
            }}
            disabled={!online}
            className="action-btn flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold transition-all duration-200"
            style={{ color: 'var(--reading-meta)', background: 'transparent', border: '1.5px solid transparent' }}
            title={t('ai.summarizeAction')}
            aria-label={t('ai.summarizeAction')}
          >
            <SummarizeIcon className="w-4 h-4" />
            <span className="toolbar-label">{t('ai.summarizeAction')}</span>
          </button>
        )}

        {/* Traduire l'article — bouton scindé : l'action, et un chevron qui
            ouvre « Traduire en… » / « Traduire avec… ». */}
        {showTranslateBtn && (
          <div className="action-split inline-flex items-center flex-shrink-0">
            {/* Pendant la demande : inerte mais focalisable (`aria-disabled`),
                comme le chevron — `disabled` jetait le focus sur la page. */}
            <button
              type="button"
              onClick={trLoading ? undefined : translateAction}
              disabled={translateDisabled && !trLoading}
              aria-disabled={trLoading || undefined}
              aria-busy={trLoading}
              className="action-btn flex items-center gap-1.5 pl-3 pr-2 py-1.5 rounded-l-full text-[11px] font-semibold transition-all duration-200"
              style={{
                color: showTranslatedBody ? 'var(--accent)' : 'var(--reading-meta)',
                background: showTranslatedBody ? 'var(--accent-glow)' : 'transparent',
                border: showTranslatedBody ? '1.5px solid color-mix(in srgb, var(--accent) 30%, transparent)' : '1.5px solid transparent',
              }}
              title={translateTitle}
              aria-label={translateLabel}
            >
              {trLoading ? <SpinIcon className="w-4 h-4" /> : <TranslateIcon className="w-4 h-4" />}
              <span className="toolbar-label">{translateLabel}</span>
            </button>
            <button
              ref={translateChevron}
              type="button"
              onClick={() => { if (translateMenuAllowed) setTranslateMenuOpen((o) => !o); }}
              disabled={!translateMenuReachable}
              aria-disabled={translateMenuBusy || undefined}
              aria-label={t('ai.translateArticleMenu')}
              title={t('ai.translateArticleMenu')}
              aria-haspopup="menu"
              aria-expanded={translateMenuShown}
              className="action-btn flex items-center pl-1 pr-2 py-1.5 rounded-r-full transition-all duration-200"
              style={{
                color: showTranslatedBody ? 'var(--accent)' : 'var(--reading-meta)',
                background: showTranslatedBody ? 'var(--accent-glow)' : 'transparent',
                // Pas de filet à gauche : celui de la moitié principale sépare.
                // Propriétés détaillées : `border` + `borderLeft` mêlés se
                // contredisent quand le style change (React le signale).
                borderStyle: 'solid',
                borderWidth: '1.5px 1.5px 1.5px 0',
                borderColor: showTranslatedBody ? 'color-mix(in srgb, var(--accent) 30%, transparent)' : 'transparent',
              }}
            >
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
              </svg>
            </button>
          </div>
        )}

        {/* Open original — seulement une URL http(s) (`safeHref`) */}
        {showOriginalBtn && (
          <a
            href={safeHref(article.url)}
            target="_blank"
            rel="noopener noreferrer"
            className="action-btn flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold transition-all duration-200"
            style={{
              color: 'var(--reading-meta)',
              border: '1.5px solid transparent',
            }}
            title={t('readingPane.openOriginal') + (openOriginalKey ? ` (${keyLabel(openOriginalKey, t)})` : '')}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
            </svg>
            <span className="toolbar-label toolbar-label-secondary">{t('readingPane.openOriginal')}</span>
          </a>
        )}

        {/* Partager / copier le lien */}
        {showShareBtn && (
          <button
            onClick={() => shareArticle(article)}
            className="action-btn flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold transition-all duration-200"
            style={{ color: 'var(--reading-meta)', border: '1.5px solid transparent' }}
            title={canNativeShare ? t('readingPane.share') : t('readingPane.copyLink')}
            aria-label={canNativeShare ? t('readingPane.share') : t('readingPane.copyLink')}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 100 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186l9.566-5.314m-9.566 7.5l9.566 5.314m0 0a2.25 2.25 0 103.935 2.186 2.25 2.25 0 00-3.935-2.186zm0-12.814a2.25 2.25 0 103.933-2.185 2.25 2.25 0 00-3.933 2.185z" />
            </svg>
            <span className="toolbar-label toolbar-label-secondary">{canNativeShare ? t('readingPane.share') : t('readingPane.copyLink')}</span>
          </button>
        )}

        {/* Enregistrer sur Instapaper : icône générique, pas le logo
            d'Instapaper (leurs conditions interdisent de laisser croire à un
            partenariat). */}
        {showInstapaperBtn && (
          <button
            onClick={() => saveArticleToInstapaper(article)}
            disabled={!online || !!instapaperSaving}
            aria-busy={instapaperSaving === article.id}
            className="action-btn flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold transition-all duration-200 disabled:opacity-40 disabled:cursor-default"
            style={{ color: 'var(--reading-meta)', border: '1.5px solid transparent' }}
            title={t('instapaper.save')}
            aria-label={t('instapaper.save')}
          >
            <InstapaperIcon className="w-4 h-4" strokeWidth={1.5} />
            <span className="toolbar-label toolbar-label-secondary">{t('instapaper.save')}</span>
          </button>
        )}

        {/* Spacer */}
        <div className="toolbar-spacer flex-1 min-w-0" />

        {/* Reading Focus toggle (hide sidebar + list) */}
        {showFocusBtn && <button
          onClick={toggleReadingFocus}
          className="toolbar-icon-btn p-1.5 rounded-lg transition-colors hover-tint flex-shrink-0"
          style={{ color: readingFocus ? 'var(--accent)' : 'var(--list-summary)' }}
          title={`${readingFocus ? t('readingPane.focusExit') : t('readingPane.focusEnter')} — ${t('readingPane.focusHint')}`}
          aria-label={t('readingPane.focusEnter')}
          aria-pressed={readingFocus}
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
            {readingFocus ? (
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 9V4.5M9 9H4.5M9 9L3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5l5.25 5.25" />
            ) : (
              <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9M20.25 20.25v-4.5m0 4.5h-4.5m4.5 0L15 15M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15" />
            )}
          </svg>
        </button>}

        {/* Font size — inline A-/A+ (desktop only) */}
        {showFontBtn && <div className="flex items-center gap-0.5 flex-shrink-0">
          <button
            onClick={decFont}
            className="toolbar-icon-btn p-1 rounded transition-colors hover-tint"
            style={{ color: 'var(--list-summary)' }}
            title={`${t('sidebar.reduceText')} (${fontVal}px)`}
            aria-label={`${t('sidebar.reduceText')} (${fontVal}px)`}
            disabled={fontVal <= fontMin}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 12h-15" />
            </svg>
          </button>
          <span
            className="font-size-value text-[10px] font-mono min-w-[28px] text-center"
            style={{ color: 'var(--list-summary)' }}
          >
            {fontVal}
          </span>
          <button
            onClick={incFont}
            className="toolbar-icon-btn p-1 rounded transition-colors hover-tint"
            style={{ color: 'var(--list-summary)' }}
            title={`${t('sidebar.enlargeText')} (${fontVal}px)`}
            aria-label={`${t('sidebar.enlargeText')} (${fontVal}px)`}
            disabled={fontVal >= fontMax}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
            </svg>
          </button>
        </div>}

        {/* Reading progress bar — overlays bottom border */}
        <ReadingProgress articleId={selectedArticle?.id} container={scrollContainerRef} className="bottom-0" />
      </div>
      )}

      {/* Article content wrapper — relative for ghost positioning.
          On mobile, locally override the reading-body font size so both the
          rendered article and the swipe-preview ghost use the mobile size. */}
      <div
        ref={contentWrapperRef}
        className="flex-1 relative overflow-hidden min-h-0"
        style={isMobileOrTablet ? ({ '--fs-reading-body': mobileReadingFontSize + 'px' } as CSSProperties) : undefined}
      >
        {/* ☰ de secours sans barre du volet : il flotte en haut à gauche de
            l'article, comme celui de la liste (`.list-sidebar-reveal`). */}
        {showSidebarRescue && readingBarEmpty && (
          <div className="list-sidebar-reveal-anchor">
            <button
              type="button"
              onClick={openSidebarFromPane}
              className="list-sidebar-reveal"
              title={t('sidebar.showSidebar')}
              aria-label={t('sidebar.showSidebar')}
            >
              {sidebarRescueIcon}
            </button>
          </div>
        )}
        <div
          ref={scrollContainerRef}
          // Focalisable par script seulement : un bouton qui disparaît avec son
          // clic (« Réessayer ») y laisse le focus plutôt que sur `<body>`.
          tabIndex={-1}
          className="absolute inset-0 overflow-y-auto nice-scroll outline-none edge-px-0"
          // `pinch-zoom` : sans lui, `pan-y` interdit aussi le zoom à deux
          // doigts dans l'article, là où il sert le plus.
          style={isMobileOrTablet ? { touchAction: 'pan-y pinch-zoom', overscrollBehaviorX: 'none', paddingBottom: '52px' } : undefined}
        >
          <article
            ref={articleRef}
            className={`article-enter px-4 py-4 md:px-8 md:py-6 lg:px-12 lg:py-8${limitReadingColumn ? ' reading-column-limited' : ''}`}
            style={limitReadingColumn ? ({ '--reading-column-width': `${readingColumnWidth}px` } as CSSProperties) : undefined}
          >
          {/* Source / Author / Date / Reading time */}
          {isMobileOrTablet ? (
            /* ── Mobile: 2-line — left: source+meta, right: reading time ── */
            <>
            <div className={`flex items-stretch gap-3 ${chipCompact ? 'mb-1.5' : 'mb-3'}`}>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  {showListFavicons && <FeedFavicon iconUrl={feedIconUrl} title={article.source} size={14} />}
                  <SourceName name={article.source} onOpen={openSource} />
                </div>
                <div className="text-xs truncate mt-0.5" style={{ color: 'var(--reading-meta)' }}>
                  {/* L'auteur isolé : écrit de droite à gauche (persan, arabe),
                      il emportait le jour avec lui et coupait la date en deux. */}
                  {author && <><bdi>{author}</bdi>{' · '}</>}{date}
                </div>
              </div>
              {showReadingTime && (
                <span
                  className="flex items-center gap-1 px-2.5 rounded-lg text-[11px] font-medium flex-shrink-0"
                  style={{ color: 'var(--accent)', background: 'var(--accent-glow)' }}
                >
                  <svg className="w-3 h-3 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  {t('readingPane.readingTime', { count: readingTime })}
                </span>
              )}
            </div>
            {/* Sa propre ligne, sous source et date, sur toute la largeur : à
                côté, à 320 px, elle ne laissait que 69 px à la colonne de
                gauche et coupait la date. Elle ne se tronque que si elle
                dépasse la ligne. */}
            {chipCompact && <div className="mb-3 min-w-0">{chipCompact}</div>}
            </>
          ) : (
            /* ── Desktop: single-line layout ── */
            <div className="flex items-center gap-2 mb-3">
              {showListFavicons && <FeedFavicon iconUrl={feedIconUrl} title={article.source} size={14} />}
              <SourceName name={article.source} onOpen={openSource} />
              {author && (
                <>
                  <span className="flex-shrink-0" style={{ color: 'var(--reading-meta)' }}>·</span>
                  {/* C'est l'auteur (souvent une adresse e-mail) qui cède la place :
                      `flex-shrink: 1000` lui fait absorber presque tout le manque de
                      largeur, la source ne se coupe qu'une fois l'auteur réduit à rien.
                      À poids égal, les deux se coupaient ensemble (« CLO… » dans une
                      colonne de 480 px). */}
                  <span className="text-xs min-w-0 truncate" title={author} style={{ color: 'var(--reading-meta)', flexShrink: 1000 }}>
                    {author}
                  </span>
                </>
              )}
              <span className="flex-shrink-0" style={{ color: 'var(--reading-meta)' }}>·</span>
              <span className="text-xs flex-shrink-0 whitespace-nowrap" style={{ color: 'var(--reading-meta)' }}>{date}</span>
              {translatedChipFor(false)}
              {showReadingTime && (
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium flex-shrink-0 whitespace-nowrap"
                  style={{
                    color: 'var(--accent)',
                    background: 'var(--accent-glow)',
                  }}
                >
                  <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  {t('readingPane.readingTime', { count: readingTime })}
                </span>
              )}
            </div>
          )}

          {/* Title — links to the original article (URL http(s) seulement,
              `safeHref` ; sinon le titre reste du texte) */}
          {safeHref(article.url) ? (
            <a
              href={safeHref(article.url)}
              target="_blank"
              rel="noopener noreferrer"
              className="block mb-4 hover:underline"
              title={t('readingPane.openOriginal')}
            >
              <h1
                dir="auto"
                lang={shownTitleLang}
                className="font-bold leading-tight article-title-target reading-title"
                data-theme="reading-title"
                style={{ color: 'var(--reading-title)', fontSize: 'var(--fs-reading-title)' }}
              >
                {shownTitle}
              </h1>
            </a>
          ) : (
            <h1
              dir="auto"
              lang={shownTitleLang}
              className="font-bold leading-tight mb-4 article-title-target reading-title"
              data-theme="reading-title"
              style={{ color: 'var(--reading-title)', fontSize: 'var(--fs-reading-title)' }}
            >
              {shownTitle}
            </h1>
          )}

          {/* Tags & Labels */}
          {(() => {
            const feedTags = shownTags(article.tags);
            const userLabels = userLabelsOf(article, categoryIds, folderIds);
            if (!feedTags.length && !userLabels.length && !showSummarizePill) return null;
            return (
              <div className="flex flex-wrap items-center gap-1.5 mb-5">
                {/* User labels as pills with theme colors */}
                {userLabels.map((label) => {
                  const { name, color, ink } = labelPill(label, getLabelColor(label));
                  return (
                    <span
                      key={label}
                      data-label-id={label}
                      className="inline-flex items-center gap-1 pl-2.5 pr-2 py-1 rounded-[13px] max-w-full [overflow-wrap:anywhere] text-[11px] font-semibold"
                      style={{
                        background: color,
                        color: ink,
                      }}
                    >
                      <svg className="w-3 h-3 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z" />
                      </svg>
                      <span className="min-w-0">{name}</span>
                    </span>
                  );
                })}
                {/* Feed tags — subtle style */}
                {feedTags.map((tag) => (
                  <button
                    type="button"
                    key={tag}
                    className="inline-flex items-center px-2.5 py-1 rounded-[13px] max-w-full [overflow-wrap:anywhere] text-[11px] font-medium text-start keyword-pill"
                    title={t('readingPane.searchKeyword', { name: tag })}
                    onClick={() => searchKeyword(tag)}
                    style={{
                      background: 'var(--list-active)',
                      color: 'var(--reading-meta)',
                      border: '1px solid var(--panel-border)',
                    }}
                  >
                    {tag}
                  </button>
                ))}
                {showSummarizePill && (
                  <SummarizePill
                    disabled={!online}
                    onClick={(e) => {
                      focusAiPanel.current = document.activeElement === e.currentTarget;
                      summarizeFromBar();
                    }}
                  />
                )}
              </div>
            );
          })()}

          {showAiPanel && (
            // `contents` : sans boîte, seulement de quoi y trouver le titre
            // du panneau à focaliser (M-17).
            <div ref={aiPanelRef} className="contents">
              <AiSummary
                status={aiStatus} result={aiResult} error={aiError} errorProviderId={aiErrorProvider} providers={aiProviders}
                onSummarize={handleSummarize}
                disabled={!online}
                translation={aiTranslation} onTranslate={handleTranslateSummary}
                onShowSource={showSummarySource} targetLang={aiTargetLang}
              />
            </div>
          )}

          {/* Extraction error — demandée par le lecteur. L'échec d'une
              extraction AUTOMATIQUE se dit sous l'article, discrètement. */}
          {/* Annoncé (`role="alert"`, R3T1-4 ; hors de l'écran, c'est le
              message du bas qui l'est, `extractBoxAlert`), icône muette, et de quoi
              insister sur place : « Réessayer » rend le focus au volet
              (le bandeau disparaît pendant la tentative) et un nouvel échec
              revient ici, annoncé de nouveau. */}
          {extractError && !extractErrorAuto && inlineRetryFor !== article.id && (
            <div
              ref={extractBoxRef}
              role={extractBoxAlert ? 'alert' : undefined}
              className="mb-4 px-4 py-3 rounded-lg text-sm flex items-center gap-2"
              style={{ background: 'var(--danger-light)', color: 'var(--danger)', border: '1px solid var(--danger)' }}
            >
              <svg aria-hidden="true" className="w-4 h-4 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
              </svg>
              <span className="flex-1 min-w-0">{extractError}</span>
              <button
                type="button"
                onClick={() => {
                  scrollContainerRef.current?.focus({ preventScroll: true });
                  void handleExtract();
                }}
                className="flex-shrink-0 font-medium underline underline-offset-2 py-2 -my-2"
              >
                {t('readingPane.retry')}
              </button>
            </div>
          )}

          {/* Extraction notice — only for a MANUAL extraction on desktop. With
              auto-extract it pops in after the article (jarring), and on mobile
              it shifts the layout mid-swipe — so it's suppressed in both cases.
              Le réglage passe par la porte (`autoExtractSetting`, L-06), et
              l'avis se tait quand l'extrait n'est pas montré (L-04). */}
          {extractedContent && !autoExtractSetting && !isMobileOrTablet && readingBodyKind(bodyState) === 'extract' && (
            <div
              className="mb-4 px-4 py-2.5 rounded-lg text-xs flex items-center gap-2"
              style={{ background: 'var(--accent-glow)', color: 'var(--accent)' }}
            >
              <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
              </svg>
              {t('readingPane.fullContent')}
            </div>
          )}

          {/* Traduction de l'article — même gabarit que l'avis d'extraction, sur
              les trois formats : une bascule vers un fournisseur payant doit
              se voir. La région vivante reste montée (une région insérée avec
              son contenu n'est pas annoncée de façon fiable) ; l'erreur est une
              alerte à part. */}
          {aiUsable && (
            <div role="status" aria-live="polite">
              {/* Une traduction réussie n'a pas de bandeau (sa mention vit dans la
                  puce des métadonnées, hors de la région) : sans cette ligne, la
                  région passerait de « Traduction… » à vide et finirait en silence. */}
              {!trNotice && showTranslatedBody && tr.state === 'done' && (
                <span className="sr-only">{t('ai.translation.done', { lang: trLangName, name: tr.providerName ?? '' })}</span>
              )}
              {trNotice && (
                <div
                  className="mb-4 px-4 py-2.5 rounded-lg text-xs flex items-center gap-2"
                  style={{ background: 'var(--accent-glow)', color: 'var(--accent)' }}
                >
                  {trLoading ? <SpinIcon className="w-3.5 h-3.5 flex-shrink-0" /> : <TranslateIcon className="w-3.5 h-3.5 flex-shrink-0" />}
                  <span className="min-w-0 break-words">
                    {trNotice}
                    {trPartial && <span className="block mt-0.5">{trPartial}</span>}
                  </span>
                </div>
              )}
            </div>
          )}
          {tr.error && (
            <div className="mb-4">
              <div
                role="alert"
                className="px-4 py-3 rounded-lg text-sm flex items-center gap-2"
                style={{ background: 'var(--danger-light)', color: 'var(--danger)', border: '1px solid var(--danger)' }}
              >
                <svg className="w-4 h-4 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
                </svg>
                <span className="min-w-0 flex-1 break-words">{tr.error}</span>
              </div>
              {/* Sous l'alerte, pas dedans : la région vivante lit le message, pas le bouton. */}
              {retryNext && (
                <button
                  type="button"
                  onClick={() => tr.translate({ lang: tr.errorLang, providerId: retryNext.id })}
                  disabled={!online}
                  className={`mt-2 inline-flex items-center justify-center rounded-md text-xs font-semibold whitespace-nowrap hover:opacity-80 disabled:opacity-50 disabled:cursor-default ${isMobileOrTablet ? 'min-h-[44px] px-3.5' : 'h-8 px-3'}`}
                  style={{ border: '1px solid var(--danger)', color: 'var(--danger)', background: 'transparent' }}
                >
                  {t('ai.retryWith', { name: retryNext.name })}
                </button>
              )}
            </div>
          )}

          {/* Corps — le contenu disponible tout de suite ; squelette seulement
              s'il n'y a rien à montrer (voir `lib/readingBody.ts`) */}
          {/* Video first for a YouTube-feed article — the video IS the article */}
          {headFacadeHtml && (
            <div
              className="article-content"
              onClick={handleVideoClick}
              dangerouslySetInnerHTML={headFacadeProp}
            />
          )}

          {showSkeleton ? (
            <div dangerouslySetInnerHTML={SKELETON_PROP} />
          ) : (
            <div
              dir={shownBodyDir}
              lang={shownBodyLang}
              /* `reading-body-enter` ne joue qu'au MONTAGE de cet élément.
                 Changer d'article réutilise le même nœud, et la bascule
                 flux → extraction aussi : une seule réécriture d'`innerHTML`,
                 sans animation. Elle recrée bien les <img>, mais l'image
                 d'en-tête garde la MÊME URL (`displayedHtml` réinjecte celle du
                 flux si l'extraction l'a perdue), donc le cache la ressert.
                 Le seul montage réel qui reste est la sortie du squelette,
                 pour les articles dont le flux ne livre rien. */
              className="article-content leading-relaxed reading-body-enter"
              data-theme="reading-text"
              style={{ color: 'var(--reading-text)', fontSize: 'var(--fs-reading-body)' }}
              ref={watchBody}
              onClick={handleVideoClick}
              dangerouslySetInnerHTML={bodyProp}
            />
          )}

          {/* L'extraction AUTOMATIQUE a échoué (idée T2-2) : une ligne sous
              l'article, à la couleur des métadonnées — rien ne saute en tête
              pendant la lecture, sur aucun format —, et de quoi insister. */}
          {/* « Réessayer » disparaît avec son clic : le focus passe au volet
              (`scrollContainerRef`), et l'échec de la nouvelle tentative revient
              ICI, annoncé (`role="alert"`), avec de quoi insister encore. */}
          {extractError && (extractErrorAuto || inlineRetryFor === article.id) && extractFor === article.id && (
            <p
              ref={inlineErrorRef}
              className="mt-8 text-xs flex flex-wrap items-baseline gap-x-2"
              style={{ color: 'var(--reading-meta)' }}
              role={extractErrorAuto ? undefined : 'alert'}
            >
              <span>{extractError}</span>
              <button
                type="button"
                onClick={() => {
                  scrollContainerRef.current?.focus({ preventScroll: true });
                  void handleExtract({ inline: true });
                }}
                className="underline underline-offset-2 py-2 -my-2"
                style={{ color: 'var(--accent)' }}
              >
                {t('readingPane.retry')}
              </button>
            </p>
          )}
          {!showSkeleton && (
            <ArticleEnd
              article={article}
              next={nextInList}
              onNext={(next) => {
                // La carte change d'article sous le focus, tout en bas : il repart du haut.
                scrollContainerRef.current?.focus({ preventScroll: true });
                selectArticle(next);
              }}
              onBack={showBack ? () => selectArticle(null) : undefined}
            />
          )}
        </article>
        </div>
      </div>

      {note && note.articleId === article.id && <NoteBubble anchor={note.anchor} html={note.html} onClose={closeNote} />}

      {/* ── Mobile: bottom action bar (thumb-reachable) + ⋯ menu ── */}
      {isMobileOrTablet && (
        <div
          className="reading-bottombar absolute bottom-0 inset-x-0 z-10 flex items-stretch edge-px-0"
          style={{
            background: 'var(--panel-header-bg)',
            borderTop: '1px solid var(--panel-border)',
          }}
        >
          {showBack && (
            <button
              onClick={() => selectArticle(null)}
              title={t('readingPane.back')}
              aria-label={t('readingPane.back')}
              className="flex-shrink-0 flex items-center justify-center pl-3 pr-1.5 py-2 active-tint"
              style={{ color: 'var(--accent)' }}
            >
              <span
                className="w-9 h-9 rounded-full flex items-center justify-center"
                style={{ background: 'var(--accent-glow)' }}
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.4}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
                </svg>
              </span>
            </button>
          )}

          <LabelMenu article={article} variant="bar" />

          <BarBtn toggle active={article.starred} activeColor="var(--star-color)" label={t('readingPane.star')}
            onClick={() => toggleStar(article)}>
            <svg className="w-5 h-5" fill={article.starred ? 'currentColor' : 'none'} viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z" />
            </svg>
          </BarBtn>

          <BarBtn toggle active={article.labels?.includes(READ_LATER_LABEL)} activeColor="var(--readlater-color)" label={t('readingPane.readLater')}
            onClick={() => toggleReadLater(article)}>
            <ReadLaterIcon filled={article.labels?.includes(READ_LATER_LABEL)} className="w-5 h-5" strokeWidth={1.6} />
          </BarBtn>

          {article.url && (
            <BarBtn toggle active={showingExtract} activeColor="var(--accent)" label={t('readingPane.fullContent')}
              onClick={showingExtract ? () => { setExtractedContent(null); lastExtractedId.current = null; } : () => { void handleExtract(); }}>
              {extracting ? (
                <svg className="w-5 h-5 animate-spin" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182" />
                </svg>
              ) : (
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
                </svg>
              )}
            </BarBtn>
          )}

          {/* Traduire l'article : un appui = l'action, un appui long = le menu
              (aussi dans la feuille « … »). */}
          {aiUsable && (
            <BarBtn buttonRef={translateBarBtn} active={showTranslatedBody} activeColor="var(--accent)" label={translateLabel} title={translateTitle}
              disabled={translateDisabled && !trLoading} busy={trLoading} onClick={translateAction} press={translatePress}>
              {trLoading ? <SpinIcon className="w-5 h-5" /> : <TranslateIcon className="w-5 h-5" strokeWidth={1.6} />}
            </BarBtn>
          )}

          <BarBtn active={readSettingsOpen} activeColor="var(--accent)" label={t('readingPane.more')}
            onClick={() => setReadSettingsOpen((o) => !o)}>
            <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
            </svg>
          </BarBtn>

          <BottomSheet
            open={readSettingsOpen}
            onClose={() => setReadSettingsOpen(false)}
            title={t('readingPane.more')}
          >
            {/* Panneau masqué : « Résumer » ouvre la feuille « … » au doigt — la
                barre du bas est déjà pleine à 320 px (cibles sous 44 pt). */}
            {showSummarizeBarBtn && (
              <button
                type="button"
                onClick={() => { setReadSettingsOpen(false); summarizeFromBar(); }}
                disabled={!online}
                className="sheet-row w-full flex items-center gap-3 px-4 py-3 text-left disabled:cursor-default disabled:opacity-40"
                style={{ color: 'var(--reading-text)', borderBottom: '1px solid var(--panel-border)' }}
              >
                <SummarizeIcon className="w-5 h-5 flex-shrink-0" strokeWidth={1.6} />
                <span className="font-medium">{t('ai.summarizeAction')}</span>
              </button>
            )}
            {/* Lu / non lu : ouvrir un article le marque lu, et rien dans
                l'article ne permettait de revenir dessus sans retourner à la
                liste. Dans la feuille, la barre du bas étant pleine à 320 px. */}
            <button
              type="button"
              onClick={() => { setReadSettingsOpen(false); void toggleRead(article); }}
              className="sheet-row w-full flex items-center gap-3 px-4 py-3 text-left"
              style={{ color: 'var(--reading-text)', borderBottom: '1px solid var(--panel-border)' }}
            >
              <svg className="w-5 h-5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6} aria-hidden="true">
                {article.read ? (
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75" />
                ) : (
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 9v.906a2.25 2.25 0 01-1.183 1.981l-6.478 3.488M2.25 9v.906a2.25 2.25 0 001.183 1.981l6.478 3.488m8.839 2.51l-4.66-2.51m0 0l-1.023-.55a2.25 2.25 0 00-2.134 0l-1.022.55m0 0l-4.661 2.51m16.5 1.615a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V8.844a2.25 2.25 0 011.183-1.981l7.5-4.039a2.25 2.25 0 012.134 0l7.5 4.039a2.25 2.25 0 011.183 1.98V17.25z" />
                )}
              </svg>
              <span className="font-medium">{article.read ? t('readingPane.markUnread') : t('readingPane.markRead')}</span>
            </button>
            {safeHref(article.url) && (
              <a
                href={safeHref(article.url)} target="_blank" rel="noopener noreferrer"
                onClick={() => setReadSettingsOpen(false)}
                className="sheet-row flex items-center gap-3 px-4 py-3"
                style={{ color: 'var(--reading-text)' }}
              >
                <svg className="w-5 h-5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
                </svg>
                <span className="font-medium">{t('readingPane.openOriginal')}</span>
              </a>
            )}
            {article.url && (
              <button
                onClick={() => { setReadSettingsOpen(false); shareArticle(article); }}
                className="sheet-row w-full flex items-center gap-3 px-4 py-3 text-left"
                style={{ color: 'var(--reading-text)', borderTop: '1px solid var(--panel-border)' }}
              >
                <svg className="w-5 h-5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 100 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186l9.566-5.314m-9.566 7.5l9.566 5.314m0 0a2.25 2.25 0 103.935 2.186 2.25 2.25 0 00-3.935-2.186zm0-12.814a2.25 2.25 0 103.933-2.185 2.25 2.25 0 00-3.933 2.185z" />
                </svg>
                <span className="font-medium">{canNativeShare ? t('readingPane.share') : t('readingPane.copyLink')}</span>
              </button>
            )}
            {instapaperOn && safeHref(article.url) && (
              <button
                onClick={() => { setReadSettingsOpen(false); void saveArticleToInstapaper(article); }}
                disabled={!online || !!instapaperSaving}
                className="sheet-row w-full flex items-center gap-3 px-4 py-3 text-left disabled:cursor-default disabled:opacity-40"
                style={{ color: 'var(--reading-text)', borderTop: '1px solid var(--panel-border)' }}
              >
                <InstapaperIcon className="w-5 h-5 flex-shrink-0" strokeWidth={1.6} />
                <span className="font-medium">{t('instapaper.save')}</span>
              </button>
            )}
            {/* Au doigt, une infobulle ne se voit pas : « Rien à traduire » est
                écrit sous la rangée, qui garde son libellé pour nom accessible. */}
            {aiUsable && (['to', 'with'] as const).map((which) => (
              <button
                key={which}
                type="button"
                onClick={() => { setReadSettingsOpen(false); openTranslateMenuFromTouch(); }}
                disabled={!translateMenuAllowed}
                aria-labelledby={`translate-${which}-label`}
                aria-describedby={tr.canTranslate ? undefined : `translate-${which}-help`}
                className="sheet-row w-full flex items-center gap-3 px-4 py-3 text-left disabled:cursor-default"
                style={{ color: 'var(--reading-text)', borderTop: '1px solid var(--panel-border)' }}
              >
                <TranslateIcon className={`w-5 h-5 flex-shrink-0 ${translateMenuAllowed ? '' : 'opacity-40'}`} strokeWidth={1.6} />
                <span className="min-w-0">
                  <span id={`translate-${which}-label`} className={`block font-medium ${translateMenuAllowed ? '' : 'opacity-40'}`}>
                    {which === 'to' ? t('ai.translateTo') : t('ai.translateWith')}
                  </span>
                  {!tr.canTranslate && (
                    <span id={`translate-${which}-help`} className="block text-xs mt-0.5" style={{ color: 'var(--list-summary)' }}>
                      {t('ai.translation.nothing')}
                    </span>
                  )}
                </span>
              </button>
            ))}
            <div className="flex items-center justify-between gap-2 px-4 py-3" style={{ borderTop: '1px solid var(--panel-border)' }}>
              <span className="font-medium" style={{ color: 'var(--reading-text)' }}>{t('readingPane.textSize')}</span>
              <div className="flex items-center gap-2">
                <button onClick={decFont} disabled={fontVal <= fontMin}
                  aria-label={t('sidebar.reduceText')}
                  className="w-11 h-11 rounded-lg flex items-center justify-center hover-tint disabled:opacity-30"
                  style={{ color: 'var(--reading-text)', border: '1px solid var(--panel-border)' }}>
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M19.5 12h-15" /></svg>
                </button>
                <span className="font-mono text-sm min-w-[40px] text-center" style={{ color: 'var(--reading-text)' }}>{fontVal}px</span>
                <button onClick={incFont} disabled={fontVal >= fontMax}
                  aria-label={t('sidebar.enlargeText')}
                  className="w-11 h-11 rounded-lg flex items-center justify-center hover-tint disabled:opacity-30"
                  style={{ color: 'var(--reading-text)', border: '1px solid var(--panel-border)' }}>
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" /></svg>
                </button>
              </div>
            </div>
          </BottomSheet>
        </div>
      )}

      {aiUsable && (
        <TranslateMenu
          open={translateMenuShown} anchor={translateChevron.current} touch={isMobileOrTablet} title={t('ai.translateArticleMenu')}
          languages={TRANSLATE_LANGUAGES} providers={aiProviders}
          current={{ lang: tr.state === 'done' && tr.lang ? tr.lang : aiTargetLang, providerId: tr.state === 'done' ? tr.providerId ?? null : null }}
          onPick={(choice) => { setTranslateMenuOpen(false); returnTranslateFocus(); translateWhenReady(choice); }}
          // « Retraduire » : seulement sur une traduction affichée, dans sa langue et chez son
          // fournisseur — encore disponible, sinon le serveur en choisirait un autre sans le dire.
          onRetranslate={tr.state === 'done' && tr.showing === 'translation' && tr.lang && aiProviders.some((p) => p.available && p.id === tr.providerId)
            ? () => { setTranslateMenuOpen(false); returnTranslateFocus(); tr.translate({ lang: tr.lang ?? undefined, providerId: tr.providerId }, { regenerate: true }); }
            : undefined}
          onClose={closeTranslateMenu}
        />
      )}

      {/* Category picker — portalled, so the toolbar never clips it */}
      {filing && (
        <SavedCategoryPicker
          prefix={filing.prefix}
          article={article}
          anchor={{ x: filing.x, y: filing.y }}
          onClose={() => setFiling(null)}
        />
      )}
    </div>
  );
}

/** Flèche vers une boîte de réception, pour « Enregistrer sur Instapaper » (pas leur logo). */
function InstapaperIcon({ className, strokeWidth = 1.5 }: { className: string; strokeWidth?: number }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={strokeWidth} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 3.75H6.912a2.25 2.25 0 00-2.15 1.588L2.35 13.177a2.25 2.25 0 00-.1.661V18a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18v-4.162c0-.224-.034-.447-.1-.661L19.24 5.338a2.25 2.25 0 00-2.15-1.588H15M2.25 13.5h3.86a2.25 2.25 0 012.012 1.244l.256.512a2.25 2.25 0 002.013 1.244h3.218a2.25 2.25 0 002.013-1.244l.256-.512a2.25 2.25 0 012.013-1.244h3.859M12 3v8.25m0 0l-3-3m3 3l3-3" />
    </svg>
  );
}

interface BarBtnProps {
  children: ReactNode;
  label: string;
  /** Infobulle, quand elle dit autre chose que le libellé (une aide). */
  title?: string;
  active?: boolean;
  /** Une bascule (favori, à lire plus tard…) : `active` est son état, annoncé
   *  par `aria-pressed` — la couleur seule ne disait rien à un lecteur d'écran. */
  toggle?: boolean;
  activeColor: string;
  disabled?: boolean;
  /** Occupé (une demande court) : inerte, mais focalisable (`aria-disabled`) —
   *  `disabled` ferait tomber sur la page le focus qu'on vient d'y rendre. */
  busy?: boolean;
  onClick: () => void;
  /** Appui long (`useLongPress`) : ouvre un menu sans voler le tap. */
  press?: ReturnType<typeof useLongPress>;
  /** Pour y rendre le focus à la fermeture d'un menu ouvert depuis ce bouton. */
  buttonRef?: Ref<HTMLButtonElement>;
}

function BarBtn({ children, label, title, active, toggle, activeColor, disabled, busy, onClick, press, buttonRef }: BarBtnProps) {
  const pressProps = press
    ? {
        onTouchStart: press.onTouchStart, onTouchMove: press.onTouchMove, onTouchEnd: press.onTouchEnd,
        onTouchCancel: press.onTouchCancel, onClickCapture: press.onClickCapture,
        // Chrome Android émet `contextmenu` pendant un appui long, avant le
        // minuteur : pas de menu du navigateur, et l'appui aboutit tout de suite.
        onContextMenu: (e: ReactMouseEvent) => { e.preventDefault(); press.claimContextMenu(e); },
      }
    : {};
  return (
    <button
      ref={buttonRef}
      type="button"
      {...pressProps}
      onClick={busy ? undefined : onClick}
      disabled={disabled}
      aria-disabled={busy || undefined}
      title={title ?? label}
      aria-label={label}
      aria-pressed={toggle ? !!active : undefined}
      className="flex-1 flex items-center justify-center py-2 transition-colors active-tint disabled:opacity-40 aria-disabled:opacity-40"
      style={{ color: active ? activeColor : 'var(--reading-meta)' }}
    >
      {children}
    </button>
  );
}

function TranslateIcon({ className, strokeWidth = 1.5 }: { className: string; strokeWidth?: number }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={strokeWidth} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 21l5.25-11.25L21 21m-9-3h7.5M3 5.621a48.474 48.474 0 016-.371m0 0c1.12 0 2.233.038 3.334.114M9 5.25V3m3.334 2.364C11.176 10.658 7.69 15.08 3 17.502m9.334-12.138c.896.061 1.785.147 2.666.257m-4.589 8.495a18.023 18.023 0 01-3.827-5.802" />
    </svg>
  );
}

function SpinIcon({ className }: { className: string }) {
  return (
    <svg className={`${className} animate-spin motion-reduce:animate-none`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182" />
    </svg>
  );
}

interface ActionBtnProps {
  icon: ReactNode;
  label: string;
  active?: boolean;
  activeColor: string;
  highlight?: boolean;
  onClick: () => void;
  /** Long press / right-click opens the category picker for this prefix. */
  onFile?: (anchor: { x: number; y: number }) => void;
}

export function ActionBtn({ icon, label, active, activeColor, highlight, onClick, onFile }: ActionBtnProps) {
  const { t } = useTranslation();
  // Même geste que dans la liste : maintenir (doigt ou souris) pour ranger.
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const anchorOf = () => {
    const r = btnRef.current?.getBoundingClientRect();
    return r ? { x: r.left + r.width / 2, y: r.bottom } : { x: 0, y: 0 };
  };
  const press = useLongPress(() => onFile?.(anchorOf()), { mouse: true, enabled: !!onFile });
  const holdProps = onFile
    ? {
        onTouchStart: press.onTouchStart, onTouchMove: press.onTouchMove,
        onTouchEnd: press.onTouchEnd, onTouchCancel: press.onTouchCancel,
        onMouseDown: press.onMouseDown, onMouseMove: press.onMouseMove,
        onMouseUp: press.onMouseUp, onMouseLeave: press.onMouseLeave,
        // Le clic qui termine un appui long ne bascule pas l'état en plus.
        onClickCapture: press.onClickCapture,
        onContextMenu: (e: ReactMouseEvent) => {
          e.preventDefault();
          // Chrome Android émet `contextmenu` pendant l'appui long (mesuré
          // AVANT le minuteur) : l'appui aboutit tout de suite, ou son écho
          // est absorbé. Le sélecteur s'ouvre une fois.
          if (press.claimContextMenu(e)) return;
          onFile(anchorOf());
        },
      }
    : {};
  // Éteint, un bouton est gris et sans contour, Favori et Plus tard compris :
  // leur contour coloré les faisait passer pour allumés. Allumés (`highlight`),
  // ils prennent leur couleur, un contour franc et une icône pleine ; les
  // autres, une teinte légère.
  let style: CSSProperties;
  if (!active) {
    style = { color: 'var(--reading-meta)', background: 'transparent', border: '1.5px solid transparent' };
  } else if (highlight) {
    style = {
      color: activeColor,
      background: `color-mix(in srgb, ${activeColor} 18%, transparent)`,
      border: `1.5px solid color-mix(in srgb, ${activeColor} 70%, transparent)`,
      fontWeight: 700,
      boxShadow: `0 0 0 3px color-mix(in srgb, ${activeColor} 14%, transparent)`,
    };
  } else {
    style = {
      color: activeColor,
      background: `color-mix(in srgb, ${activeColor} 12%, transparent)`,
      border: `1.5px solid color-mix(in srgb, ${activeColor} 30%, transparent)`,
    };
  }
  return (
    <button
      ref={btnRef}
      {...holdProps}
      onClick={onClick}
      className="action-btn flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold transition-all duration-200"
      style={style}
      title={onFile ? `${label} — ${t('saved.holdHint')}` : label}
      /* The span below is hidden by CSS on the mobile layout, which leaves the
         button nameless there. `label` — not the title — so the accessible
         name still matches the visible text where the span is shown. */
      aria-label={label}
      // Favori / à lire plus tard : un libellé fixe, l'état n'était que couleur.
      aria-pressed={highlight ? !!active : undefined}
    >
      {icon}
      <span className="toolbar-label">{label}</span>
    </button>
  );
}

function ToolbarSeparator() {
  return (
    <div
      className="toolbar-sep w-px h-4 mx-0.5 flex-shrink-0"
      style={{ background: 'var(--panel-border)' }}
    />
  );
}

interface LabelMenuProps {
  article: Article;
  variant?: string;
}

/**
 * Les étiquettes de l'utilisateur sur un article : ni « À lire plus tard », ni
 * les catégories. Une catégorie vidée de son dernier flux n'est plus dans
 * `categoryIds` (lu des abonnements) mais reste un dossier FreshRSS
 * (`folderIds`) : elle s'affichait en pastille fantôme.
 */
function userLabelsOf(article: Article, categoryIds: string[], folderIds: string[]): string[] {
  return (article.labels || []).filter(
    (l) => l !== READ_LATER_LABEL && !categoryIds.includes(l) && !folderIds.includes(l),
  );
}

/**
 * La pastille d'une étiquette, pour le volet et pour l'aperçu du balayage : nom
 * court (« Groupe/Nom »), couleurs. The pill is filled with the label's own
 * colour, which the user picks — so the ink has to be measured against it. A
 * pale label (yellow, beige) used to write its own name in white on itself. No
 * colour set = the accent, whose ink is already published as a variable.
 */
function labelPill(label: string, ownColor: string | null): GhostLabel {
  const fullName = label.split('/label/').pop() ?? label;
  return {
    name: fullName.split('/').pop() ?? fullName,
    color: ownColor || 'var(--accent)',
    ink: ownColor ? readableTextOn(ownColor) : 'var(--on-accent)',
  };
}

export function LabelMenu({ article, variant }: LabelMenuProps) {
  const { t } = useTranslation();
  const { labels, loadLabels, toggleArticleLabel, categoryIds, folderIds } = useFeedStore();
  const [open, setOpen] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  useMenuKeys(dropdownRef, open);
  const breakpoint = useBreakpoint();
  const isMobile = breakpoint !== 'desktop';
  // Android : le retour ferme la liste déroulante (la feuille du bas, au
  // format mobile, porte sa propre couche) (M-08).
  useBackLayer(open && !isMobile, () => setOpen(false));

  // Relue à chaque ouverture, pas seulement vide : la liste n'est sinon relue
  // qu'au démarrage et au retour sur l'onglet, et un appareil resté affiché
  // proposait une étiquette supprimée ailleurs — la cocher la recréait sur
  // FreshRSS. La liste connue reste affichée pendant la relecture ; les comptes
  // ne sont redemandés que pour une étiquette nouvelle.
  useEffect(() => {
    if (open) void loadLabels({ newCountsOnly: true });
  }, [open, loadLabels]);

  // Close on outside click — desktop only. The dropdown lives in a portal
  // (outside menuRef), so we must also treat clicks inside it as "inside".
  useEffect(() => {
    if (!open || isMobile) return;
    function handleClick(e: MouseEvent) {
      const node = e.target as Node;
      if (menuRef.current?.contains(node) || dropdownRef.current?.contains(node)) return;
      setOpen(false);
    }
    // Échap ferme aussi : la liste coupe les raccourcis tant qu'elle est ouverte
    // (`data-floating-surface`), donc plus rien d'autre n'écouterait la touche.
    // Capture + stopPropagation, comme Popover : un seul effet par pression
    // (Échap ne quitte pas aussi le mode Focus).
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
    }
    document.addEventListener('pointerdown', handleClick);
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('pointerdown', handleClick);
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [open, isMobile]);

  // Lock body scroll when mobile sheet is open
  useEffect(() => {
    if (open && isMobile) document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, [open, isMobile]);

  const articleLabels = userLabelsOf(article, categoryIds, folderIds);

  // Un nom de catégorie (même vide) est refusé, et dit : FreshRSS ignorait
  // l'étiquette, la case se cochait sans rien enregistrer (L-14). Le nom
  // d'une étiquette existante, quelle que soit sa casse, pose celle-ci.
  const newName = newLabel.trim();
  const clash = takenBy(newName, nameOwners({ labels, categoryIds, folderIds }));
  const refusalId = `label-refusal-${article.id}`;

  async function handleAddNew(e: FormEvent) {
    e.preventDefault();
    if (!newName || clash === 'category') return;
    const existing = labels.find((l) => nameOf(l.id).toLowerCase() === newName.toLowerCase());
    const labelId = existing?.id ?? `user/-/label/${newName}`;
    if (!articleLabels.includes(labelId)) await toggleArticleLabel(article, labelId);
    setNewLabel('');
  }

  const hasLabels = articleLabels.length > 0;
  const triggerButton = variant === 'bar' ? (
    /* Bottom-bar variant: icon-only, fills its slot (matches BarBtn) */
    <button
      onClick={() => setOpen(!open)}
      title={t('readingPane.labels')}
      aria-label={t('readingPane.labels')}
      className="flex-1 flex items-center justify-center py-2 transition-colors active-tint"
      style={{ color: hasLabels ? 'var(--accent)' : 'var(--reading-meta)' }}
    >
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M6 6h.008v.008H6V6z" />
      </svg>
    </button>
  ) : (
    <button
      onClick={() => setOpen(!open)}
      className="action-btn flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold transition-all duration-200"
      style={{
        color: hasLabels ? 'var(--accent)' : 'var(--reading-meta)',
        background: hasLabels ? 'var(--accent-glow)' : 'transparent',
        border: hasLabels ? '1.5px solid color-mix(in srgb, var(--accent) 30%, transparent)' : '1.5px solid transparent',
      }}
      title={t('readingPane.labels')}
    >
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M6 6h.008v.008H6V6z" />
      </svg>
      <span className="toolbar-label toolbar-label-secondary">{t('readingPane.labels')}{hasLabels ? ` (${articleLabels.length})` : ''}</span>
    </button>
  );

  // Shared label list rendering
  const labelSize = isMobile ? 'px-4 py-3 text-sm' : 'px-3 py-1.5 text-xs';
  const checkSize = isMobile ? 'w-5 h-5' : 'w-4 h-4';
  const checkIcon = isMobile ? 'w-3.5 h-3.5' : 'w-3 h-3';

  function renderLabelList() {
    return (
      <>
        <div className={`overflow-y-auto py-1 ${isMobile ? 'max-h-[50vh]' : 'max-h-48'}`}>
          {labels.length === 0 && articleLabels.length === 0 && (
            <p className={`px-3 py-2 ${isMobile ? 'text-sm' : 'text-xs'}`} style={{ color: 'var(--list-summary)' }}>
              {t('preferences.labels.noLabels')}
            </p>
          )}
          {labels.map((tag) => {
            const isActive = articleLabels.includes(tag.id);
            const name = tag.id.split('/label/').pop();
            return (
              <button
                key={tag.id}
                aria-pressed={isActive}
                onClick={() => toggleArticleLabel(article, tag.id)}
                className={`w-full flex items-center gap-2 ${labelSize} transition-colors hover-tint`}
                style={{ color: 'var(--list-title)' }}
              >
                <span
                  className={`${checkSize} rounded flex items-center justify-center flex-shrink-0`}
                  style={{
                    border: isActive ? 'none' : '1.5px solid var(--panel-border)',
                    background: isActive ? 'var(--accent)' : 'transparent',
                    color: 'var(--on-accent)',
                  }}
                >
                  {isActive && (
                    <svg className={checkIcon} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  )}
                </span>
                <span className="truncate">{name}</span>
              </button>
            );
          })}
        </div>

        <form
          onSubmit={handleAddNew}
          className={isMobile ? 'px-4 py-3' : 'px-3 py-2'}
          style={{ borderTop: '1px solid var(--panel-border)' }}
        >
          <div className="flex gap-1.5">
          <input
            type="text"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            aria-invalid={clash === 'category' || undefined}
            aria-describedby={refusalId}
            aria-label={t('readingPane.newLabel')}
            placeholder={t('readingPane.newLabel')}
            className={`flex-1 ${isMobile ? 'text-sm px-3 py-2' : 'text-xs px-2 py-1'} rounded border outline-none`}
            style={{
              borderColor: 'var(--panel-border)',
              color: 'var(--list-title)',
              background: 'var(--panel-bg)',
            }}
            onFocus={(e) => e.target.style.borderColor = 'var(--accent)'}
            onBlur={(e) => e.target.style.borderColor = 'var(--panel-border)'}
          />
          <button
            type="submit"
            disabled={!newName || clash === 'category'}
            aria-label={t('app.create')}
            className={`${isMobile ? 'p-2' : 'p-1'} rounded transition-colors disabled:opacity-30`}
            style={{ color: 'var(--accent)' }}
          >
            <svg className={`${isMobile ? 'w-5 h-5' : 'w-4 h-4'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
            </svg>
          </button>
          </div>
          <NameRefusal id={refusalId} issue={clash === 'category' ? 'category' : null} name={newName}
            className={isMobile ? 'text-xs' : ''} />
        </form>
      </>
    );
  }

  // ── Mobile: bottom sheet ─────────────────────────────────────────
  // La feuille était posée à la main ici ; elle vit maintenant dans
  // `BottomSheet`, partagée avec les deux menus d'options du format mobile.
  if (isMobile) {
    return (
      <>
        {triggerButton}
        <BottomSheet
          open={open}
          onClose={() => setOpen(false)}
          title={t('readingPane.labels')}
        >
          {renderLabelList()}
        </BottomSheet>
      </>
    );
  }

  // ── Desktop: dropdown rendered in a portal, positioned under the trigger.
  //    (The reading toolbar uses overflow-x:auto, which would otherwise clip
  //    an absolutely-positioned dropdown — it'd "scroll inside the toolbar".)
  const anchor = menuRef.current?.getBoundingClientRect();
  const edge = edgeInsets();
  return (
    <div className="relative" ref={menuRef}>
      {triggerButton}
      {open && createPortal(
        <div
          ref={dropdownRef}
          data-floating-surface
          tabIndex={-1}
          role="group"
          aria-label={t('readingPane.labels')}
          className="label-menu fixed w-56 rounded-xl shadow-xl z-[200] overflow-hidden"
          style={{
            background: 'var(--panel-bg)',
            border: '1px solid var(--panel-border)',
            top: anchor ? anchor.bottom + 4 : undefined,
            left: anchor ? Math.max(8 + edge.left, Math.min(anchor.left, window.innerWidth - 232 - edge.right)) : undefined,
          }}
        >
          {renderLabelList()}
        </div>,
        document.body
      )}
    </div>
  );
}

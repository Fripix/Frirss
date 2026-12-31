import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isOffline } from './lib/network';
import { useAuthStore } from './stores/authStore';
import { getMe, getAuthStatus, getServers, completeOidcLink, confirmOidcReturn } from './api/backend';
import { useFeedStore } from './stores/feedStore';
import { useThemeStore } from './stores/themeStore';
import { useUiStore, isUnreadOnly } from './stores/uiStore';
import { useKeyboardNav } from './hooks/useKeyboardNav';
import { useBreakpoint, useSqueezedTo } from './hooks/useBreakpoint';
import { useArticleCramped } from './hooks/useArticleCramped';
import { useAndroidBack } from './hooks/useAndroidBack';
import { fixedBackLayers } from './lib/historyLayers';
import { useAndroidViewportHeight } from './hooks/useAndroidViewportHeight';
import { useDrawerOffDesktop } from './hooks/useDrawerOffDesktop';
import { loadPreferences } from './components/Preferences/loadPreferences';
import { useServerReload } from './hooks/useServerReload';
import { hydrateExtractCache } from './lib/extractCache';
import { hydratePrefs, refreshPrefs, stopSync } from './lib/prefsSync';
import { installPrefsRefreshTriggers } from './lib/prefsRefreshTriggers';
import { loadLastView } from './lib/lastView';
import { startupAction } from './lib/startupView';
import { completeOidcReturn, receiveOidcToken } from './lib/oidcReturn';
import { forgetReturnCookie, readOidcFragment, oidcErrorTarget } from './lib/oidcFragment';
import i18n from './i18n';
import Login from './components/Login/Login';
import LoginTransition from './components/Login/LoginTransition';
import Sidebar from './components/Sidebar/Sidebar';
import ArticleList from './components/ArticleList/ArticleList';
import ReadingPane from './components/ReadingPane/ReadingPane';
import ResizeHandle from './components/ResizeHandle';
import ServerSwitcher from './components/ServerSwitcher/ServerSwitcher';
import ShortcutBar from './components/ShortcutBar';
import OfflineBanner from './components/OfflineBanner';
import Toaster from './components/Toaster';
import ShortcutHelp from './components/ShortcutHelp';
import HoverTip from './components/HoverTip';
import CommandPalette from './components/CommandPalette';
import { effectiveLayout } from './lib/effectiveLayout';
import { statusBarColor } from './lib/statusBarColor';
import MobileDrawer from './components/MobileDrawer';
import MobileStack from './components/MobileStack';
import { useArticleFocusReturn } from './hooks/useArticleFocusReturn';
import { useArticleLink, markStartupViewReady, markPrefsApplied } from './hooks/useArticleLink';
import { useServerBarShown } from './hooks/useServerBarShown';
import AppMain from './components/AppMain';
import { writeLocal } from './lib/localStore';

// Preferences is a heavy, rarely-opened panel → load it on demand
const Preferences = lazy(() => loadPreferences());

const MIN_SIDEBAR = 160;
const MAX_SIDEBAR = 350;
// Min width of the article-list column — kept ≥ the toolbar (search + Non lus
// + Favoris + Tout lu) so its controls never wrap or get clipped.
const MIN_LIST = 340;

export default function App() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const backendToken = useAuthStore((s) => s.backendToken);
  const setBackendAuth = useAuthStore((s) => s.setBackendAuth);
  const activeServerId = useAuthStore((s) => s.activeServerId);
  const loadSubscriptions = useFeedStore((s) => s.loadSubscriptions);
  const selectedArticle = useFeedStore((s) => s.selectedArticle);
  const selectedFeedId = useFeedStore((s) => s.selectedFeed?.id);
  const filter = useFeedStore((s) => s.filter);
  const searching = useFeedStore((s) => !!s.searchQuery);
  const preferencesOpen = useThemeStore((s) => s.preferencesOpen);
  const panelLayout = useUiStore((s) => s.panelLayout);
  const feedSettings = useUiStore((s) => s.feedSettings);
  const sidebarVisible = useUiStore((s) => s.sidebarVisible);
  const readingFocus = useUiStore((s) => s.readingFocus);
  const setSidebarVisible = useUiStore((s) => s.setSidebarVisible);
  const topbarVisible = useServerBarShown();

  const breakpoint = useBreakpoint();
  const isMobile = breakpoint === 'mobile';
  const isTablet = breakpoint === 'tablet';
  // Une vidéo en cours garde sa disposition quand l'appareil tourne : trop
  // large pour l'écran, elle ne montre plus que l'article.
  const squeezedTo = useSqueezedTo();

  // Fermer l'article rend le focus à sa carte — desktop et tablette, où le
  // volet est démonté sous le focus (A-4). Le téléphone : `MobileStack`.
  useArticleFocusReturn(selectedArticle?.id ?? null, !isMobile);

  // Android status bar (installed app): the colour of whatever sits right
  // under it — see src/lib/statusBarColor.ts. Read from the theme store, so a
  // customised colour or a theme change is followed; desktop keeps the static
  // value, the browser frame is its own.
  const themeColors = useThemeStore((s) => s.theme.colors);
  useEffect(() => {
    if (breakpoint === 'desktop') return;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    meta.setAttribute('content', statusBarColor({ topbarVisible, reading: !!selectedArticle }, themeColors));
  }, [breakpoint, topbarVisible, !!selectedArticle, themeColors]); // eslint-disable-line react-hooks/exhaustive-deps
  const isDesktop = breakpoint === 'desktop';
  // Le tiroir ne s'ouvre jamais seul : voir le hook.
  useDrawerOffDesktop(isDesktop);

  // Android back gesture: closes what covers the screen instead of leaving.
  // The article is a layer at every size: on a tablet, Back closes it and the
  // list stays (issue #48). The search sits under it: from a result back to the
  // results, then out of the search. Reading Focus off a phone sits above it. The
  // drawer only off the desktop layout.
  useAndroidBack(
    fixedBackLayers(breakpoint, { searching, article: !!selectedArticle, readingFocus, sidebarVisible, preferencesOpen }),
    {
      search: () => useFeedStore.getState().clearSearch(),
      article: () => useFeedStore.getState().selectArticle(null),
      focus: () => useUiStore.getState().setReadingFocus(false),
      drawer: () => setSidebarVisible(false),
      prefs: () => useThemeStore.getState().closePreferences(),
    },
  );
  // Android: the shell's height comes from `innerHeight`, not from a frozen
  // `100vh` — see the hook. No-op elsewhere.
  useAndroidViewportHeight(navigator.userAgent);
  const containerRef = useRef<HTMLDivElement>(null);

  // Expose the effective layout to CSS (responsive rules key off this instead
  // of raw width, so a forced layout styles correctly). On <html> so portals
  // rendered to <body> are covered too.
  useEffect(() => {
    document.documentElement.dataset.layout = breakpoint;
  }, [breakpoint]);

  // Replay what was done offline: on startup (a session may have been closed
  // with actions pending) and whenever the network comes back.
  useEffect(() => {
    const replay = () => { useFeedStore.getState().replayQueue(); };
    replay();
    window.addEventListener('online', replay);
    return () => window.removeEventListener('online', replay);
  }, []);

  // Persistent extract cache: evict content older than the retention window
  // and warm the in-memory tier from IndexedDB so reads are instant.
  useEffect(() => {
    hydrateExtractCache();
  }, []);

  useKeyboardNav();

  const [sidebarWidth, setSidebarWidth] = useState(
    () => parseInt(localStorage.getItem('frirss_sidebarWidth') ?? '', 10) || 220
  );
  const [listWidth, setListWidth] = useState(() => {
    const saved = parseInt(localStorage.getItem('frirss_listWidth') ?? '', 10);
    return saved && saved >= MIN_LIST ? saved : 320;
  });

  const showSidebar = sidebarVisible && !readingFocus && squeezedTo !== 'mobile';
  // La liste au plus étroit : élargie à la main, elle reste au choix du lecteur.
  const articleCramped = useArticleCramped((showSidebar ? sidebarWidth : 0) + MIN_LIST);

  const syncCounts = useFeedStore((s) => s.syncCounts);
  const silentRefresh = useFeedStore((s) => s.silentRefresh);

  // ── Login → interface transition ─────────────────────────────────
  // `transition` holds the variant currently playing (null = idle). The variant
  // is a global, admin-configurable setting ('none' disables the animation).
  const [transition, setTransition] = useState<string | null>(null);
  // Cached login-animation setting (from the public /auth/status endpoint).
  // localStorage gives an instant value on the first flip; the fetch keeps it fresh.
  const loginVariantRef = useRef(localStorage.getItem('frirss_loginAnimation') || 'portal');
  useEffect(() => {
    getAuthStatus()
      .then((s) => {
        if (s && typeof s.loginAnimation === 'string') {
          loginVariantRef.current = s.loginAnimation;
          writeLocal('frirss_loginAnimation', s.loginAnimation);
        }
      })
      .catch(() => {});
  }, []);

  // Track auth so we only play the animation on a real false→true flip
  // (not on a page refresh that restores an already-authenticated session).
  const wasAuthedRef = useRef(isAuthenticated);
  // useLayoutEffect: set the overlay *before* the browser paints the interface,
  // so the freshly-mounted UI is never glimpsed before the animation covers it.
  useLayoutEffect(() => {
    if (!wasAuthedRef.current && isAuthenticated) {
      // Read the freshest value: localStorage is updated live when an admin changes
      // the setting, so it beats the ref captured at mount.
      const v = localStorage.getItem('frirss_loginAnimation') || loginVariantRef.current || 'portal';
      if (v && v !== 'none') setTransition(v);
    }
    wasAuthedRef.current = isAuthenticated;
  }, [isAuthenticated]);

  const transitionLayer = transition && (
    <LoginTransition variant={transition} onDone={() => setTransition(null)} />
  );

  // ── OIDC callback: pick up token (or error) from the URL on mount ──
  const [oidcError, setOidcError] = useState<string | null>(null);
  useEffect(() => {
    // The backend hands the OIDC result back via the URL fragment (#...),
    // which — unlike a query string — is never sent to the server or logged.
    const fragment = readOidcFragment(window.location.hash);
    const error = fragment?.kind === 'error' ? fragment.error : null;

    if (fragment?.kind === 'linked') {
      // Retour d'un rattachement lancé depuis Préférences › Compte :
      // la session n'a pas changé, l'utilisateur relu dit qu'il est lié.
      useUiStore.getState().pushToast(i18n.t('preferences.account.ssoLinkDone'));
      getMe().then((user) => {
        const current = useAuthStore.getState().backendToken;
        if (current) setBackendAuth(current, user);
      }).catch(() => {});
    } else if (fragment?.kind === 'linkTicket') {
      // Retour d'un rattachement : rien n'est encore écrit. Le ticket ne se
      // valide que depuis la session qui a lancé la liaison — un cookie déposé
      // par un site voisin ne suffit donc pas à rattacher une identité au
      // compte d'un autre.
      if (oidcErrorTarget(!!useAuthStore.getState().backendToken) === 'loginScreen') {
        setOidcError('link_failed');
      } else {
        completeOidcLink(fragment.ticket)
          .then(() => {
            useUiStore.getState().pushToast(i18n.t('preferences.account.ssoLinkDone'));
            return getMe().then((user) => {
              const current = useAuthStore.getState().backendToken;
              if (current) setBackendAuth(current, user);
            });
          })
          .catch((err: { response?: { data?: { code?: string } } }) => {
            useUiStore.getState().pushToast(
              i18n.t(err?.response?.data?.code === 'already_linked' ? 'preferences.account.ssoAlreadyLinked' : 'preferences.account.ssoLinkFailed'),
              { tone: 'error' },
            );
          });
      }
    } else if (fragment?.kind === 'linkError') {
      useUiStore.getState().pushToast(
        i18n.t(fragment.error === 'already_linked' ? 'preferences.account.ssoAlreadyLinked' : 'preferences.account.ssoLinkFailed'),
        { tone: 'error' },
      );
    }

    if (fragment?.kind === 'token') {
      const { token, proven } = fragment;
      const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
      const currentToken = () => useAuthStore.getState().backendToken;
      if (proven) forgetReturnCookie(token);
      void receiveOidcToken(token, proven, {
        confirm: confirmOidcReturn,
        wait,
        currentToken,
        sessionEnded: () => useAuthStore.getState().sessionEnded,
        refuse: setOidcError,
        adopt: () => {
          // Seed the token so the API client can authenticate, then fetch the user.
          // Stockage plein : la session vaut pour cet onglet, le dire (m2).
          if (!setBackendAuth(token, null)) {
            useUiStore.getState().pushToast(i18n.t('login.notRemembered'), { tone: 'error' });
          }
          // Une panne réseau passagère ne doit pas renvoyer à l'écran de connexion :
          // `completeOidcReturn` réessaie, et ne déconnecte que sur une vraie
          // session invalide ou après le dernier échec (qu'il annonce alors).
          void completeOidcReturn(token, {
            getMe,
            setAuth: setBackendAuth,
            logout: () => useAuthStore.getState().logoutBackend(),
            wait,
            onUnavailable: () => setOidcError('unavailable'),
            currentToken,
          });
        },
      });
    } else if (error) {
      // Session ouverte : un rattachement annulé ou refusé chez le
      // fournisseur. Il ne se disait nulle part, puis ressortait à l'écran de
      // connexion après une déconnexion.
      if (oidcErrorTarget(!!useAuthStore.getState().backendToken) === 'linkToast') {
        useUiStore.getState().pushToast(
          i18n.t(error === 'too_many' ? 'login.errorTooMany' : 'preferences.account.ssoLinkFailed'),
          { tone: 'error' },
        );
      } else {
        setOidcError(error);
      }
    }

    if (fragment) {
      // Clean the URL (remove the fragment) without reloading
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [setBackendAuth]);

  // Set once we restore a saved view on startup, so the unread-only
  // reconcile below doesn't override the resumed feed/filter.
  const restoredViewRef = useRef(false);

  useEffect(() => {
    // Relu : le retour SSO d'un autre compte, juste au-dessus, a pu fermer la
    // session de ce rendu. Sans serveur, la lecture viserait FriRSS lui-même.
    if (!isAuthenticated || !useAuthStore.getState().isAuthenticated) return;
    loadSubscriptions();
    // Open on the view the user asked for: the last one left on this server
    // (historical default), or always a home entry (discussion #19). A chosen
    // view counts as "restored" so the unread-scope reconcile below leaves it.
    const action = startupAction(useUiStore.getState().startupView, loadLastView(useAuthStore.getState().activeServerId));
    const fs = useFeedStore.getState();
    if (action.kind !== 'default') restoredViewRef.current = true;
    // The home stream depends on the feeds' visibility (`homeStreamId`), which
    // only the subscriptions carry. Choosing the view before the offline
    // snapshot was applied sent the restored home view to `reading-list`:
    // feeds set to "category only" showed up until the first click (seen on
    // dev, 2026-10-14). The snapshot is a local read — a few milliseconds.
    let cancelled = false;
    fs.restoreSubscriptionsSnapshot().then(() => {
      if (cancelled) return;
      if (action.kind === 'restore') {
        fs.selectView(action.view.feed, action.view.filter);
      } else if (action.kind === 'home-all') {
        fs.selectHomeAll();
      } else if (action.kind === 'home-unread') {
        fs.selectView(null, 'unread');
      } else {
        fs.openHome();
      }
      // Un lien d'article reçu à l'ouverture peut maintenant s'ouvrir.
      markStartupViewReady();
    });
    const timers: ReturnType<typeof setTimeout>[] = [];
    // Warm the offline cache (favorites + read-later) in the background,
    // a few seconds after the initial load so it doesn't compete for bandwidth.
    timers.push(setTimeout(() => useFeedStore.getState().warmOfflineCache(), 4000));
    // Prefetch the first page of the unread feeds so opening them is instant.
    timers.push(setTimeout(() => useFeedStore.getState().warmFeedLists(), 3000));
    // Opt-in full offline refresh on open: online only, throttled to once/hour,
    // and incremental (skips already-cached articles).
    if (useUiStore.getState().autoOffline && !isOffline()) {
      const last = Number(localStorage.getItem('frirss_lastOfflinePrep') || 0);
      const age = Date.now() - last;
      // Une heure notée dans le futur (horloge en avance, remise depuis) ne
      // compte pas : la préparation l'aurait attendue des jours durant.
      if (!(age >= 0 && age <= 60 * 60 * 1000)) {
        // Noté au lancement, pas avant : noté 8 s plus tôt, un rechargement
        // entre-temps (celui qui suit une mise à jour) la sautait pour une heure.
        timers.push(setTimeout(() => {
          writeLocal('frirss_lastOfflinePrep', String(Date.now()));
          void useFeedStore.getState().prepareOffline();
        }, 8000));
      }
    }
    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
    };
  }, [isAuthenticated, loadSubscriptions]);

  // ── Hydrate logical preferences from the backend (per-user sync) ──
  // Runs as soon as we have a backend session; tears down on logout.
  useEffect(() => {
    if (backendToken) {
      const choicesBefore = useUiStore.getState().randomViews;
      hydratePrefs().then(() => {
        // La vue s'ouvre avant les préférences : son choix d'aléatoire peut changer.
        useFeedStore.getState().syncRandomView(choicesBefore);
        // Once per-user prefs land, honour "unread only" on the initial view —
        // but only while still on the untouched landing view (don't override a
        // feed/favorites/read-later the user already opened during the fetch).
        if (restoredViewRef.current) return; // a saved view already won
        const fs = useFeedStore.getState();
        const desired = isUnreadOnly('') ? 'unread' : 'all';
        if (!fs.selectedFeed && !fs.selectedArticle &&
            (fs.filter === 'all' || fs.filter === 'unread') && fs.filter !== desired) {
          // En portée « Tous les flux », pas de filtre explicite : la vue
          // d'accueil reste rangée sous l'entrée « Tous les flux » (`homeEntry`).
          fs.selectView(null, useUiStore.getState().unreadOnlyScope === 'all' ? undefined : desired);
        }
      })
        // Toujours, sortie anticipée ou lecture échouée comprises : un lien
        // d'article attend que la vue ne bouge plus.
        .finally(markPrefsApplied);
    } else {
      stopSync();
    }
  }, [backendToken]);

  // ── Persist the current view for resume-on-open, and reload everything
  // when the active FreshRSS server changes ──
  useServerReload();

  // ── L'adresse suit l'article ouvert (après le changement de serveur) ──
  useArticleLink();

  // ── Can the active server do a REAL feed refresh? ────────────────
  // Resolved here rather than in ServerSwitcher: that component renders only
  // while the topbar is shown: never with a single server, unless asked for.
  // With it hidden, nothing ever set the flag — Refresh silently fell back to
  // a read-only sync and the banner offered to "enable feed refreshing" to
  // someone who had configured it long ago. ServerList, RefreshTokenField and
  // AddServerDialog keep writing it; ServerSwitcher only does on an explicit
  // switch, not on mount. They are updates, this is the source.
  // A failed lookup leaves the flag untouched: not knowing is not "no token".
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    getServers()
      .then((servers) => {
        if (cancelled) return;
        // La liste est aussi rangée dans le store ici, et non plus seulement
        // par `ServerSwitcher` : ce composant ne se monte que si la barre du
        // haut est visible, et la masquer est un réglage. La palette de
        // commandes a besoin de la liste dans les deux cas — c'est le même
        // piège que celui déjà consigné pour la gestion des serveurs.
        useAuthStore.getState().setServers(servers);
        const active = servers.find((s) => String(s.id) === String(activeServerId));
        useFeedStore.getState().setHasRefreshToken(!!active?.has_refresh_token);
      })
      .catch(() => { /* keep whatever we already know */ });
    return () => { cancelled = true; };
  }, [isAuthenticated, activeServerId]);

  // ── Background sync: periodic polling + visibility-based refresh ──
  useEffect(() => {
    if (!isAuthenticated) return;

    // Poll unread counts every 60s for cross-device sync
    const intervalId = setInterval(() => {
      syncCounts({ recover: true });
    }, 60_000);

    // When tab regains visibility → full silent refresh (cross-device scenario).
    function handleVisibility() {
      if (document.visibilityState === 'visible') silentRefresh();
    }
    document.addEventListener('visibilitychange', handleVisibility);

    // The preferences another device may have changed: on return to the
    // foreground, on window focus, and every minute while the tab stays shown
    // (the pending push leaves first; a key still modified here is never overwritten).
    const stopPrefsTriggers = installPrefsRefreshTriggers(() => {
      if (useAuthStore.getState().backendToken) void refreshPrefs();
    });

    return () => {
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
      stopPrefsTriggers();
    };
  }, [isAuthenticated, syncCounts, silentRefresh]);

  const resizeSidebar = useCallback((delta: number) => {
    setSidebarWidth((w) => {
      const next = Math.min(MAX_SIDEBAR, Math.max(MIN_SIDEBAR, w + delta));
      writeLocal('frirss_sidebarWidth', String(next));
      return next;
    });
  }, []);

  const resizeList = useCallback((delta: number) => {
    setListWidth((w) => {
      const next = Math.max(MIN_LIST, w + delta);
      writeLocal('frirss_listWidth', String(next));
      return next;
    });
  }, []);

  // ── Auto-close sidebar drawer after navigation on mobile/tablet ──
  const navKey = `${selectedFeedId || ''}:${filter}`;
  const prevNavRef = useRef(navKey);
  useEffect(() => {
    if (prevNavRef.current !== navKey && !isDesktop && sidebarVisible) {
      setSidebarVisible(false);
    }
    prevNavRef.current = navKey;
  }, [navKey, isDesktop, sidebarVisible, setSidebarVisible]);

  // La recherche s'ouvre dans la page, `inert` sous le tiroir : son champ ne
  // prendrait pas le focus.
  useEffect(() => {
    if (isDesktop || !sidebarVisible) return;
    const close = () => setSidebarVisible(false);
    window.addEventListener('frirss:open-search', close);
    return () => window.removeEventListener('frirss:open-search', close);
  }, [isDesktop, sidebarVisible, setSidebarVisible]);

  if (!isAuthenticated) {
    return <Login oidcError={oidcError} />;
  }

  const closeSidebar = () => setSidebarVisible(false);

  // ═══════════════════════════════════════════════════════════════════
  // MOBILE — single column, one view at a time, sidebar drawer
  // ═══════════════════════════════════════════════════════════════════
  if (isMobile) {
    return (
      <>
        <div ref={containerRef} className="app-shell overflow-hidden flex flex-col" inert={sidebarVisible}>
          <div className="safe-area-top" />
          <OfflineBanner />
          {topbarVisible && <ServerSwitcher />}
          <AppMain className="flex-1 min-h-0">
            <MobileStack
              showOverlay={!!selectedArticle}
              focusKey={selectedArticle?.id ?? null}
              base={<ArticleList />}
              overlay={<ReadingPane showBack />}
            />
          </AppMain>
          <div className="safe-area-bottom" />
        </div>

        <MobileDrawer
          open={sidebarVisible}
          onClose={closeSidebar}
          width={Math.min(360, Math.round(window.innerWidth * 0.85))}
        >
          <Sidebar />
        </MobileDrawer>

        {preferencesOpen && (
          <Suspense fallback={null}>
            <Preferences />
          </Suspense>
        )}
        {transitionLayer}
      <Toaster />
      <ShortcutHelp />
      <HoverTip />
      <CommandPalette />
      </>
    );
  }

  // ═══════════════════════════════════════════════════════════════════
  // TABLET — list + reading side by side, sidebar drawer
  // ═══════════════════════════════════════════════════════════════════
  if (isTablet) {
    return (
      <>
        <div ref={containerRef} className="app-shell overflow-hidden flex flex-col" inert={sidebarVisible}>
          <div className="safe-area-top" />
          <OfflineBanner />
          {topbarVisible && <ServerSwitcher />}
          <AppMain className="flex-1 flex overflow-hidden min-h-0">
            {!readingFocus && !squeezedTo && (
              <section
                // Côte à côte, seule la liste touche le bord gauche et seul le
                // volet touche le droit : chacun ne dégage que le sien. La
                // liste garde sa largeur utile, sinon son en-tête passait à la
                // ligne sur un téléphone couché (`--edge-l`, index.css).
                className={`flex-shrink-0 overflow-hidden${selectedArticle ? ' edge-r-inner' : ''}`}
                style={{
                  width: selectedArticle ? 'calc(38% + var(--edge-l))' : '100%',
                  minWidth: selectedArticle ? 'calc(260px + var(--edge-l))' : undefined,
                  maxWidth: selectedArticle ? 'calc(380px + var(--edge-l))' : undefined,
                  borderRight: selectedArticle ? '1px solid var(--panel-border)' : undefined,
                }}
              >
                <ArticleList />
              </section>
            )}
            {(selectedArticle || readingFocus) && (
              <div className={`flex-1 overflow-hidden${readingFocus || squeezedTo ? '' : ' edge-l-inner'}`} style={{ minWidth: 0 }}>
                <ReadingPane showBack={!readingFocus} />
              </div>
            )}
          </AppMain>
          <div className="safe-area-bottom" />
        </div>

        <MobileDrawer open={sidebarVisible} onClose={closeSidebar} width={300}>
          <Sidebar />
        </MobileDrawer>

        {preferencesOpen && (
          <Suspense fallback={null}>
            <Preferences fullScreen={squeezedTo === 'mobile'} />
          </Suspense>
        )}
        {transitionLayer}
      <Toaster />
      <ShortcutHelp />
      <HoverTip />
      <CommandPalette />
      </>
    );
  }

  // ═══════════════════════════════════════════════════════════════════
  // DESKTOP — 3-column (or 2-column) classic layout, unchanged
  // ═══════════════════════════════════════════════════════════════════
  // A feed can override the global layout (set from its sidebar context menu).
  const chosen = effectiveLayout(panelLayout, feedSettings, selectedFeedId, activeServerId);
  // Trois colonnes forcées sur un téléphone laissaient 188 px à l'article :
  // deux colonnes tant que la place manque, le réglage gardé.
  const cramped = chosen === '3' && articleCramped;
  const layout = cramped ? '2' : chosen;
  const gridMode = layout === 'grid';
  // Grid layout uses the 2-panel path: the card grid spans full width, and the
  // reading pane replaces it on selection (the card opens a full-screen reader
  // overlay with a back button / Escape to return to the grid).
  const is2Panel = layout === '2' || gridMode;
  // Reading Focus: reading pane fills the width, sidebar + list hidden.
  const showReadingPane = readingFocus || !is2Panel || selectedArticle;
  const showArticleList = !readingFocus && !squeezedTo && (!is2Panel || !selectedArticle);

  return (
    <>
      <div className="app-shell flex flex-col overflow-hidden">
        <OfflineBanner />
        {topbarVisible && <ServerSwitcher />}
        <div className="flex-1 flex overflow-hidden min-h-0">
        {/* Sidebar — full height, no shortcut bar */}
        {showSidebar && (
          <>
            <aside
              className="flex-shrink-0 overflow-hidden edge-r-inner"
              style={{ width: `calc(${sidebarWidth}px + var(--edge-l))` }}
            >
              <Sidebar />
            </aside>
            <ResizeHandle onResize={resizeSidebar} />
          </>
        )}

        {/* Right side: content + shortcut bar */}
        <AppMain className={`flex-1 flex flex-col overflow-hidden min-w-0${showSidebar ? ' edge-l-inner' : ''}`}>
          <div className="flex-1 flex overflow-hidden">
            {/* Article List */}
            {showArticleList && (
              <>
                <section
                  className={`flex-shrink-0 overflow-hidden min-w-0${is2Panel ? '' : ' edge-r-inner'}`}
                  style={{
                    width: is2Panel ? undefined : `calc(${listWidth}px + var(--edge-l))`,
                    // Faute de place, la liste déborde plutôt que d'écrire ses titres lettre par lettre.
                    minWidth: is2Panel && !cramped ? undefined : `calc(${MIN_LIST}px + var(--edge-l))`,
                    flex: is2Panel ? '1' : undefined,
                  }}
                >
                  <ArticleList cramped={cramped} />
                </section>
                {!is2Panel && <ResizeHandle onResize={resizeList} />}
              </>
            )}

            {/* Reading Pane */}
            {showReadingPane && (
              <div className={`flex-1 overflow-hidden${showArticleList ? ' edge-l-inner' : ''}`} style={{ minWidth: 0 }}>
                <ReadingPane showBack={is2Panel || !!squeezedTo} />
              </div>
            )}
          </div>

          {/* Shortcut bar — only under content, not sidebar */}
          <ShortcutBar />
        </AppMain>
        </div>
      </div>

      {preferencesOpen && (
          <Suspense fallback={null}>
            <Preferences fullScreen={squeezedTo === 'mobile'} />
          </Suspense>
        )}
      {transitionLayer}
      <Toaster />
      <ShortcutHelp />
      <HoverTip />
      <CommandPalette />
    </>
  );
}

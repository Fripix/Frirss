// @vitest-environment jsdom
//
// Un compte NEUF recevait les réglages du compte précédent du même navigateur :
// son étiquette « Divorce », ses catégories de favoris, son titre et son logo,
// affichés, puis enregistrés sur le serveur sous le nom du nouveau. Chaque
// « page » est un jeu de modules neuf, comme un rechargement ou un onglet.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const b64url = (v: string) => btoa(v).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let jti = 0;
const jwtFor = (userId: number) => `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ userId, jti: `j${++jti}` }))}.sig`;

type Prefs = Record<string, unknown>;
const ALICE = 1;
const BOB = 2;
const label = (name: string) => `user/-/label/${name}`;

/**
 * Tous les réglages synchronisés d'Alice, aucun à sa valeur d'usine : une clé
 * ajoutée aux listes synchronisées sans l'être ici fait échouer le premier test.
 */
const ALICE_PREFS: Prefs = {
  viewMode: 'compact', showFavicons: false, topbarVisible: false,
  categoryOrder: [label('Avocat')], feedOrder: { [label('Avocat')]: ['feed/9'] }, labelOrder: [label('Divorce')], labelSortAlpha: false,
  showLabelCounts: false, showLabelUnread: true, showSpecialTotals: false, showSpecialUnread: true,
  showDateSeparators: false, gridDateSeparators: true, showSourceInFeed: false, showSourceInAll: false,
  feedSettings: { '7|feed/9': { layout: 'grid', order: 'oldest' } }, appTitle: 'Journal d’Alice', appLogo: 'data:image/png;base64,QUxJQ0U=', logoMode: 'small',
  shortcuts: { nextArticle: 'j' },
  labelsCollapsed: true, savedCollapsed: { starred: true }, savedCategoryNames: { starred: ['Pension'] },
  collapsedLabelGroups: { Divorce: true }, collapsedCategories: { [label('Avocat')]: true },
  unreadOnlyByFeed: { '7|feed/9': true }, unreadOnlyScope: 'all', unreadOnlyAll: true, hideReadFeeds: true,
  confirmMarkAllRead: false, markReadOnScroll: true, showNewArticlesPill: false, showListFavicons: false,
  offlineImagePreset: 'max', inlineVideos: false, prefsNavAutoCollapse: true, markAllJumpNext: true, refreshHintDismissed: true,
  rowActions: { star: false }, toolbarVisibility: { search: false }, articleOrder: 'oldest', articleSort: 'published', autoExtractDefault: true, startupView: 'unread',
  aiPanelCollapsed: true, aiSummaryRatio: 35, gridCardWidth: 400, gridImageRatio: '1:1', gridCardFill: false,
  randomCount: 10, randomWindowAmount: 3, randomWindowUnit: 'days', randomViews: { '7|feed/9': true },
  aiPreferredProvider: 4, aiFallback: false, aiAutoSummary: true, aiCategoryProviders: { Avocat: 4 },
  aiTranslationLanguage: 'de', aiTranslationProvider: 5, aiCategoryAutoTranslate: { Avocat: true }, aiCategoryAutoSummary: { Avocat: true },
  aiAutoTranslateConfirmed: true, aiAutoSummaryConfirmed: true, aiPanelAlways: false, aiCategoryPanel: { Avocat: true },
  aiAutoSummaryTranslate: true, aiCategoryAutoSummaryTranslate: { Avocat: true },
  theme: { name: 'Thème d’Alice', colors: { accent: '#123456' }, fontSizes: { 'list-title': '19' } },
  savedThemes: [{ name: 'Thème d’Alice', colors: { accent: '#123456' }, fontSizes: {} }],
  labelColors: { [label('Divorce')]: { color: '#ff0000', inherit: true } },
  followSystem: true, lightThemeName: 'FriRSS Paper', darkThemeName: 'FriRSS Desk',
};
const PRIVATE = /Alice|QUxJQ0U|Divorce|Avocat|Pension/;

/** Réglages propres à l'appareil : jamais synchronisés, jamais remis à zéro. */
const DEVICE: Record<string, string> = {
  frirss_language: 'fr', frirss_panelLayout: '2', frirss_sidebarVisible: 'false', frirss_sidebarWidth: '333', frirss_listWidth: '444',
  frirss_layoutMode: 'mobile', frirss_mobileReadingFontSize: '19', frirss_autoOffline: 'true', frirss_offlineImageSizes: '{"max":900}',
  frirss_listThumbWidth: '120', frirss_limitReadingColumn: 'true', frirss_readingColumnWidth: '640', frirss_aiPanelAutoExpanded: 'true',
};

type Server = Record<number, Prefs>;
const pages: Array<{ close: () => void }> = [];

/** Une page ouverte sur le jeton de ce navigateur ; `server` répond selon la session de CETTE page. */
async function openPage(server: Server) {
  vi.resetModules();
  // Propres à cette page : deux onglets ouverts ensemble n'ont pas la même session.
  const get = vi.fn(async (): Promise<Prefs> => structuredClone(server[me()] ?? {}));
  const save = vi.fn(async (p: Prefs) => { server[me()] = { ...server[me()], ...structuredClone(p) }; });
  vi.doMock('../api/backend', () => ({ getPreferences: get, savePreferences: save }));
  const { useAuthStore } = await import('../stores/authStore');
  const ui = await import('../stores/uiStore');
  const theme = await import('../stores/themeStore');
  await import('../stores/aiStore'); // la remise à zéro des choix d'IA à la déconnexion
  const sync = await import('./prefsSync');
  const { jwtUserId } = await import('./jwtUserId');
  const me = () => jwtUserId(useAuthStore.getState().backendToken)!;
  const page = {
    get, save, sync, ui: ui.useUiStore, theme: theme.useThemeStore, auth: useAuthStore,
    keys: [...ui.UI_SYNC_KEYS, ...theme.THEME_SYNC_KEYS],
    /** Ce que l'écran montre des réglages synchronisés. */
    shown: (): Prefs => {
      const all = { ...ui.useUiStore.getState(), ...theme.useThemeStore.getState() } as unknown as Prefs;
      return Object.fromEntries(page.keys.map((k) => [k, structuredClone(all[k])]));
    },
    signIn: async (user: number) => {
      useAuthStore.getState().setBackendAuth(jwtFor(user), null);
      await sync.hydratePrefs();
      await vi.advanceTimersByTimeAsync(1000);
    },
    /** Comme App.tsx : le jeton part, puis la synchronisation s'arrête. */
    signOut: () => { useAuthStore.getState().logoutBackend(); sync.stopSync(); },
    reload: async () => { page.close(); return openPageAndRead(server); },
    /** La page disparaît sans rien nettoyer (onglet fermé, rechargement). */
    close: () => { vi.clearAllTimers(); },
  };
  pages.push({ close: sync.stopSync });
  return page;
}
async function openPageAndRead(server: Server) {
  const page = await openPage(server);
  await page.sync.hydratePrefs();
  await vi.advanceTimersByTimeAsync(1000);
  return page;
}

/** Alice s'est servie de ce navigateur, puis s'est déconnectée. */
async function aliceWasHere(server: Server) {
  const page = await openPage(server);
  await page.signIn(ALICE);
  expect(JSON.stringify(page.shown())).toMatch(PRIVATE);
  page.signOut();
  return page;
}

/** Ce que voit, et enregistre, un compte neuf dans un navigateur vierge. */
async function blankBrowser() {
  localStorage.clear();
  const server: Server = {};
  const page = await openPage(server);
  await page.signIn(BOB);
  const witness = { shown: page.shown(), saved: server[BOB] };
  page.signOut();
  localStorage.clear();
  return witness;
}

const storedPrivate = (keys: string[]) => keys.filter((k) => PRIVATE.test(localStorage.getItem(`frirss_${k}`) ?? ''));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
});
afterEach(() => {
  pages.splice(0).forEach((p) => p.close());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('un compte neuf après un autre, dans le même navigateur', () => {
  it('reçoit les réglages d’usine, à l’écran comme sur le serveur : les mêmes que dans un navigateur vierge', async () => {
    const witness = await blankBrowser();
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
    const page = await aliceWasHere(server);
    // Le témoin n'aurait pas de valeur si Alice avait un réglage d'usine.
    expect(Object.keys(ALICE_PREFS).sort()).toEqual([...page.keys].sort());
    for (const k of page.keys) expect(server[ALICE][k], k).not.toEqual(witness.shown[k]);

    await page.signIn(BOB);
    expect(page.shown()).toEqual(witness.shown);
    expect(server[BOB]).toEqual(witness.saved);
    expect(JSON.stringify(server[BOB])).not.toMatch(PRIVATE);
    expect(storedPrivate(page.keys)).toEqual([]);
    expect(document.documentElement.style.getPropertyValue('--accent')).not.toBe('#123456');
  });

  it('pareil après un rechargement entre les deux, et après son propre rechargement', async () => {
    const witness = await blankBrowser();
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
    (await aliceWasHere(server)).close();
    let page = await openPage(server);
    await page.signIn(BOB);
    expect(page.shown()).toEqual(witness.shown);
    page = await page.reload();
    expect(page.shown()).toEqual(witness.shown);
    expect(server[BOB]).toEqual(witness.saved);
  });

  // Retour SSO : le jeton de Bob se pose par-dessus celui d'Alice.
  it('sans déconnexion, un envoi d’Alice en attente : rien d’elle ne part ni ne reste', async () => {
    const witness = await blankBrowser();
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
    const page = await openPage(server);
    await page.signIn(ALICE);
    page.ui.getState().addSavedCategory('starred', 'Alice secret'); // envoi différé, pas encore parti
    await page.signIn(BOB);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server[BOB]).toEqual(witness.saved);
    expect(page.shown()).toEqual(witness.shown);
    expect(JSON.stringify(server[ALICE])).not.toContain('Alice secret');
  });

  it('Alice revient ensuite : elle retrouve les siens', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
    const page = await aliceWasHere(server);
    await page.signIn(BOB);
    page.signOut();
    await page.signIn(ALICE);
    expect(page.shown()).toMatchObject({ appTitle: 'Journal d’Alice', savedCategoryNames: { starred: ['Pension'] }, articleOrder: 'oldest' });
    expect(server[ALICE]).toEqual(ALICE_PREFS);
  });
});

describe('le même compte qui revient garde tout', () => {
  // `inlineVideos` et `hideReadFeeds` manquent au serveur (compte ancien) :
  // leur valeur n'est que dans ce navigateur.
  const partial = () => {
    const prefs = structuredClone(ALICE_PREFS);
    delete prefs.inlineVideos;
    delete prefs.hideReadFeeds;
    return prefs;
  };
  async function aliceWithLocalOnly() {
    localStorage.setItem('frirss_inlineVideos', 'false');
    localStorage.setItem('frirss_hideReadFeeds', 'true');
    const server: Server = { [ALICE]: partial() };
    const page = await openPage(server);
    await page.signIn(ALICE);
    return { page, server };
  }
  const kept = { inlineVideos: false, hideReadFeeds: true, appTitle: 'Journal d’Alice' };

  it('après une déconnexion', async () => {
    const { page } = await aliceWithLocalOnly();
    page.signOut();
    await page.signIn(ALICE);
    expect(page.shown()).toMatchObject(kept);
  });

  it('après une session expirée, page rechargée', async () => {
    const { page, server } = await aliceWithLocalOnly();
    page.auth.getState().logoutBackend('session_ended');
    page.sync.stopSync();
    page.close();
    const next = await openPage(server);
    await next.signIn(ALICE);
    expect(next.shown()).toMatchObject(kept);
  });

  it('jeton renouvelé sans déconnexion, avec une modification pas encore partie', async () => {
    const { page, server } = await aliceWithLocalOnly();
    page.ui.getState().setAppTitle('Titre neuf');
    await page.signIn(ALICE);
    expect(page.shown()).toMatchObject({ ...kept, appTitle: 'Titre neuf' });
    expect(server[ALICE].appTitle).toBe('Titre neuf');
  });
});

describe('une lecture en échec n’est pas un compte vide', () => {
  it('rien n’est remis à zéro ni écrit avant une lecture réussie', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
    const page = await aliceWasHere(server);
    const before = page.shown();
    page.get.mockRejectedValueOnce(new Error('Network Error'));
    page.auth.getState().setBackendAuth(jwtFor(BOB), null);
    await page.sync.hydratePrefs();
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.shown()).toEqual(before);
    expect(server[BOB]).toBeUndefined();
    // Le réessai réussit : c'est lui qui décide.
    await vi.advanceTimersByTimeAsync(6000);
    expect(JSON.stringify(page.shown())).not.toMatch(PRIVATE);
    expect(JSON.stringify(server[BOB])).not.toMatch(PRIVATE);
    expect(Object.keys(server[BOB]).sort()).toEqual([...page.keys].sort());
  });

  it('Bob repart sans avoir été lu : Alice garde ce que ce navigateur est seul à connaître', async () => {
    const prefs = structuredClone(ALICE_PREFS);
    delete prefs.inlineVideos;
    localStorage.setItem('frirss_inlineVideos', 'false');
    const server: Server = { [ALICE]: prefs };
    const page = await aliceWasHere(server);
    page.get.mockRejectedValueOnce(new Error('Network Error'));
    page.auth.getState().setBackendAuth(jwtFor(BOB), null);
    await page.sync.hydratePrefs();
    page.signOut();
    await page.signIn(ALICE);
    expect(page.shown().inlineVideos).toBe(false);
  });

  // Ce que Bob change pendant l'attente : ses choix simples tiennent ; une
  // collection, elle, porte encore les entrées d'Alice.
  it('réglages changés pendant l’attente : les choix de Bob restent, aucun nom d’Alice ne part avec', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
    const page = await aliceWasHere(server);
    page.get.mockRejectedValueOnce(new Error('Network Error'));
    page.auth.getState().setBackendAuth(jwtFor(BOB), null);
    await page.sync.hydratePrefs();
    page.ui.getState().setViewMode('magazine');
    page.ui.getState().setAppTitle('Chez Bob');
    page.ui.getState().addSavedCategory('starred', 'Vélo');
    page.theme.getState().loadSavedTheme('FriRSS Night');
    await vi.advanceTimersByTimeAsync(8000);
    for (const prefs of [page.shown(), server[BOB]]) {
      expect(prefs).toMatchObject({ viewMode: 'magazine', appTitle: 'Chez Bob', theme: { name: 'FriRSS Night' } });
      expect(JSON.stringify(prefs)).not.toMatch(PRIVATE);
    }
  });
});

describe('un compte existant après un autre', () => {
  it('clés absentes du serveur : les défauts, ceux des comptes anciens compris, sans rien écrire', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: { viewMode: 'magazine', labelOrder: [label('Cuisine')] } };
    const page = await aliceWasHere(server);
    await page.signIn(BOB);
    expect(page.shown()).toMatchObject({
      viewMode: 'magazine', labelOrder: [label('Cuisine')],
      appTitle: 'FriRSS', appLogo: null, savedCategoryNames: {}, labelColors: {}, articleOrder: 'newest', hideReadFeeds: false,
      // Un compte d'avant ce réglage garde « Tout lu » sans confirmation (issue #17).
      confirmMarkAllRead: false, aiAutoSummary: false, aiPanelAlways: true,
    });
    expect(JSON.stringify(page.shown())).not.toMatch(PRIVATE);
    expect(page.save).not.toHaveBeenCalledWith(expect.objectContaining({ appTitle: expect.anything() }));
    expect(server[BOB]).toEqual({ viewMode: 'magazine', labelOrder: [label('Cuisine')] });
  });

  it('un compte complet : ses valeurs, exactement', async () => {
    const own = { ...structuredClone(ALICE_PREFS), appTitle: 'Bob', startupView: 'all' };
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: structuredClone(own) };
    const page = await aliceWasHere(server);
    await page.signIn(BOB);
    expect(page.shown()).toMatchObject({ appTitle: 'Bob', startupView: 'all', randomCount: 10, followSystem: true });
    expect(server[BOB]).toEqual(own);
  });
});

it('premier passage à cette version : le compte n’était pas encore noté, l’amorçage d’avant vaut une dernière fois', async () => {
  const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
  const page = await aliceWasHere(server);
  localStorage.removeItem('frirss_prefsLastAccount'); // laissé par une version antérieure
  await page.signIn(BOB);
  expect(server[BOB].appTitle).toBe('Journal d’Alice');
  page.signOut();
  // Bob est noté : le suivant part de l'usine.
  await page.signIn(3);
  expect(server[3].appTitle).toBe('FriRSS');
});

it('les réglages propres à l’appareil ne bougent pas', async () => {
  for (const [k, v] of Object.entries(DEVICE)) localStorage.setItem(k, v);
  const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
  const page = await aliceWasHere(server);
  const device = () => {
    const s = page.ui.getState();
    return [s.panelLayout, s.sidebarVisible, s.layoutMode, s.mobileReadingFontSize, s.autoOffline, s.offlineImageSizes,
      s.listThumbWidth, s.limitReadingColumn, s.readingColumnWidth, s.aiPanelAutoExpanded];
  };
  const before = device();
  await page.signIn(BOB);
  expect(device()).toEqual(before);
  expect(Object.fromEntries(Object.keys(DEVICE).map((k) => [k, localStorage.getItem(k)]))).toEqual(DEVICE);
});

describe('deux onglets, deux comptes', () => {
  it('l’arrivée de Bob ne touche ni l’écran ni le serveur d’Alice, et la suite d’Alice n’arrive pas chez Bob', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: { viewMode: 'magazine' } };
    const alice = await openPage(server);
    await alice.signIn(ALICE);
    const before = alice.shown();

    const bob = await openPage(server);
    await bob.signIn(BOB);
    expect(JSON.stringify(bob.shown())).not.toMatch(PRIVATE);
    expect(alice.shown()).toEqual(before);

    // L'onglet d'Alice reste ouvert et enregistre encore un réglage, dans le
    // stockage que les deux onglets partagent.
    alice.ui.getState().setLabelOrder([label('Divorce'), label('Avocat')]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(server[ALICE].labelOrder).toEqual([label('Divorce'), label('Avocat')]);
    // Bob règle quelque chose, puis recharge.
    bob.ui.getState().toggleHideReadFeeds();
    await vi.advanceTimersByTimeAsync(1000);
    const again = await openPageAndRead(server);
    expect(JSON.stringify(again.shown())).not.toMatch(PRIVATE);
    expect(again.shown()).toMatchObject({ viewMode: 'magazine', hideReadFeeds: true });
    expect(server[BOB]).toEqual({ viewMode: 'magazine', hideReadFeeds: true });
  });

  it('l’onglet d’Alice se déconnecte tout seul : rien d’elle chez Bob au rechargement', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: { viewMode: 'magazine' } };
    const alice = await openPage(server);
    await alice.signIn(ALICE);
    const bob = await openPage(server);
    await bob.signIn(BOB);
    alice.signOut();
    const again = await openPageAndRead(server);
    expect(again.shown().feedSettings).toEqual({});
    expect(JSON.stringify(again.shown())).not.toMatch(PRIVATE);
  });
});

it('après une restauration, le même numéro peut être quelqu’un d’autre : il ne reçoit rien', async () => {
  const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
  const page = await openPage(server);
  await page.signIn(ALICE);
  page.sync.forgetPrefsAccount(); // la sauvegarde vient de remplacer les comptes
  page.signOut();
  server[ALICE] = {};
  await page.signIn(ALICE);
  expect(JSON.stringify(page.shown())).not.toMatch(PRIVATE);
  expect(JSON.stringify(server[ALICE])).not.toMatch(PRIVATE);
});

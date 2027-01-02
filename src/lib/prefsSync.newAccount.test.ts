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
  viewMode: 'compact', showFavicons: false, topbarVisible: false, topbarChosen: true,
  categoryOrder: [label('Avocat')], feedOrder: { [label('Avocat')]: ['feed/9'] }, labelOrder: [label('Divorce')], labelSortAlpha: false, labelsAfterFeeds: true,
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
  readingSpots: { '1|a': { index: 1, count: 9, text: 'Avocat', read: 0, gap: 0, at: 1 } }, savedSearches: [{ q: 'Avocat', server: '1' }],
  swipeActions: { left: 'star', right: 'none' },
  mutedWords: ['Avocat'], mutedWhere: 'all', mutedUpTo: { 1: '100' },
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

describe('premier passage à cette version : aucun compte noté, l’affichage d’avant vaut une dernière fois', () => {
  async function afterOldVersion(server: Server) {
    (await aliceWasHere(server)).close();
    localStorage.removeItem('frirss_prefsLastAccount');
    localStorage.removeItem('frirss_prefsSync_1');
    return openPage(server);
  }

  it('un compte neuf est amorcé avec lui ; le suivant part de l’usine', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
    const page = await afterOldVersion(server);
    await page.signIn(BOB);
    expect(server[BOB].appTitle).toBe('Journal d’Alice');
    page.signOut();
    await page.signIn(3);
    expect(server[3].appTitle).toBe('FriRSS');
  });

  it('un compte existant le voit là où il n’a pas de valeur, sans l’enregistrer ; il ne revient pas ensuite', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: { viewMode: 'magazine' } };
    const page = await afterOldVersion(server);
    await page.signIn(BOB);
    expect(page.shown().appTitle).toBe('Journal d’Alice');
    page.signOut();
    await page.signIn(ALICE);
    page.signOut();
    await page.signIn(BOB);
    expect(JSON.stringify(page.shown())).not.toMatch(PRIVATE);
    expect(server[BOB]).toEqual({ viewMode: 'magazine' });
  });

  it('une modification laissée en attente par l’ancienne version part, une seule fois', async () => {
    const server: Server = { [ALICE]: { ...structuredClone(ALICE_PREFS), appTitle: 'Avant' } };
    localStorage.setItem('frirss_backendToken', jwtFor(ALICE));
    localStorage.setItem('frirss_appTitle', 'En attente');
    localStorage.setItem('frirss_prefsOwner', '1');
    localStorage.setItem('frirss_prefsDirty', '["appTitle"]');
    localStorage.setItem('frirss_prefsKnown', '{"appTitle":"Avant"}');
    const page = await openPageAndRead(server);
    expect(server[ALICE].appTitle).toBe('En attente');
    expect(page.save).toHaveBeenCalledTimes(1);
    expect(Object.keys(localStorage).filter((k) => /prefs(Owner|Dirty|Known)/.test(k))).toEqual([]);
  });

  it('… mais pas chez un autre compte', async () => {
    const server: Server = { [BOB]: { viewMode: 'magazine' } };
    localStorage.setItem('frirss_appTitle', 'Journal d’Alice');
    localStorage.setItem('frirss_prefsOwner', '1');
    localStorage.setItem('frirss_prefsDirty', '["appTitle"]');
    await (await openPage(server)).signIn(BOB);
    expect(server[BOB]).toEqual({ viewMode: 'magazine' });
  });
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

// Une page garde en mémoire ce qu'elle a chargé : un autre onglet peut entre-
// temps avoir noté dans le stockage le compte qui arrive ici.
describe('une page qui a encore les réglages d’Alice ne les donne jamais à Bob', () => {
  const bobs: Array<[string, Prefs]> = [['neuf', {}], ['existant, clés absentes', { viewMode: 'magazine' }]];
  const clean = (server: Server, ...shown: Prefs[]) => {
    expect(JSON.stringify([shown, server[BOB]])).not.toMatch(PRIVATE);
    expect(localStorage.getItem('frirss_prefsSync_2') ?? '').not.toMatch(PRIVATE);
  };
  const addsCategory = async (page: Awaited<ReturnType<typeof openPage>>, server: Server) => {
    page.ui.getState().addSavedCategory('starred', 'Vélo');
    await vi.advanceTimersByTimeAsync(1000);
    expect(server[BOB].savedCategoryNames).toEqual({ starred: ['Vélo'] });
  };

  it.each(bobs)('Bob (%s) passé dans l’onglet 2, puis connecté dans l’onglet 1, resté sur l’écran de connexion', async (_name, prefs) => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: structuredClone(prefs) };
    const first = await aliceWasHere(server);
    const second = await openPage(server);
    await second.signIn(BOB);
    await first.signIn(BOB);
    clean(server, first.shown(), second.shown());
    await addsCategory(first, server);
  });

  it.each(bobs)('retour SSO de Bob (%s) dans l’ancien onglet, Alice encore connectée', async (_name, prefs) => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: structuredClone(prefs) };
    const first = await openPage(server);
    await first.signIn(ALICE);
    await (await openPage(server)).signIn(BOB);
    await first.signIn(BOB);
    clean(server, first.shown());
    await addsCategory(first, server);
    expect(server[ALICE]).toEqual(ALICE_PREFS);
  });

  it.each(bobs)('Bob (%s) ouvre un second onglet pendant la première lecture', async (_name, prefs) => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: structuredClone(prefs) };
    await aliceWasHere(server);
    const answers: Array<(p: Prefs) => void> = [];
    const slow = () => new Promise<Prefs>((r) => answers.push(r));
    const first = await openPage(server);
    first.get.mockImplementationOnce(slow);
    first.auth.getState().setBackendAuth(jwtFor(BOB), null);
    const reading = [first.sync.hydratePrefs()];
    const second = await openPage(server);
    second.get.mockImplementationOnce(slow);
    reading.push(second.sync.hydratePrefs());
    answers[0](structuredClone(prefs));
    await reading[0];
    await vi.advanceTimersByTimeAsync(1000);
    first.ui.getState().setAppTitle('Chez Bob'); // reçu avant la réponse de l'autre onglet
    await vi.advanceTimersByTimeAsync(1000);
    answers[1](structuredClone(prefs));
    await reading[1];
    await vi.advanceTimersByTimeAsync(1000);
    clean(server, first.shown(), second.shown());
    expect(server[BOB].appTitle).toBe('Chez Bob');
    await addsCategory(second, server);
  });

  it.each(bobs)('Bob (%s), deux onglets, premières lectures en échec, puis le réseau', async (_name, prefs) => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: structuredClone(prefs) };
    await aliceWasHere(server);
    const first = await openPage(server);
    first.get.mockRejectedValueOnce(new Error('Network Error'));
    first.auth.getState().setBackendAuth(jwtFor(BOB), null);
    await first.sync.hydratePrefs();
    const second = await openPage(server);
    second.get.mockRejectedValueOnce(new Error('Network Error'));
    await second.sync.hydratePrefs();
    await vi.advanceTimersByTimeAsync(9000);
    clean(server, first.shown(), second.shown());
  });

  it('page chargée avant toute connexion : ni les restes d’avant, ni Alice passée ailleurs', async () => {
    localStorage.setItem('frirss_appTitle', 'Pension'); // laissé là, à personne de connu
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: { viewMode: 'magazine' } };
    const early = await openPage(server);
    const other = await openPage(server);
    await other.signIn(ALICE);
    other.signOut();
    await other.signIn(BOB);
    await early.signIn(BOB);
    clean(server, early.shown());
  });

  // L'ancien onglet, pas encore lu, écrit une collection mêlée dans le stockage
  // que l'autre vient de nettoyer.
  it('Bob change une collection dans l’ancien onglet hors ligne : le prochain chargement n’en hérite pas', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: { viewMode: 'magazine' } };
    const first = await aliceWasHere(server);
    first.get.mockRejectedValue(new Error('Network Error'));
    first.auth.getState().setBackendAuth(jwtFor(BOB), null);
    await first.sync.hydratePrefs();
    await openPageAndRead(server);
    first.ui.getState().addSavedCategory('starred', 'Vélo');
    const again = await openPageAndRead(server);
    clean(server, again.shown());
    await addsCategory(again, server);
  });

  it('Alice revient dans l’ancien onglet : ses réglages, et rien de Bob', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: { appTitle: 'Chez Bob', savedCategoryNames: { starred: ['Vélo'] } } };
    const first = await aliceWasHere(server);
    const second = await openPage(server);
    await second.signIn(BOB);
    await first.signIn(ALICE);
    expect(first.shown()).toMatchObject({ appTitle: 'Journal d’Alice', savedCategoryNames: { starred: ['Pension'] } });
    expect(server[ALICE]).toEqual(ALICE_PREFS);
    // Le stockage aussi est redevenu le sien, en entier.
    const again = await openPageAndRead(server);
    expect(again.shown()).toMatchObject({ appTitle: 'Journal d’Alice', savedCategoryNames: { starred: ['Pension'] } });
    expect(second.shown().appTitle).toBe('Chez Bob');
  });
});

describe('amorçage d’un compte neuf resté sans réponse', () => {
  it('l’usine cède à ce qui a été réglé entre-temps sur un autre appareil ; un choix fait ici repart', async () => {
    const server: Server = {};
    const page = await openPage(server);
    page.save.mockRejectedValue(new Error('Network Error'));
    await page.signIn(BOB);
    page.ui.getState().setViewMode('magazine');
    await vi.advanceTimersByTimeAsync(1000);
    vi.clearAllTimers();
    server[BOB] = { appTitle: 'Depuis le téléphone', viewMode: 'compact' };
    const again = await openPageAndRead(server);
    expect(again.shown()).toMatchObject({ appTitle: 'Depuis le téléphone', viewMode: 'magazine' });
    expect(server[BOB]).toEqual({ appTitle: 'Depuis le téléphone', viewMode: 'magazine' });
  });
});

describe('un même compte dans deux onglets', () => {
  it('une modification reçue depuis un onglet n’est pas reprise plus vieille par l’autre', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
    const first = await openPage(server);
    await first.signIn(ALICE);
    first.save.mockRejectedValue(new Error('Network Error'));
    first.ui.getState().setAppTitle('Un');
    await vi.advanceTimersByTimeAsync(1000);
    const second = await openPageAndRead(server); // reprend « Un », et l'envoie
    second.ui.getState().setAppTitle('Deux');
    await vi.advanceTimersByTimeAsync(1000);
    expect(server[ALICE].appTitle).toBe('Deux');
    const saving = first.save.mockImplementation(async (p) => { Object.assign(server[ALICE], structuredClone(p)); });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(saving.mock.calls.filter(([p]) => p.appTitle === 'Un').length).toBeLessThanOrEqual(1); // l'échec du début
    expect(server[ALICE].appTitle).toBe('Deux');
    await first.sync.refreshPrefs();
    expect(first.shown().appTitle).toBe('Deux');
  });

  it('stockage plein : la modification part quand même, et une plus ancienne ne repart pas à sa place', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
    const page = await openPage(server);
    await page.signIn(ALICE);
    page.save.mockRejectedValue(new Error('Network Error'));
    page.ui.getState().setAppTitle('Un');
    await vi.advanceTimersByTimeAsync(1000);
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (k.startsWith('frirss_prefsSync_')) throw new DOMException('plein', 'QuotaExceededError');
      real.call(this, k, v);
    });
    try {
      page.ui.getState().setAppTitle('Deux');
      expect(localStorage.getItem('frirss_prefsSync_1')).toBeNull();
      page.save.mockImplementation(async (p) => { Object.assign(server[ALICE], structuredClone(p)); });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(server[ALICE].appTitle).toBe('Deux');
    } finally {
      vi.mocked(Storage.prototype.setItem).mockRestore();
    }
  });

  it('un onglet tué ou déconnecté ne perd pas l’attente de l’autre', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
    const first = await openPage(server);
    await first.signIn(ALICE);
    const second = await openPageAndRead(server);
    first.save.mockRejectedValue(new Error('Network Error'));
    second.save.mockRejectedValue(new Error('Network Error'));
    first.ui.getState().setAppTitle('Du premier');
    second.ui.getState().addSavedCategory('starred', 'Du second');
    await vi.advanceTimersByTimeAsync(1000);
    second.signOut();
    vi.clearAllTimers();
    localStorage.setItem('frirss_backendToken', jwtFor(ALICE));
    const again = await openPageAndRead(server);
    expect(again.shown()).toMatchObject({ appTitle: 'Du premier', savedCategoryNames: { starred: ['Pension', 'Du second'] } });
    expect(server[ALICE]).toMatchObject({ appTitle: 'Du premier', savedCategoryNames: { starred: ['Pension', 'Du second'] } });
  });
});

describe('un compte garde ses propres réglages, même après un autre', () => {
  // Bob a un envoi en échec ; l'onglet d'Alice, resté ouvert, écrit dans le
  // stockage commun ; Bob recharge.
  const bobUnsent = async (server: Server, disturb: (alice: Awaited<ReturnType<typeof openPage>>) => void | Promise<void>) => {
    const alice = await openPage(server);
    await alice.signIn(ALICE);
    const bob = await openPage(server);
    await bob.signIn(BOB);
    bob.save.mockRejectedValue(new Error('Network Error'));
    bob.ui.getState().setAppTitle('Titre de Bob');
    bob.ui.getState().addSavedCategory('starred', 'Vélo');
    await vi.advanceTimersByTimeAsync(1000);
    await disturb(alice);
    await vi.advanceTimersByTimeAsync(1000);
    vi.clearAllTimers();
    return openPageAndRead(server);
  };
  it.each<[string, (a: Awaited<ReturnType<typeof openPage>>) => void]>([
    ['la session d’Alice expire', (a) => { a.auth.getState().logoutBackend('session_ended'); a.sync.stopSync(); }],
    ['Alice change un réglage', (a) => a.ui.getState().setLabelOrder([label('Avocat')])],
    ['Alice change les siens au même endroit', (a) => a.ui.getState().addSavedCategory('starred', 'Alice secret')],
  ])('deux onglets, %s : la modification de Bob pas encore envoyée repart', async (_name, disturb) => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: { viewMode: 'magazine' } };
    const again = await bobUnsent(server, disturb);
    expect(again.shown()).toMatchObject({ appTitle: 'Titre de Bob', savedCategoryNames: { starred: ['Vélo'] }, viewMode: 'magazine' });
    expect(server[BOB]).toEqual({ viewMode: 'magazine', appTitle: 'Titre de Bob', savedCategoryNames: { starred: ['Vélo'] } });
  });

  it('deux onglets, modification faite hors ligne après un redémarrage : elle repart aussi', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: { viewMode: 'magazine' } };
    const alice = await openPage(server);
    await alice.signIn(ALICE);
    await (await openPage(server)).signIn(BOB);
    vi.clearAllTimers();
    const offline = await openPage(server);
    offline.get.mockRejectedValue(new Error('Network Error'));
    await offline.sync.hydratePrefs();
    offline.ui.getState().addSavedCategory('starred', 'Vélo');
    alice.auth.getState().logoutBackend('session_ended');
    alice.sync.stopSync();
    vi.clearAllTimers();
    const again = await openPageAndRead(server);
    expect(again.shown().savedCategoryNames).toEqual({ starred: ['Vélo'] });
    expect(JSON.stringify(server[BOB])).not.toMatch(PRIVATE);
  });

  // La marque du stockage n'est déjà plus à Bob quand son app s'ouvre hors ligne.
  it('ouverte hors ligne après l’expiration de l’autre onglet, puis tuée : ses réglages à l’écran, sa modification repart', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS), [BOB]: { viewMode: 'magazine', appTitle: 'Bob', savedCategoryNames: { starred: ['Vélo'] } } };
    const alice = await openPage(server);
    await alice.signIn(ALICE);
    await (await openPage(server)).signIn(BOB);
    alice.ui.getState().addSavedCategory('starred', 'Alice secret');
    alice.auth.getState().logoutBackend('session_ended');
    alice.sync.stopSync();
    localStorage.setItem('frirss_backendToken', jwtFor(BOB));
    expect(localStorage.getItem('frirss_prefsLastAccount')).toBe('0');
    vi.clearAllTimers();
    const offline = await openPage(server);
    offline.get.mockRejectedValue(new Error('Network Error'));
    await offline.sync.hydratePrefs();
    expect(offline.shown()).toMatchObject({ appTitle: 'Bob', savedCategoryNames: { starred: ['Vélo'] } });
    expect(JSON.stringify(offline.shown())).not.toMatch(PRIVATE);
    offline.ui.getState().setAppTitle('Titre hors ligne');
    offline.ui.getState().addSavedCategory('starred', 'Lecture');
    vi.clearAllTimers();
    await openPageAndRead(server);
    expect(server[BOB]).toMatchObject({ appTitle: 'Titre hors ligne', savedCategoryNames: { starred: ['Vélo', 'Lecture'] } });
    expect(JSON.stringify(server[BOB])).not.toMatch(PRIVATE);
  });

  it('réglage choisi puis déconnexion avant l’envoi : retrouvé après le passage de Bob, qui ne le voit pas', async () => {
    const prefs = structuredClone(ALICE_PREFS);
    delete prefs.articleSort;
    delete prefs.savedCategoryNames;
    const server: Server = { [ALICE]: prefs, [BOB]: { viewMode: 'magazine' } };
    const page = await openPage(server);
    await page.signIn(ALICE);
    page.ui.getState().setArticleSort('published');
    page.ui.getState().addSavedCategory('starred', 'Pension');
    page.signOut();
    await page.signIn(BOB);
    expect(page.shown()).toMatchObject({ articleSort: 'received', savedCategoryNames: {} });
    expect(server[BOB]).toEqual({ viewMode: 'magazine' });
    page.signOut();
    await page.signIn(ALICE);
    expect(page.shown()).toMatchObject({ articleSort: 'published', savedCategoryNames: { starred: ['Pension'] } });
  });

  it('logo refusé par le serveur : retrouvé après le passage de Bob', async () => {
    const prefs = structuredClone(ALICE_PREFS);
    delete prefs.appLogo;
    const server: Server = { [ALICE]: prefs };
    const page = await openPage(server);
    await page.signIn(ALICE);
    page.save.mockRejectedValueOnce({ response: { status: 400, data: { key: 'appLogo' } } });
    page.ui.getState().setAppLogo('data:image/png;base64,QUxJQ0U=');
    await vi.advanceTimersByTimeAsync(1000);
    page.signOut();
    await page.signIn(BOB);
    expect(page.shown().appLogo).toBeNull();
    page.signOut();
    await page.signIn(ALICE);
    expect(page.shown().appLogo).toBe('data:image/png;base64,QUxJQ0U=');
  });

  it('valeur changée entre-temps sur un autre appareil : le serveur l’emporte sur l’ancienne modification d’Alice', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
    const page = await openPage(server);
    await page.signIn(ALICE);
    page.ui.getState().setAppTitle('Ancien envoi'); // pas encore parti
    await page.signIn(BOB); // retour SSO
    page.signOut();
    server[ALICE].appTitle = 'Depuis le téléphone';
    await page.signIn(ALICE);
    expect(page.shown().appTitle).toBe('Depuis le téléphone');
    expect(server[ALICE].appTitle).toBe('Depuis le téléphone');
  });

  it('rien en attente : aucun nom ne reste dans le navigateur une fois Bob arrivé', async () => {
    const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
    const page = await aliceWasHere(server);
    await page.signIn(BOB);
    expect(JSON.stringify({ ...localStorage })).not.toMatch(PRIVATE);
  });

  it('après une restauration, ce qui était gardé à son numéro est oublié', async () => {
    const prefs = structuredClone(ALICE_PREFS);
    delete prefs.savedCategoryNames;
    const server: Server = { [ALICE]: prefs };
    localStorage.setItem('frirss_savedCategoryNames', '{"starred":["Pension"]}');
    const page = await openPage(server);
    await page.signIn(ALICE);
    expect(page.shown().savedCategoryNames).toEqual({ starred: ['Pension'] });
    page.sync.forgetPrefsAccount();
    page.signOut();
    server[ALICE] = { viewMode: 'magazine' };
    await page.signIn(ALICE);
    expect(JSON.stringify(page.shown())).not.toMatch(PRIVATE);
  });
});

it.each([
  ['thème livré retouché par Alice', (page: Awaited<ReturnType<typeof openPage>>) => page.theme.getState().setColor('accent', '#abcdef')],
  ['thème livré intact, avec les retouches d’Alice gardées pour l’autre mode', (page: Awaited<ReturnType<typeof openPage>>) =>
    page.theme.setState((s) => ({ theme: { ...s.theme, aside: { name: 'FriRSS Default', colors: { accent: '#abcdef' } } } }))],
])('%s : ses couleurs ne partent pas chez Bob, qui change une taille pendant l’attente', async (_cas, retouche) => {
  const server: Server = { [ALICE]: structuredClone(ALICE_PREFS) };
  const page = await openPage(server);
  await page.signIn(ALICE);
  page.theme.getState().loadSavedTheme('FriRSS Night');
  retouche(page);
  await vi.advanceTimersByTimeAsync(1000);
  page.signOut();
  page.get.mockRejectedValueOnce(new Error('Network Error'));
  page.auth.getState().setBackendAuth(jwtFor(BOB), null);
  await page.sync.hydratePrefs();
  page.theme.getState().setFontSize('list-title', '20');
  await vi.advanceTimersByTimeAsync(8000);
  expect(JSON.stringify(server[BOB])).not.toContain('#abcdef');
  expect(JSON.stringify(page.shown())).not.toContain('#abcdef');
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

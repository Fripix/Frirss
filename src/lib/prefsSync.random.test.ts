// @vitest-environment jsdom
//
// Suites de gestes tirées au hasard (graine fixe) : deux comptes, plusieurs
// onglets chacun, un seul navigateur, plus un téléphone sur les mêmes comptes.
// Trois règles tiennent à chaque pas :
//   1. rien d'un compte ne s'affiche ni ne s'enregistre chez l'autre ;
//   2. une valeur remplacée sur le serveur n'y revient jamais ;
//   3. à la fin, le serveur a la dernière modification de chacun.
// Exceptions écrites dans docs/FEATURES.md (« Amorçage ») : avant sa première
// lecture réussie dans un onglet, un compte y voit encore l'affichage d'avant,
// et une collection qu'il y change peut être abandonnée ; une modification en
// attente et une autre du téléphone : l'une des deux reste. Un envoi répond
// tout de suite : une réponse perdue en route est hors de ce test.
import { it, expect, beforeEach, afterEach, vi } from 'vitest';

type Prefs = Record<string, unknown>;
type User = 1 | 2;
const USERS: User[] = [1, 2];
const KEYS = ['appTitle', 'appLogo', 'savedCategoryNames', 'labelOrder'] as const;
type Key = (typeof KEYS)[number];
const isCollection = (k: Key) => k === 'savedCategoryNames' || k === 'labelOrder';
const RUNS = 40;
const STEPS = 40;

const b64url = (v: string) => btoa(v).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let jti = 0;
const jwtFor = (userId: number) => `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ userId, jti: `j${++jti}` }))}.sig`;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const text = (v: unknown) => JSON.stringify(v ?? null);
/** Une valeur choisie porte sa marque « U1#12 » ; les autres sont d'usine, ou absentes. */
const chosen = (v: unknown) => (text(v).includes('#') ? text(v) : 'usine');

function generator(seed: number) {
  let a = seed;
  return (n: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

async function world(seed: number) {
  const pick = generator(seed);
  const trace: string[] = [];
  const fail = (rule: string, detail: unknown) => { throw new Error(`graine ${seed} : ${rule} — ${text(detail)}\n${trace.join(' ')}`); };
  let seq = 0;
  let online = true;
  const server: Record<User, Prefs> = {
    1: pick(2) ? {} : { viewMode: 'compact', appTitle: 'U1#0' },
    2: pick(2) ? {} : { viewMode: 'magazine', savedCategoryNames: { starred: ['U2#0'] } },
  };
  // Par compte et par clé : les valeurs remplacées, et celles que la fin peut porter.
  const replaced: Record<User, Record<string, Set<string>>> = { 1: {}, 2: {} };
  const expected: Record<User, Partial<Record<Key, string[]>>> = { 1: {}, 2: {} };

  const byPhone: Partial<Record<User, string>> = {};

  function serverWrites(user: User, prefs: Prefs, from: string): void {
    for (const k of KEYS) {
      if (!(k in prefs) || text(prefs[k]) === text(server[user][k])) continue;
      const gone = (replaced[user][k] ??= new Set());
      if (gone.has(text(prefs[k]))) fail('valeur revenue en arrière', { user, k, from, was: server[user][k], now: prefs[k] });
      if (k in server[user]) gone.add(text(server[user][k]));
    }
    Object.assign(server[user], structuredClone(prefs));
  }

  async function openTab() {
    vi.resetModules();
    const tab = { alive: true, asked: 0, reading: 0, read: false, failRead: false, failSave: false };
    const off = () => !online || !tab.alive;
    vi.doMock('../api/backend', () => ({
      getPreferences: vi.fn(async () => {
        const user = me();
        const session = auth.getState().backendToken;
        const asked = ++tab.asked;
        tab.reading++;
        const answer = structuredClone(server[user as User] ?? {});
        const refused = off() || tab.failRead;
        // Une réponse lente : elle dit ce que le serveur avait à la demande.
        if (pick(3) === 0) await new Promise((r) => setTimeout(r, 1 + pick(1500)));
        tab.reading--;
        if (refused || off()) throw new Error('Network Error');
        // Seule la dernière lecture demandée est appliquée.
        if (auth.getState().backendToken === session && asked === tab.asked) tab.read = true;
        return answer;
      }),
      savePreferences: vi.fn(async (prefs: Prefs) => {
        if (off() || tab.failSave) throw new Error('Network Error');
        if (typeof prefs.appLogo === 'string' && prefs.appLogo.includes('refusé')) {
          throw Object.assign(new Error('400'), { response: { status: 400, data: { key: 'appLogo' } } });
        }
        serverWrites(me() as User, prefs, 'navigateur');
      }),
    }));
    const { useAuthStore: auth } = await import('../stores/authStore');
    const { useUiStore: ui, UI_SYNC_KEYS } = await import('../stores/uiStore');
    await import('../stores/aiStore');
    const sync = await import('./prefsSync');
    const { jwtUserId } = await import('./jwtUserId');
    const me = () => jwtUserId(auth.getState().backendToken);
    const shown = (): Prefs => {
      const all = ui.getState() as unknown as Prefs;
      return Object.fromEntries(UI_SYNC_KEYS.map((k) => [k, all[k]]));
    };
    return Object.assign(tab, {
      auth, ui, sync, me, shown,
      signIn: async (user: User) => {
        if (me() !== user) tab.read = false;
        auth.getState().setBackendAuth(jwtFor(user), null);
        void sync.hydratePrefs();
        await wait(0);
      },
      signOut: () => { auth.getState().logoutBackend('session_ended'); sync.stopSync(); tab.read = false; },
      /** La page disparaît sans rien écrire : ses minuteurs et abonnements avec elle. */
      kill: () => {
        tab.alive = false;
        const before = { ...localStorage };
        sync.stopSync();
        localStorage.clear();
        for (const [k, v] of Object.entries(before)) localStorage.setItem(k, v);
      },
    });
  }
  type Tab = Awaited<ReturnType<typeof openTab>>;
  /** L'onglet montre les réglages de son compte : une lecture a été appliquée, aucune n'est en route. */
  const settled = (tab: Tab) => tab.read && tab.reading === 0;
  let tabs: Tab[] = [];
  const open = async () => {
    const tab = await openTab();
    tabs.push(tab);
    if (tab.me() !== null) void tab.sync.hydratePrefs();
    await wait(0);
    return tab;
  };
  const close = (tab: Tab) => { tab.kill(); tabs = tabs.filter((t) => t !== tab); };

  function edit(tab: Tab, user: User): void {
    const key = KEYS[pick(KEYS.length)];
    const value = `U${user}#${++seq}`;
    const s = tab.ui.getState();
    trace.push(`${key}=${value}`);
    const refused = key === 'appLogo' && pick(3) === 0;
    if (key === 'appTitle') s.setAppTitle(value);
    else if (key === 'appLogo') s.setAppLogo(`data:${value}${refused ? 'refusé' : ''}`);
    else if (key === 'savedCategoryNames') s.addSavedCategory('starred', value);
    else s.setLabelOrder([value]);
    const now = chosen(tab.shown()[key]);
    // Refusée, elle rend la place à la valeur du serveur : rien de sûr à attendre.
    if (refused) expected[user][key] = [...(expected[user][key] ?? [chosen(server[user][key])]), chosen(server[user][key])];
    else if (isCollection(key) && !settled(tab)) expected[user][key] = [...(expected[user][key] ?? [chosen(server[user][key])]), now];
    else if (key === 'appTitle' && byPhone[user] === chosen(server[user].appTitle)) expected[user][key] = [byPhone[user], now];
    else expected[user][key] = [now];
  }

  function phone(user: User): void {
    if (!Object.keys(server[user]).length) return; // deux amorçages à la fois : voir prefsSync.newAccount.test.ts
    const value = `U${user}#${++seq}`;
    trace.push(`téléphone=${value}`);
    const before = expected[user].appTitle;
    const received = !before || (before.length === 1 && before[0] === chosen(server[user].appTitle));
    serverWrites(user, { appTitle: value }, 'téléphone');
    byPhone[user] = text(value);
    expected[user].appTitle = received ? [text(value)] : [...before, text(value)];
  }

  function check(): void {
    for (const user of USERS) {
      const other = `U${3 - user}#`;
      if (text(server[user]).includes(other)) fail(`enregistré chez ${user}`, server[user]);
      const record = localStorage.getItem(`frirss_prefsSync_${user}`) ?? '';
      if (record.includes(other)) fail(`dans le dossier de ${user}`, record);
      for (const tab of tabs) {
        if (tab.me() === user && settled(tab) && text(tab.shown()).includes(other)) fail(`à l’écran de ${user}`, tab.shown());
      }
    }
  }

  async function step(): Promise<void> {
    const tab = tabs[pick(tabs.length)] ?? (await open());
    const user = tab.me() as User | null;
    const at = `[${tabs.indexOf(tab)}:${user ?? '-'}]`;
    const move = pick(20);
    if (move < 7) {
      if (user === null) return;
      trace.push(at);
      edit(tab, user);
      if (pick(2)) await wait(1000);
    } else if (move < 10) {
      const next = USERS[pick(2)];
      trace.push(`${at}connexion${next}`);
      await tab.signIn(next);
    } else if (move === 10) {
      if (user !== null) { trace.push(`${at}déconnexion`); tab.signOut(); }
    } else if (move === 11) {
      if (tabs.length < 4) { trace.push('ouvrir'); await open(); }
    } else if (move === 12) {
      trace.push(`${at}tuer`);
      close(tab);
    } else if (move === 13) {
      trace.push(`${at}recharger`);
      close(tab);
      await open();
    } else if (move === 14) {
      online = !online;
      trace.push(online ? 'réseau' : 'coupure');
      if (online) window.dispatchEvent(new Event('online'));
    } else if (move === 15) {
      tab.failRead = !tab.failRead;
      trace.push(`${at}lectures${tab.failRead ? 'KO' : 'OK'}`);
    } else if (move === 16) {
      tab.failSave = !tab.failSave;
      trace.push(`${at}envois${tab.failSave ? 'KO' : 'OK'}`);
    } else if (move === 17) {
      phone(USERS[pick(2)]);
    } else if (move === 18) {
      trace.push(`${at}premier plan`);
      if (user !== null) void tab.sync.refreshPrefs();
    } else {
      trace.push('attendre');
      await wait(20_000);
    }
    await wait(pick(3) ? 0 : 900);
  }

  /** Le réseau revient ; puis chacun rouvre l'app, seul. */
  async function settle(): Promise<void> {
    trace.push('| fin');
    online = true;
    for (const tab of tabs) { tab.failRead = false; tab.failSave = false; }
    if (pick(2)) { await wait(130_000); check(); }
    for (const tab of [...tabs]) close(tab);
    for (const user of USERS) {
      const tab = await openTab();
      tabs.push(tab);
      await tab.signIn(user);
      await wait(130_000);
      check();
      for (const k of KEYS) {
        const wanted = expected[user][k];
        if (wanted && !wanted.includes(chosen(server[user][k]))) fail('modification perdue', { user, k, server: server[user][k], wanted });
      }
      close(tab);
    }
  }

  await open();
  for (let i = 0; i < STEPS; i++) { await step(); check(); }
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
});
afterEach(() => {
  vi.doUnmock('../api/backend');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it(`${RUNS} suites de ${STEPS} gestes : rien ne passe d’un compte à l’autre, rien ne recule, rien ne se perd`, async () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    localStorage.clear();
    vi.clearAllTimers();
    await world(seed);
  }
  expect.assertions(0); // une règle rompue lève une erreur, avec la graine et les gestes
}, 60_000);

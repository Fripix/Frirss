// @vitest-environment jsdom
//
// Un portail placé devant FriRSS peut répondre sa page de connexion avec un
// 200 : sans objet `preferences`, ce n'est pas un compte vide. Pris pour tel,
// le compte était remis à l'usine, à l'écran puis sur le serveur. Le vrai
// client axios est utilisé ; seul le transport est remplacé.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';

const ALICE = 1;
const RECORD = 'frirss_prefsSync_1';
const OWN = { appTitle: 'Titre d’Alice', labelOrder: ['a', 'b'], viewMode: 'compact', articleOrder: 'oldest' };
const PORTAL = '<!doctype html><html><body>Sign in</body></html>';
const b64url = (v: string) => btoa(v).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ userId: ALICE, jti: 'j' }))}.sig`;

let server: Record<string, unknown>;
/** Corps brut répondu à la place du serveur, ou un code d'échec ; null : le serveur répond. */
let onRead: string | null;
let onWrite: string | number | null;
let puts: Array<Record<string, unknown>>;
const stops: Array<() => void> = [];
const initialAdapter = axios.defaults.adapter;

async function transport(config: InternalAxiosRequestConfig) {
  const answer = (data: string, status = 200) => ({ data, status, statusText: '', headers: {}, config });
  if (config.url !== '/preferences') return answer('{}');
  if (config.method === 'get') return answer(onRead ?? JSON.stringify({ preferences: server }));
  if (typeof onWrite === 'number') throw new AxiosError('refusé', undefined, config, null, answer('', onWrite) as never);
  if (onWrite !== null) return answer(onWrite);
  const body = JSON.parse(config.data as string) as Record<string, unknown>;
  puts.push(body);
  Object.assign(server, body);
  return answer('{"ok":true}');
}

async function openPage() {
  vi.resetModules();
  const sync = await import('./prefsSync');
  const { useUiStore } = await import('../stores/uiStore');
  stops.push(sync.stopSync);
  return { sync, ui: useUiStore };
}
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const stored = (k: string) => JSON.parse(localStorage.getItem(k) ?? 'null') as unknown;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  axios.defaults.adapter = transport as never;
  server = structuredClone(OWN);
  onRead = null;
  onWrite = null;
  puts = [];
  localStorage.setItem('frirss_backendToken', jwt);
  localStorage.setItem('frirss_appTitle', OWN.appTitle);
  localStorage.setItem('frirss_viewMode', OWN.viewMode);
  localStorage.setItem('frirss_labelOrder', JSON.stringify(OWN.labelOrder));
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
});
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  axios.defaults.adapter = initialAdapter;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const UNREADABLE: Array<[string, string]> = [
  ['page de connexion', PORTAL], ['réponse vide', ''], ['null', 'null'], ['tableau', '[]'], ['texte JSON', '"ok"'],
  ['objet sans `preferences`', '{}'], ['autre objet', '{"error":"login"}'],
  ['`preferences` null', '{"preferences":null}'], ['`preferences` en tableau', '{"preferences":[]}'],
  ['`preferences` en texte', '{"preferences":"x"}'], ['`preferences` en nombre', '{"preferences":0}'],
];

describe('une réponse 200 sans préférences n’est pas un compte vide', () => {
  it.each(UNREADABLE)('%s : rien ne change, rien ne part, le réessai lit le vrai compte', async (_name, body) => {
    for (const last of ['2', '0', '1']) {
      localStorage.setItem('frirss_prefsLastAccount', last);
      onRead = body;
      onWrite = 405;
      const page = await openPage();
      await page.sync.hydratePrefs();
      await later(1000);
      expect(page.ui.getState().appTitle, last).toBe(OWN.appTitle);
      expect(stored('frirss_prefsLastAccount')).toBe(Number(last));
      expect(stored(RECORD)).toBeNull();
      onRead = null;
      onWrite = null;
      await later(6000);
      expect(page.ui.getState()).toMatchObject(OWN);
      expect(puts).toEqual([]);
      expect(server).toEqual(OWN);
      page.sync.stopSync();
    }
  });

  it('puis un rechargement, le portail passé : le serveur est intact', async () => {
    localStorage.setItem('frirss_prefsLastAccount', '2');
    onRead = PORTAL;
    onWrite = 405;
    await (await openPage()).sync.hydratePrefs();
    await later(1000);
    vi.clearAllTimers();
    onRead = null;
    onWrite = null;
    const page = await openPage();
    await page.sync.hydratePrefs();
    await later(1000);
    expect(server).toEqual(OWN);
    expect(page.ui.getState()).toMatchObject(OWN);
  });

  it('un compte vraiment neuf (`{"preferences":{}}`) est toujours reconnu : ses réglages sont enregistrés', async () => {
    server = {};
    await (await openPage()).sync.hydratePrefs();
    await later(1000);
    expect(server.appTitle).toBe(OWN.appTitle);
    expect(Object.keys(server).length).toBeGreaterThan(60);
  });

  it.each(UNREADABLE)('%s, à la relecture au premier plan : la copie connue du serveur reste', async (_name, body) => {
    const page = await openPage();
    await page.sync.hydratePrefs();
    const known = stored(RECORD);
    expect(known).toMatchObject({ known: OWN, unsent: {} });
    onRead = body;
    await page.sync.refreshPrefs();
    expect(stored(RECORD)).toEqual(known);
    expect(page.ui.getState()).toMatchObject(OWN);
  });
});

it.each([PORTAL, '', '{}'])('un envoi qui répond 200 sans confirmer (%s) n’est pas reçu : il repart', async (body) => {
  const page = await openPage();
  await page.sync.hydratePrefs();
  onWrite = body;
  page.ui.getState().setAppTitle('Titre neuf');
  await later(1000);
  expect(stored(RECORD)).toMatchObject({ known: OWN, unsent: { appTitle: 'Titre neuf' } });
  onWrite = null;
  await later(6000);
  expect(server.appTitle).toBe('Titre neuf');
  expect(stored(RECORD)).toMatchObject({ known: { appTitle: 'Titre neuf' }, unsent: {} });
});

// @vitest-environment jsdom
//
// Un portail d'accès qui rend sa page de connexion en 200, directement ou
// après une redirection sur la même adresse. L'app la prenait pour une réponse :
// chaque écriture comptait comme reçue par FreshRSS (la file hors ligne se
// vidait sans que rien ne soit parti), et la page servait de liste de serveurs
// (écran d'erreur à chaque ouverture). Les vrais clients axios, un transport imité.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';

vi.mock('../stores/authStore', () => ({
  useAuthStore: {
    getState: () => ({ serverUrl: 'https://rss.example', activeServerId: '1', backendToken: 'jwt', logout: vi.fn(), logoutBackend: vi.fn() }),
  },
}));

import client from './client';
import backend, { getServers, getMe, getAuthStatus, getOidcConfig, getPreferences, loginUser, fetchFeedIcon, saveToInstapaper } from './backend';
import * as feeds from './feeds';
import { noteProxyAnswer, __resetUpstreamMarkForTests } from '../lib/upstreamMark';
import { isNetworkFailure } from '../lib/actionQueue';

const LOGIN = '<!DOCTYPE html>\n<html lang="en"><head><title>Sign in</title></head><body><form method="post"></form></body></html>';
const MARK = 'x-frirss-upstream';
const fetchMock = vi.fn();
let clock = 0;
let answer: { status?: number; data?: unknown; headers?: Record<string, string> };

const adapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => ({
  status: 200, statusText: '', data: '', ...answer, headers: new AxiosHeaders(answer.headers), config,
}) as AxiosResponse;

beforeEach(() => {
  localStorage.clear();
  __resetUpstreamMarkForTests();
  client.defaults.adapter = adapter;
  backend.defaults.adapter = adapter;
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ type: 'basic', status: 503, ok: false, text: async () => '' });
  vi.stubGlobal('fetch', fetchMock);
  clock += 10 * 60_000; // hors de la pause entre deux sondes
  vi.spyOn(Date, 'now').mockReturnValue(clock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const failure = (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e ?? new Error('vide'));
const flush = () => new Promise((r) => setTimeout(r, 0));

const WRITES: [string, () => Promise<unknown>][] = [
  ['lu', () => feeds.markAsRead('a1')],
  ['non lu', () => feeds.markAsUnread('a1')],
  ['lot de lus', () => feeds.markAsRead(['a1', 'a2'])],
  ['favori', () => feeds.markAsStarred('a1')],
  ['favori retiré', () => feeds.removeStarred('a1')],
  ['étiquette posée', () => feeds.setArticleLabel('a1', 'user/-/label/x', true)],
  ['étiquette retirée', () => feeds.setArticleLabel('a1', 'user/-/label/x', false)],
  ['étiquette renommée', () => feeds.renameTag('user/-/label/x', 'user/-/label/y')],
  ['étiquette supprimée', () => feeds.deleteTag('user/-/label/x')],
  ['tout marquer lu', () => feeds.markAllAsRead('feed/1', '1700000000000000')],
  ['abonnement', () => feeds.subscribeFeed('https://x.example/f')],
  ['flux déplacé ou renommé', () => feeds.editFeed('feed/1', 'Titre', 'user/-/label/c', 'c')],
  ['désabonnement', () => feeds.unsubscribeFeed('feed/1')],
];

describe('une page de connexion en 200 n’est pas une écriture reçue', () => {
  it.each(WRITES)('%s : la page du portail vaut un échec sans réponse', async (_name, write) => {
    answer = { data: LOGIN };
    const err = await failure(write());
    expect(err).not.toBeNull();
    // Ni un refus de FreshRSS, ni un geste à défaire : il reste en attente.
    expect(isNetworkFailure(err)).toBe(true);
  });

  it.each(WRITES)('%s : le vrai « OK » de FreshRSS passe', async (_name, write) => {
    // PHP l'envoie en `text/html` : le type ne dit rien, seul le corps compte.
    answer = { data: 'OK', headers: { [MARK]: '1', 'content-type': 'text/html; charset=UTF-8' } };
    expect(await failure(write())).toBeNull();
  });

  it.each([
    ['« OK » suivi d’un saut de ligne', { data: 'OK\n' }],
    ['« OK » en text/plain avec jeu de caractères', { data: 'OK', headers: { 'content-type': 'text/plain; charset=UTF-8' } }],
    ['200 vide', { data: '' }],
    ['204', { status: 204, data: '' }],
    ['avertissement PHP affiché avant « OK »', { data: '<br />\n<b>Warning</b>:  Undefined index in <b>/var/www/x.php</b> on line <b>3</b><br />\nOK' }],
  ])('accepté, marqué ou non : %s', async (_name, form) => {
    for (const known of [false, true]) {
      if (known) noteProxyAnswer({ status: 200, headers: { [MARK]: '1' } });
      for (const mark of [{}, { [MARK]: '1' }] as Record<string, string>[]) {
        answer = { ...form, headers: { ...(form as { headers?: Record<string, string> }).headers, ...mark } };
        expect(await failure(feeds.markAsRead('a1'))).toBeNull();
      }
    }
  });

  it('page HTML de FreshRSS lui-même (maintenance) : échec aussi, mais pas le portail', async () => {
    answer = { data: LOGIN, headers: { [MARK]: '1' } };
    const err = await failure(feeds.markAsRead('a1'));
    expect(isNetworkFailure(err)).toBe(true);
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['majuscules, sans doctype', '<HTML><HEAD><TITLE>Wi-Fi</TITLE></HEAD></HTML>'],
    ['espaces et marque d’ordre des octets', '\uFEFF\n  <!doctype html><title>x</title>'],
    ['commentaire en tête', '<!-- portail -->\n<html></html>'],
    ['XHTML', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"></html>'],
    ['simple renvoi (Wi-Fi d’hôtel)', '<script>location.href="http://login.hotel/"</script>'],
  ])('page reconnue : %s', async (_name, data) => {
    answer = { data };
    expect(await failure(feeds.markAsRead('a1'))).not.toBeNull();
  });

  it('une image attendue, une page reçue : pas gardée comme image', async () => {
    answer = { data: new Blob([LOGIN], { type: 'text/html; charset=utf-8' }) };
    expect(await failure(client.get('https://x.example/i.png', { responseType: 'blob' }))).not.toBeNull();
    expect(await failure(fetchFeedIcon('1', 'https://x.example/i.ico'))).not.toBeNull();
    answer = { data: new Blob(['x'], { type: 'image/png' }) };
    expect(await failure(client.get('https://x.example/i.png', { responseType: 'blob' }))).toBeNull();
  });
});

describe('au démarrage, la page du portail n’est pas une réponse de FriRSS', () => {
  it.each([
    ['serveurs', () => getServers()], ['compte', () => getMe()], ['état', () => getAuthStatus()], ['SSO', () => getOidcConfig()],
    ['réglages', () => getPreferences()], ['connexion', () => loginUser('u', 'p')], ['Instapaper', () => saveToInstapaper('https://x.example', 't')],
    ['abonnements', () => feeds.getSubscriptionList()], ['étiquettes', () => feeds.getTagList()], ['compteurs', () => feeds.getUnreadCounts()],
    ['liste', () => feeds.getStreamContents('feed/1')],
  ] as [string, () => Promise<unknown>][])('%s : échec sans réponse, et le portail est interrogé', async (_name, read) => {
    answer = { data: LOGIN };
    const err = await failure(read());
    expect((err as { response?: unknown }).response).toBeUndefined();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/status');
  });

  it('les réponses de FriRSS passent, même quand un texte ressemble à une page', async () => {
    answer = { data: { servers: [{ id: 1, name: '<html>' }] } };
    expect(await getServers()).toHaveLength(1);
    answer = { status: 204, data: '' };
    expect(await failure(saveToInstapaper('https://x.example', 't'))).toBeNull();
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

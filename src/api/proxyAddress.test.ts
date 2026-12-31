import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';

vi.mock('../stores/authStore', () => ({
  useAuthStore: { getState: () => ({ serverUrl: 'https://rss.example', activeServerId: '3', backendToken: 'jwt', logout: vi.fn() }) },
}));

import client from './client';
import { cameFromOutside, __resetUpstreamMarkForTests } from '../lib/upstreamMark';
import { fetchStreamPage, getStarredItems, getSubscriptionList, getUnreadCounts, getStreamContents } from './feeds';

/*
 * Firefox en mode « hors connexion » : une réponse gardée se ressert telle
 * quelle, sans revalidation, quels que soient ses en-têtes, et l'adresse est la
 * seule clé (aucun `Vary`). `/api/proxy` n'en avait qu'une pour tout. Ce mode
 * met `navigator.onLine` à faux.
 */
const store = new Map<string, unknown>();
/** Le navigateur ressert sans revalider ; le réseau répond ou non, à part. */
const net = { online: true, works: true };
const asked: InternalAxiosRequestConfig[] = [];
const answerFor = (target: string): unknown => {
  if (target.includes('/subscription/list')) return { subscriptions: [{ id: 'feed/1', title: 'Flux', categories: [] }] };
  if (target.includes('/unread-count')) return { unreadcounts: [{ id: 'feed/1', count: 2 }] };
  return { items: [{ id: 'a' }], continuation: 'suite' };
};
let gate: Promise<void> | null = null;
const browser = async (config: InternalAxiosRequestConfig) => {
  asked.push(config);
  const address = axios.getUri(config);
  const held = config.method === 'get' && !net.online && store.has(address);
  if (gate) await gate;
  if (held) return { data: store.get(address), status: 200, statusText: 'OK', headers: {}, config };
  if (!net.works) throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, config);
  const data = answerFor(String(config.headers['X-Proxy-Target']));
  if (config.method === 'get') store.set(address, data);
  return { data, status: 200, statusText: 'OK', headers: {}, config };
};
const addresses = () => asked.map((c) => axios.getUri(c));
const list = () => getStreamContents('feed/1', 50, null, null);
const adapter = client.defaults.adapter;
beforeEach(() => {
  client.defaults.adapter = browser as never; store.clear(); asked.length = 0; gate = null;
  Object.assign(net, { online: true, works: true });
  vi.stubGlobal('navigator', { get onLine() { return net.online; } });
});
afterEach(() => { client.defaults.adapter = adapter; vi.unstubAllGlobals(); });
const cut = () => { net.online = false; net.works = false; };

describe('client — hors connexion, une réponse gardée ne répond pas à une autre demande', () => {
  it('coupé du réseau, chaque lecture échoue : les listes gardées par FriRSS prennent le relais', async () => {
    await getSubscriptionList(); await getUnreadCounts(); await list();
    cut();
    await expect(getSubscriptionList()).rejects.toThrow('Network Error');
    await expect(getUnreadCounts()).rejects.toThrow('Network Error');
    await expect(list()).rejects.toThrow('Network Error');
  });

  it('app ouverte déjà coupée, réponse gardée par une version précédente : elle ne ressort pas', async () => {
    store.set('/api/proxy', { subscriptions: [] });
    cut();
    await expect(list()).rejects.toThrow('Network Error');
  });

  it('la même demande répétée, dans la même milliseconde : deux adresses', async () => {
    net.online = false;
    await Promise.all([getUnreadCounts(), getUnreadCounts()]);
    expect(new Set(addresses()).size).toBe(2);
  });

  it('coupé, revenu, recoupé : chaque lecture suit l’état du moment', async () => {
    await list(); cut(); await list().catch(() => {});
    Object.assign(net, { online: true, works: true }); await list();
    cut(); await expect(list()).rejects.toThrow('Network Error');
    expect(addresses().map((a) => a === '/api/proxy')).toEqual([true, false, true, false]);
  });

  it('coupure pendant une lecture en route : sa réponse arrive, la suivante a son adresse', async () => {
    let open = () => {}; gate = new Promise<void>((r) => { open = r; });
    const going = getUnreadCounts();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    net.online = false; const next = getSubscriptionList();
    await vi.waitFor(() => expect(asked).toHaveLength(2)); open();
    expect(await going).toEqual([{ id: 'feed/1', count: 2 }]);
    expect((await next)[0].id).toBe('feed/1');
    expect(addresses()[0]).toBe('/api/proxy'); expect(addresses()[1]).not.toBe('/api/proxy');
  });

  it('« hors ligne » annoncé à tort : la lecture part quand même et aboutit', async () => {
    net.online = false;
    expect((await list())!.items).toHaveLength(1);
    expect((await getUnreadCounts())).toEqual([{ id: 'feed/1', count: 2 }]);
  });

  it('« en ligne » annoncé trop tôt : la lecture échoue, puis aboutit', async () => {
    await getUnreadCounts(); cut(); net.online = true;
    await expect(list()).rejects.toThrow('Network Error');
    net.works = true; expect((await list())!.items).toHaveLength(1);
  });

  it('coupé du réseau, la liste affichée a aussi une adresse jamais vue', async () => {
    net.online = false; await getStreamContents('feed/1', 50, null, null, { shown: true });
    expect(addresses()[0]).toMatch(/^\/api\/proxy\?n=[a-z0-9]+$/);
  });

  it('rien de la cible ni du compte dans l’adresse, la cible entière dans l’en-tête', async () => {
    net.online = false; await getStreamContents('feed/1', 50, 'suite', null);
    expect(addresses()[0]).toMatch(/^\/api\/proxy\?n=[a-z0-9]+$/);
    const target = new URL(String(asked[0].headers['X-Proxy-Target']));
    expect([target.origin, target.searchParams.get('n'), target.searchParams.get('c')]).toEqual(['https://rss.example', '50', 'suite']);
  });
});

describe('client — en ligne, deux adresses fixes', () => {
  // Chromium fait attendre l'une derrière l'autre les lectures d'une même
  // adresse. La liste affichée a la sienne : elle n'attend plus les compteurs.
  // Pas plus de deux : les autres connexions restent libres pour les gestes.
  it('la liste affichée à part, tout le reste à l’adresse nue', async () => {
    await Promise.all([getSubscriptionList(), getUnreadCounts(), getStreamContents('feed/1', 50, 'suite', null)]);
    expect(addresses()).toEqual(['/api/proxy', '/api/proxy', '/api/proxy']);
    asked.length = 0;
    const shown = { shown: true };
    await getStreamContents('feed/1', 50, null, null, shown);
    await getStreamContents('feed/2', 50, null, null, { ...shown, cacheOnly: true });
    await getStreamContents('feed/3', 50, null, null, { ...shown, order: 'published' });
    await getStarredItems(50, null, false, 'newest', true);
    await fetchStreamPage('feed/1', 1000);
    expect(new Set(addresses())).toEqual(new Set(['/api/proxy?list']));
    asked.length = 0;
    await getUnreadCounts();
    await getStreamContents('feed/1', 50, 'suite', null);
    expect(new URL(String(asked[1].headers['X-Proxy-Target'])).searchParams.get('c')).toBe('suite');
  });

  it('navigateur qui ne dit rien de sa connexion : adresse nue', async () => {
    vi.stubGlobal('navigator', {}); await getUnreadCounts();
    vi.stubGlobal('navigator', undefined); await getUnreadCounts();
    expect(addresses()).toEqual(['/api/proxy', '/api/proxy']);
  });

  it('une écriture garde l’adresse nue, même hors connexion', async () => {
    net.online = false; await client.post('https://rss.example/x', 'a=1');
    expect(addresses()).toEqual(['/api/proxy']);
  });
});

// Un navigateur se dit parfois hors connexion à tort : la lecture aboutit, et sa
// marque dit que ce serveur marque ses réponses. Sans elle, le 401 d'un portail
// passait ensuite pour un refus de FreshRSS.
describe('client — la marque d’une réponse compte aussi avec une adresse numérotée', () => {
  const answering = (status: number) => (async (config: InternalAxiosRequestConfig) => {
    const response = { data: { items: [] }, status, statusText: '', headers: { 'x-frirss-upstream': '1' }, config };
    if (status >= 400) throw new AxiosError('refus', AxiosError.ERR_BAD_REQUEST, config, null, response);
    return response;
  }) as never;

  it.each([200, 503])('réponse %i marquée, lue avec `onLine` faux', async (status) => {
    __resetUpstreamMarkForTests();
    net.online = false;
    client.defaults.adapter = answering(status);
    await getUnreadCounts().catch(() => {});
    expect(cameFromOutside({ status: 401, headers: {} })).toBe(true);
    __resetUpstreamMarkForTests();
  });
});

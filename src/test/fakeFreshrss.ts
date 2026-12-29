/**
 * Un FreshRSS en mémoire derrière `api/client`, pour les tests qui ont besoin
 * que listes, relevés, compteurs et marquages se répondent. Il suit
 * `p/api/greader.php` : identifiant d'entrée = instant d'insertion en
 * microsecondes, listes dans cet ordre, `ts` comparé à cet identifiant.
 */
export interface FakeEntry { id: string; feed: string; read: boolean; published: number; labels: string[] }

const READ = 'user/-/state/com.google/read';
const hexId = (id: string) => `tag:google.com,2005:reader/item/${BigInt(id).toString(16).padStart(16, '0')}`;
const decimal = (id: string) => (id.includes('/') ? BigInt(`0x${id.slice(id.lastIndexOf('/') + 1)}`).toString() : id);

export class FakeFreshrss {
  entries: FakeEntry[] = [];
  /** Catégorie (son étiquette) de chaque flux. */
  categories: Record<string, string> = {};
  labels: string[] = [];
  /** Chaque « tout lu » reçu, avec sa borne. */
  marks: { stream: string; ts: string | null }[] = [];
  /** Ce qui échoue, par morceau d'adresse. */
  failing = new Set<string>();
  /** Appelé avant chaque réponse : de quoi faire arriver un article en plein vol, ou refuser en levant une erreur. */
  before: (path: string, params: Record<string, unknown>) => void | Promise<void> = () => {};

  /** Un article arrive à la seconde `at` : son identifiant d'entrée, et sa date sauf si `more` en donne une autre. */
  add(at: number, feed: string, more: Partial<FakeEntry> = {}): string {
    const id = `${1_700_000_000 + at}000000`;
    this.entries.push({ id, feed, read: false, published: 1_700_000_000 + at, labels: [], ...more });
    return hexId(id);
  }

  unread(): number[] {
    return this.entries.filter((e) => !e.read).map((e) => Number(BigInt(e.id) / 1_000_000n) - 1_700_000_000).sort((a, b) => a - b);
  }

  private in(stream: string, e: FakeEntry): boolean {
    if (stream.startsWith('feed/')) return e.feed === stream;
    if (stream.startsWith('user/-/label/')) return this.categories[e.feed] === stream || e.labels.includes(stream);
    if (stream.endsWith('/starred')) return false;
    return true;
  }

  private page(stream: string, params: Record<string, unknown>) {
    const asc = params.r === 'o';
    const n = Number(params.n ?? 20);
    const rows = this.entries
      .filter((e) => this.in(stream, e) && !(params.xt === READ && e.read))
      .sort((a, b) => (BigInt(a.id) < BigInt(b.id) === asc ? -1 : 1))
      .filter((e) => !params.c || (asc ? BigInt(e.id) > BigInt(String(params.c)) : BigInt(e.id) < BigInt(String(params.c))));
    return { rows: rows.slice(0, n), continuation: rows.length > n ? rows[n - 1].id : undefined };
  }

  private item(e: FakeEntry) {
    return {
      id: hexId(e.id), title: `a${e.id}`, published: e.published, summary: { content: '' },
      origin: { streamId: e.feed, title: e.feed }, categories: [...(e.read ? [READ] : []), ...e.labels],
    };
  }

  private async answer(url: string, params: Record<string, unknown>, body?: URLSearchParams): Promise<unknown> {
    const path = url.split('/reader/api/0')[1] ?? url;
    await this.before(path, params);
    if ([...this.failing].some((f) => path.includes(f))) throw Object.assign(new Error('502'), { response: { status: 502 } });
    if (path.startsWith('/stream/contents/')) {
      const { rows, continuation } = this.page(decodeURIComponent(path.slice('/stream/contents/'.length)), params);
      return { items: rows.map((e) => this.item(e)), continuation };
    }
    if (path === '/stream/items/ids') {
      const { rows, continuation } = this.page(String(params.s), params);
      return { itemRefs: rows.map((e) => ({ id: e.id })), continuation };
    }
    if (path === '/stream/items/contents') {
      const ids = new Set((body?.getAll('i') ?? []).map(decimal));
      return { items: this.entries.filter((e) => ids.has(e.id)).map((e) => this.item(e)) };
    }
    if (path === '/unread-count') {
      const counts: Record<string, number> = {};
      for (const e of this.entries) if (!e.read) for (const key of [e.feed, this.categories[e.feed], ...e.labels]) if (key) counts[key] = (counts[key] ?? 0) + 1;
      return { unreadcounts: Object.entries(counts).map(([id, count]) => ({ id, count })) };
    }
    if (path === '/tag/list') return { tags: this.labels.map((id) => ({ id, type: 'tag' })) };
    if (path === '/subscription/list') return { subscriptions: [] };
    if (path === '/mark-all-as-read') {
      const stream = body!.get('s')!;
      const ts = body!.get('ts');
      this.marks.push({ stream, ts });
      // `ts` absent ou nul : FreshRSS prend l'instant présent.
      for (const e of this.entries) if (this.in(stream, e) && (!Number(ts ?? 0) || BigInt(e.id) <= BigInt(ts!))) e.read = true;
      return 'OK';
    }
    if (path === '/edit-tag') {
      const ids = new Set(body!.getAll('i').map(decimal));
      for (const e of this.entries) if (ids.has(e.id)) { if (body!.get('a') === READ) e.read = true; if (body!.get('r') === READ) e.read = false; }
      return 'OK';
    }
    throw new Error(`adresse inconnue : ${path}`);
  }

  client = {
    get: async (url: string, config: { params?: Record<string, unknown>; headers?: Record<string, string> } = {}) =>
      (config.headers?.['X-Cache-Only'] ? { status: 204, data: '' } : { status: 200, data: await this.answer(url, config.params ?? {}) }),
    post: async (url: string, body: URLSearchParams) => ({ status: 200, data: await this.answer(url, {}, body) }),
  };
}

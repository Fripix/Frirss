// Une base IndexedDB factice pour `offlineStore` : jsdom n'en a pas. Les
// transactions s'exécutent dans l'ordre de leur création, une par tour, comme
// celles d'un même magasin ; chaque écriture demandée est comptée.
interface Rec { key: string; cachedAt?: number }
type Handler = (() => void) | null;
interface Req { result: unknown; onsuccess: Handler; onerror: Handler }

export class FakeDb {
  stores: Record<string, Map<string, Rec>> = { lists: new Map(), subs: new Map(), actions: new Map() };
  closed = false;
}

export const fakeIdb = {
  db: new FakeDb(),
  /** Écritures demandées : `actions.put x`, `lists.delete x`. */
  ops: [] as string[],
  /** Transactions ouvertes. */
  transactions: 0,
  /** Transactions validées d'emblée (`commit`). */
  committed: 0,
  /** Les transactions créées tant que c'est vrai échouent (stockage plein). */
  failing: false,
  unavailable: false,
  /** Un enregistrement que le stockage refuse : sa transaction est annulée en entier. */
  refuses: null as ((rec: Rec) => boolean) | null,
  reset(): void {
    Object.assign(fakeIdb, { db: new FakeDb(), ops: [], transactions: 0, committed: 0, failing: false, unavailable: false, refuses: null });
  },
  /** Le navigateur efface le stockage : la connexion se ferme, la base repart vide. */
  wipe(): void {
    fakeIdb.db.closed = true;
    fakeIdb.db = new FakeDb();
  },
};

let previous: Promise<void> = Promise.resolve();

/** À donner à `vi.doMock('./idbConnection', …)`, après `vi.resetModules()`. */
export const fakeConnection = {
  cachedConnection: () => ({
    get: async () => {
      if (fakeIdb.unavailable) throw new Error('IndexedDB unavailable');
      return fakeIdb.db;
    },
    reset: () => {},
  }),
  transactionOn: (_conn: unknown, db: FakeDb) => {
    if (db.closed) throw new DOMException('closed', 'InvalidStateError');
    fakeIdb.transactions++;
    const work: (() => void)[] = [];
    const failing = fakeIdb.failing;
    const t = {
      oncomplete: null as Handler,
      onabort: null as Handler,
      onerror: null as Handler,
      commit: () => { fakeIdb.committed++; },
      objectStore: (name: string) => {
        const records = db.stores[name];
        const request = (run: () => unknown): Req => {
          const req: Req = { result: undefined, onsuccess: null, onerror: null };
          work.push(() => { req.result = run(); req.onsuccess?.(); });
          return req;
        };
        const write = (op: string, key: string, run: () => unknown) => {
          fakeIdb.ops.push(`${name}.${op} ${key}`);
          return request(run);
        };
        const store = {
          transaction: t,
          get: (key: string) => request(() => structuredClone(records.get(key))),
          getAll: () => request(() => [...records.keys()].sort().map((k) => structuredClone(records.get(k)))),
          put: (rec: Rec) => {
            const copy = structuredClone(rec); // copié à la demande, comme le vrai
            const refused = !!fakeIdb.refuses?.(copy);
            return write('put', rec.key, () => {
              if (refused) throw new DOMException('plein', 'QuotaExceededError');
              records.set(copy.key, copy);
            });
          },
          delete: (key: string) => write('delete', key, () => records.delete(key)),
          clear: () => write('clear', '', () => records.clear()),
          openCursor: (range?: { lower: string; upper: string }) => {
            const req: Req = { result: null, onsuccess: null, onerror: null };
            let keys: string[] | null = null;
            const step = () => {
              keys ??= [...records.keys()].sort().filter((k) => !range || (k >= range.lower && k <= range.upper)); // relevées à l'exécution, pas à la demande
              const key = keys.shift();
              req.result = key === undefined ? null : {
                primaryKey: key,
                value: structuredClone(records.get(key)),
                delete: () => write('delete', key, () => records.delete(key)),
                update: (rec: Rec) => store.put(rec),
                continue: () => { work.push(step); },
              };
              req.onsuccess?.();
            };
            work.push(step);
            return req;
          },
        };
        return store;
      },
    };
    previous = previous.then(() => new Promise((resolve) => {
      setTimeout(() => {
        if (failing || db.closed) t.onabort?.();
        else {
          const before = Object.entries(db.stores).map(([name, records]) => [name, [...records]] as const);
          let refused = false;
          try {
            // Une demande peut en ajouter d'autres depuis son `onsuccess`.
            for (let i = 0; i < work.length; i++) work[i]();
          } catch (err) {
            if ((err as DOMException).name !== 'QuotaExceededError') throw err;
            refused = true;
            for (const [name, records] of before) {
              db.stores[name].clear();
              for (const [key, rec] of records) db.stores[name].set(key, rec);
            }
          }
          if (refused) t.onabort?.();
          else t.oncomplete?.();
        }
        resolve();
      });
    }));
    return t;
  },
};

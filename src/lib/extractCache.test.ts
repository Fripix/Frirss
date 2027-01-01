import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ExtractRecord } from './extractStore';

// Le magasin IndexedDB remplacé par une table en mémoire : ce qui est testé
// ici, c'est la politique du cache (quoi servir, quoi garder), pas IndexedDB.
const rows = new Map<string, ExtractRecord>();
vi.mock('./extractStore', async (importActual) => {
  const actual = await importActual<typeof import('./extractStore')>();
  return {
    ...actual,
    dbGet: async (id: string) => rows.get(id),
    dbPut: async (rec: ExtractRecord) => { rows.set(rec.id, rec); },
    dbRecent: async (limit: number) => [...rows.values()].sort((a, b) => b.cachedAt - a.cachedAt).slice(0, limit),
    dbEvictOlderThan: async (cutoff: number) => {
      for (const [id, rec] of rows) if (rec.cachedAt < cutoff && !rec.pinned) rows.delete(id);
    },
    dbDeleteUnpinned: async (ids: string[]) => ids.filter((id) => !rows.get(id)?.pinned && (rows.delete(id), true)),
  };
});

const extractFullContent = vi.fn();
vi.mock('../utils/extractContent', () => ({ extractFullContent: (url: string) => extractFullContent(url) }));

const { revalidateIfStale, getExtract, getOutdatedExtract, putExtract, peekExtract, hydrateExtractCache, dropExtracts } = await import('./extractCache');
const { EXTRACT_VERSION } = await import('./extractVersion');

const body = { title: 'T', content: '<p>fragment</p>', excerpt: '', byline: '', siteName: '', length: 8 };
/** Un extrait gardé avant la version courante de l'extraction (sans tampon, comme avant A-2). */
const outdated = (id: string, pinned = false): ExtractRecord => ({ ...body, id, cachedAt: Date.now(), pinned, ...(pinned ? { pinScopes: ['u@s'] } : {}) });

afterEach(() => { vi.unstubAllGlobals(); });

// A-2 (campagne 1.9.0) : l'avis tronqué d'avant L-04/A-1 restait servi tant
// qu'il était en cache — 30 jours, et sans limite pour un article épinglé.
describe('extractCache — version de l’extraction', () => {
  it('ne sert plus, en ligne, un extrait d’une version antérieure', async () => {
    rows.set('a1', outdated('a1'));
    expect(await getExtract('a1')).toBeUndefined();
  });

  it('le sert encore hors ligne : mieux qu’aucun article', async () => {
    rows.set('a2', outdated('a2', true));
    vi.stubGlobal('navigator', { onLine: false });
    expect((await getExtract('a2'))?.content).toBe('<p>fragment</p>');
    // …sans le promouvoir en mémoire, d'où il serait resservi une fois en ligne.
    expect(peekExtract('a2')).toBeUndefined();
  });

  it('garde l’extrait épinglé jusqu’à ce qu’un nouveau le remplace, épinglage compris', async () => {
    rows.set('a3', outdated('a3', true));
    await getExtract('a3');
    expect(rows.get('a3')).toBeDefined();
    await putExtract('a3', { ...body, content: '<p>avis complet</p>' });
    expect(rows.get('a3')).toMatchObject({ pinned: true, pinScopes: ['u@s'], extractVersion: EXTRACT_VERSION });
    expect((await getExtract('a3'))?.content).toBe('<p>avis complet</p>');
  });

  it('ne réchauffe pas la mémoire avec un extrait d’une version antérieure', async () => {
    rows.set('a4', outdated('a4'));
    rows.set('a5', { ...outdated('a5'), extractVersion: EXTRACT_VERSION });
    await hydrateExtractCache();
    expect(peekExtract('a4')).toBeUndefined();
    expect(peekExtract('a5')).toBeDefined();
  });

  it('réextrait un extrait d’une version antérieure même récent, et le retamponne', async () => {
    rows.set('a6', outdated('a6'));
    extractFullContent.mockResolvedValueOnce(body); // même texte : seule la fraîcheur bouge
    await revalidateIfStale('a6', 'https://example.com/a6');
    expect(extractFullContent).toHaveBeenCalledWith('https://example.com/a6');
    expect(rows.get('a6')?.extractVersion).toBe(EXTRACT_VERSION);
  });
});

// M-03 (campagne 1.9.0, second round) : un favori épinglé dont la page ne
// s'extrait plus perdait son article complet en ligne — l'extrait d'une
// version antérieure n'était plus servi, et l'échec de la réextraction ne s'y
// repliait pas. Le repli vaut pour toute version antérieure, quel qu'en soit
// le numéro.
describe('extractCache — repli sur un extrait d’une version antérieure (M-03)', () => {
  it('rend, en ligne, l’extrait d’une version antérieure, sans tampon ou tamponné, sans le promouvoir en mémoire', async () => {
    rows.set('o1', outdated('o1', true));
    rows.set('o2', { ...outdated('o2'), content: '<p>v précédente</p>', extractVersion: EXTRACT_VERSION - 1 });
    expect((await getOutdatedExtract('o1'))?.content).toBe('<p>fragment</p>');
    expect((await getOutdatedExtract('o2'))?.content).toBe('<p>v précédente</p>');
    expect(peekExtract('o1')).toBeUndefined();
    expect(peekExtract('o2')).toBeUndefined();
  });

  it('ne rend rien pour un extrait courant (getExtract le sert) ni pour un article jamais extrait', async () => {
    rows.set('o3', { ...outdated('o3'), extractVersion: EXTRACT_VERSION });
    expect(await getOutdatedExtract('o3')).toBeUndefined();
    expect(await getOutdatedExtract('absent')).toBeUndefined();
  });
});

// La langue de la page (idée I4, campagne 1.11.5-r3) : gardée avec l'extrait,
// rendue à la relecture. Un extrait gardé avant elle n'en a pas, et la prend
// à sa prochaine revalidation, même quand le texte n'a pas changé.
describe('extractCache — la langue de la page', () => {
  it('la garde avec l’extrait et la rend, depuis IndexedDB comme depuis la mémoire', async () => {
    await putExtract('l1', { ...body, lang: 'en' });
    expect(rows.get('l1')?.lang).toBe('en');
    expect(peekExtract('l1')?.lang).toBe('en');
    await hydrateExtractCache();
    rows.set('l2', { ...rows.get('l1')!, id: 'l2' });
    expect((await getExtract('l2'))?.lang).toBe('en');
  });

  it('un extrait gardé sans langue se relit sans clé `lang`', async () => {
    rows.set('l3', { ...outdated('l3'), extractVersion: EXTRACT_VERSION });
    const out = await getExtract('l3');
    expect(out?.content).toBe('<p>fragment</p>');
    expect(out).not.toHaveProperty('lang');
  });

  it('la revalidation ajoute la langue arrivée depuis, même au texte inchangé', async () => {
    rows.set('l4', { ...outdated('l4'), extractVersion: EXTRACT_VERSION, cachedAt: 0 });
    extractFullContent.mockResolvedValueOnce({ ...body, lang: 'de' });
    await revalidateIfStale('l4', 'https://example.com/l4');
    expect(rows.get('l4')?.lang).toBe('de');
    expect(peekExtract('l4')?.lang).toBe('de');
  });
});

// Après un mois hors ligne, relancer l'app effaçait les seuls articles
// complets à lire, alors que les listes, elles, restaient.
describe('extractCache — l’éviction des 30 jours attend le réseau', () => {
  const old = Date.now() - 31 * 24 * 60 * 60 * 1000;

  it('ne retire rien hors ligne, et retire en ligne', async () => {
    rows.set('e1', { ...outdated('e1'), cachedAt: old });
    rows.set('e2', { ...outdated('e2', true), cachedAt: old });
    vi.stubGlobal('navigator', { onLine: false });
    await hydrateExtractCache();
    expect(rows.has('e1')).toBe(true);
    vi.stubGlobal('navigator', { onLine: true });
    await hydrateExtractCache();
    expect(rows.has('e1')).toBe(false);
    expect(rows.has('e2')).toBe(true);
  });

  it('hors ligne réglé sur 90 jours : ils restent 90 jours', async () => {
    rows.set('e3', { ...outdated('e3'), cachedAt: old });
    await hydrateExtractCache(90);
    expect(rows.has('e3')).toBe(true);
  });
});

// Un favori gardé entier était remplacé, douze heures plus tard, par les trois
// lignes que la page montre une fois devenue payante, ou par « page
// introuvable » servi en 200.
describe('extractCache — un texte bien plus court ne remplace pas l’article gardé', () => {
  const words = (n: number, w = 'mot') => `<p>${Array(n).fill(w).join(' ')}</p>`;
  const kept = (id: string, content = words(600)): ExtractRecord => ({ ...outdated(id, true), content, extractVersion: EXTRACT_VERSION, cachedAt: 0 });
  const revalidate = async (id: string, content: string) => {
    extractFullContent.mockResolvedValueOnce({ ...body, content });
    await revalidateIfStale(id, `https://example.com/${id}`);
    return rows.get(id)!;
  };

  it('garde l’article entier, et ne redemande pas la page à chaque ouverture', async () => {
    const full = words(600);
    rows.set('p1', kept('p1'));
    expect((await revalidate('p1', words(60))).content).toBe(full);
    expect(peekExtract('p1')?.content).not.toBe(words(60));
    extractFullContent.mockClear();
    await revalidateIfStale('p1', 'https://example.com/p1');
    expect(extractFullContent).not.toHaveBeenCalled();
    expect(rows.get('p1')).toMatchObject({ pinned: true, pinScopes: ['u@s'] });
  });

  it.each([
    ['corrigé, un peu plus court', words(600), words(500)],
    ['plus long', words(600), words(900)],
    ['le même texte dans moins de balises', `<div class="${'x'.repeat(4000)}">${words(200)}</div>`, words(200)],
    ['une brève dont une phrase part', words(20), words(8)],
    ['un article en images, sans texte', '<img src="a"><img src="b">', '<img src="a">'],
  ])('prend quand même la nouvelle version : %s', async (_n, before, after) => {
    rows.set('p2', kept('p2', before));
    expect((await revalidate('p2', after)).content).toBe(after);
  });

  // Une nouvelle version de l'extraction réextrait tout : la page devenue
  // payante remplaçait l'article même sans l'ouvrir. Mais elle a pu ranger un
  // article mal extrait : elle ne cède qu'à une perte presque totale.
  it('un extrait d’une ancienne extraction cède la place, sauf à trois lignes', async () => {
    const old = { ...kept('p3'), extractVersion: EXTRACT_VERSION - 1 };
    rows.set('p3', old);
    const shown = await putExtract('p3', { ...body, content: words(60) }, { pinned: true, scope: 'u@s' });
    expect(shown.content).toBe(words(600));
    expect(rows.get('p3')).toMatchObject({ content: words(600), extractVersion: EXTRACT_VERSION, pinned: true });
    expect((await getExtract('p3'))?.content).toBe(words(600));
    rows.set('p4', { ...old, id: 'p4' });
    expect((await putExtract('p4', { ...body, content: words(300) })).content).toBe(words(300));
  });

  it('épinglé pendant la réextraction : l’épingle reste', async () => {
    for (const [id, after] of [['p5', words(60)], ['p6', words(600)]] as const) {
      rows.set(id, { ...kept(id), pinned: false, pinScopes: undefined });
      extractFullContent.mockImplementationOnce(async () => {
        rows.set(id, { ...rows.get(id)!, pinned: true, pinScopes: ['u@s'] });
        return { ...body, content: after };
      });
      await revalidateIfStale(id, `https://example.com/${id}`);
      expect(rows.get(id)).toMatchObject({ pinned: true, pinScopes: ['u@s'] });
    }
  });
});

// La mémoire se remplissait du plus récent au plus ancien, et retire la
// première entrée : au premier article de plus, le plus récent partait.
describe('extractCache — mémoire pleine', () => {
  it('le plus ancien part, pas le plus récent', async () => {
    rows.clear();
    const now = Date.now();
    for (let i = 0; i < 80; i++) rows.set(`m${i}`, { ...body, id: `m${i}`, cachedAt: now - i * 1000, pinned: false, extractVersion: EXTRACT_VERSION });
    await hydrateExtractCache();
    await putExtract('neuf', body);
    expect(peekExtract('neuf')).toBeDefined();
    expect(peekExtract('m0')).toBeDefined();
    expect(peekExtract('m79')).toBeUndefined();
  });
});

// Gardé en mémoire, un extrait rendu passait pour rangé : la préparation
// suivante ne le remettait pas, et il manquait hors ligne après un rechargement.
describe('extractCache — extraits que le choix hors ligne ne garde plus', () => {
  it('partent du stockage et de la mémoire, sauf un favori épinglé', async () => {
    await putExtract('d1', body);
    await putExtract('d2', body, { pinned: true, scope: '7@1' });
    await dropExtracts(['d1', 'd2']);
    expect([rows.has('d1'), peekExtract('d1')]).toEqual([false, undefined]);
    expect([rows.has('d2'), !!peekExtract('d2')]).toEqual([true, true]);
  });
});

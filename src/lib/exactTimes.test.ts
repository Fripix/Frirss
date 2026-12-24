// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import { exactTimesTip } from './exactTimes';
import { formatExactDate } from '../utils/exactDate';

// Un `t` de test : la clé, puis la date injectée.
const t = ((k: string, o?: { date?: string }) => `${k}|${o?.date}`) as unknown as TFunction;

/*
 * La liste n'affiche que « il y a 2 h » : la date exacte, et le moment où
 * FreshRSS a reçu l'article, ne se lisaient nulle part. La bulle donne les deux.
 */
describe('exactTimesTip — l’heure exacte au survol', () => {
  // 1700000000 s : l'id d'un article FreshRSS est l'instant de réception en µs.
  const received = 1700000000;
  const published = (received - 3600) * 1000;

  it('donne la publication puis la réception, sur deux lignes', () => {
    const tip = exactTimesTip({ id: `${received}000000`, published }, t, 'fr');
    expect(tip).toBe(
      `articleList.publishedAt|${formatExactDate(published, 'fr')}\n`
      + `articleList.receivedAt|${formatExactDate(received * 1000, 'fr')}`,
    );
  });

  it('omet la réception quand l’identifiant n’est pas un horodatage', () => {
    const tip = exactTimesTip({ id: 'pas-un-horodatage', published }, t, 'fr');
    expect(tip).toBe(`articleList.publishedAt|${formatExactDate(published, 'fr')}`);
    expect(tip).not.toContain('\n');
  });

  it('suit la langue demandée', () => {
    const en = exactTimesTip({ id: 'x', published }, t, 'en');
    const fr = exactTimesTip({ id: 'x', published }, t, 'fr');
    expect(en).not.toBe(fr);
  });
});

// Une ligne gardée hors ligne avant le correctif peut porter une date hors
// limites ; un identifiant géant donne une réception hors limites. La bulle
// omet la ligne illisible au lieu de lever une exception.
describe('exactTimesTip — dates hors limites', () => {
  it('omet la publication illisible, garde la réception', () => {
    const tip = exactTimesTip({ id: '1700000000000000', published: 8_640_009_504_000_000 }, t, 'fr');
    expect(tip).toBe(`articleList.receivedAt|${formatExactDate(1_700_000_000_000, 'fr')}`);
  });

  it('omet une réception hors limites', () => {
    const tip = exactTimesTip({ id: 'tag:google.com,2005:reader/item/ffffffffffffffff', published: 1_700_000_000_000 }, t, 'fr');
    expect(tip).toBe(`articleList.publishedAt|${formatExactDate(1_700_000_000_000, 'fr')}`);
  });

  it('rien de lisible : une bulle vide, sans exception', () => {
    expect(exactTimesTip({ id: 'x', published: Number.NaN }, t, 'fr')).toBe('');
  });
});

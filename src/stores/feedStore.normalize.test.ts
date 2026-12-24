// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { normalizeArticle } from './feedStore';

/*
 * Les titres d'articles arrivent de FreshRSS avec `& < >` en pleine chasse ;
 * un article sans titre garde un titre vide (libellé posé au rendu).
 */
describe('normalizeArticle', () => {
  it('rend & aux titres et aux noms de flux', () => {
    const a = normalizeArticle({ id: 'x', title: 'Black Friday ＆ Cyber Monday', origin: { streamId: 'feed/1', title: 'r／selfhosted' } } as never);
    expect(a.title).toBe('Black Friday & Cyber Monday');
    expect(a.source).toBe('r/selfhosted');
  });

  // Le libellé « Sans titre » se pose au rendu (`articleTitle`), pas ici :
  // calculé à la normalisation, il restait figé dans le cache mémoire et la
  // liste hors ligne après un changement de langue, et la recherche l'indexait.
  it('un article sans titre garde un titre vide', () => {
    expect(normalizeArticle({ id: 'x', title: '' } as never).title).toBe('');
    expect(normalizeArticle({ id: 'x' } as never).title).toBe('');
  });

  // M-14 (second round 1.9.0) : l'aperçu des cartes retirait les balises sans
  // décoder les entités — « Health &amp; Bioscience » s'affichait tel quel.
  // Même décodeur que l'extrait de recherche (`decodeEntities`).
  it('l’aperçu décode les entités HTML du résumé', () => {
    const a = normalizeArticle({ id: 'x', summary: { content: '<p>Health &amp; Bioscience, AT&amp;T&#8217;s &eacute;t&eacute;</p>' } } as never);
    expect(a.summary).toBe('Health & Bioscience, AT&T’s été');
  });

  it('une entité de balise reste du texte', () => {
    const a = normalizeArticle({ id: 'x', summary: { content: '<p>Vec&lt;String&gt; en <b>Rust</b>.</p>' } } as never);
    expect(a.summary).toBe('Vec<String> en Rust.');
  });
});

/*
 * Une date que `Date` ne sait pas porter (au-delà de l'an 275 760, ou une
 * époque en microsecondes) faisait planter toute l'application : le formateur
 * de la bulle des heures lève `RangeError: Invalid time value`, au rendu de
 * chaque ligne, à chaque rechargement. FreshRSS accepte ces dates telles que
 * le flux les donne. Une date illisible vaut l'heure de réception (lue dans
 * l'identifiant), comme la clé du tri par publication ; les autres, même
 * étranges (an 1, an 9999, époque en millisecondes prise pour des secondes),
 * restent telles quelles.
 */
describe('normalizeArticle — date de publication', () => {
  // L'identifiant greader porte l'instant de réception en microsecondes, en hexadécimal.
  const receivedSec = 1_798_104_794;
  const id = `tag:google.com,2005:reader/item/${(BigInt(receivedSec) * 1_000_000n).toString(16).padStart(16, '0')}`;
  const pub = (published: unknown, itemId = id) => normalizeArticle({ id: itemId, published } as never).published;

  it('une date ordinaire, en secondes, passe en millisecondes', () => {
    expect(pub(1_700_000_000)).toBe(1_700_000_000_000);
  });

  it('au-delà de l’an 275 760 (année signée à six chiffres) : l’heure de réception', () => {
    expect(pub(8_640_009_504_000)).toBe(receivedSec * 1000);
  });

  it('une époque en microsecondes : l’heure de réception', () => {
    expect(pub(1_766_570_000_000_000)).toBe(receivedSec * 1000);
  });

  it('une date absente, nulle ou illisible : l’heure de réception', () => {
    expect(pub(undefined)).toBe(receivedSec * 1000);
    expect(pub(0)).toBe(receivedSec * 1000);
    expect(pub(Number.NaN)).toBe(receivedSec * 1000);
    expect(pub('pas une date')).toBe(receivedSec * 1000);
  });

  it('sans identifiant lisible, l’instant présent, comme avant', () => {
    const before = Date.now();
    const p = pub(8_640_009_504_000, 'pas-un-horodatage');
    expect(p).toBeGreaterThanOrEqual(before);
    expect(p).toBeLessThanOrEqual(Date.now());
  });

  it('un identifiant géant n’apporte pas une réception hors limites', () => {
    const p = pub(undefined, 'tag:google.com,2005:reader/item/ffffffffffffffff');
    expect(Number.isFinite(new Date(p).getTime())).toBe(true);
  });

  it('les dates étranges mais valides restent telles quelles', () => {
    expect(pub(-62_135_596_800)).toBe(-62_135_596_800_000); // an 1
    expect(pub(253_402_300_799)).toBe(253_402_300_799_000); // 31 décembre 9999
    expect(pub(1_700_000_000_000)).toBe(1_700_000_000_000_000); // millisecondes prises pour des secondes (an 55 840)
    expect(pub(8_640_000_000_000)).toBe(8.64e15); // la dernière date que `Date` sait porter
    expect(pub('1700000000')).toBe(1_700_000_000_000); // un nombre en texte, comme avant
  });
});

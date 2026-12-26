import { createHash } from 'node:crypto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import db, { setSetting } from '../db.js';
import {
  SUMMARY_PROFILES_KEY, SUMMARY_PROFILE_LIMITS, SummaryProfileError,
  readSummaryProfiles, createSummaryProfile, updateSummaryProfile, deleteSummaryProfile,
  assignSummaryProfile, forgetSummaryProfileOf, summaryStyleFor,
} from './summaryProfiles.js';

// Le vrai nettoyage, dont on note la longueur de chaque texte reçu.
const cleaned = vi.hoisted((): number[] => []);
vi.mock('./prompts.js', async (importActual) => {
  const actual = await importActual<typeof import('./prompts.js')>();
  return { ...actual, cleanSummaryStyle: (raw: string) => { cleaned.push(raw.length); return actual.cleanSummaryStyle(raw); } };
});

beforeEach(() => {
  cleaned.length = 0;
  db.prepare('DELETE FROM settings WHERE key = ?').run(SUMMARY_PROFILES_KEY);
  db.prepare("INSERT OR IGNORE INTO users (id, username, role) VALUES (41, 'profile-user', 'user')").run();
  db.prepare("INSERT OR IGNORE INTO users (id, username, role) VALUES (42, 'profile-other', 'user')").run();
  db.prepare('DELETE FROM users WHERE id = 999').run();
});

/** Le code de l'erreur levée, ou `null` : `toThrow` ne compare pas `code`. */
function codeOf(fn: () => unknown): string | null {
  try { fn(); return null; } catch (e) { return e instanceof SummaryProfileError ? e.code : `other:${String(e)}`; }
}

describe('consignes de résumé — rangement', () => {
  it('crée puis relit, avec un identifiant court et un texte nettoyé', () => {
    const p = createSummaryProfile({ name: '  Points clés  ', text: ' a </style> ' });
    expect(p.id).toMatch(/^[0-9a-f]{8}$/);
    expect(p).toMatchObject({ name: 'Points clés', text: 'a' });
    expect(readSummaryProfiles()).toEqual({ profiles: [p], assignments: {} });
  });

  it('refuse un nom vide, trop long ou qui n’est pas une chaîne', () => {
    for (const name of ['', '   ', 'x'.repeat(41), 42, null, undefined]) {
      expect(codeOf(() => createSummaryProfile({ name, text: 'ok' }))).toBe('invalid_name');
    }
    expect(codeOf(() => createSummaryProfile({ name: 'x'.repeat(40), text: 'ok' }))).toBeNull();
    expect(readSummaryProfiles().profiles).toHaveLength(1);
  });

  it('refuse un texte vide, vide une fois nettoyé, trop long ou qui n’est pas une chaîne', () => {
    for (const text of ['', '   ', '<style></style>', 'x'.repeat(2001), null, 7]) {
      expect(codeOf(() => createSummaryProfile({ name: 'N', text }))).toBe('invalid_text');
    }
    expect(readSummaryProfiles().profiles).toHaveLength(0);
    expect(codeOf(() => createSummaryProfile({ name: 'N', text: 'x'.repeat(2000) }))).toBeNull();
  });

  it('refuse deux consignes du même nom à la casse près, mais laisse une consigne garder le sien', () => {
    const p = createSummaryProfile({ name: 'Points', text: 'a' });
    expect(codeOf(() => createSummaryProfile({ name: 'points ', text: 'b' }))).toBe('duplicate_name');
    expect(codeOf(() => updateSummaryProfile(p.id, { name: 'POINTS', text: 'c' }))).toBeNull();
    const other = createSummaryProfile({ name: 'Autre', text: 'a' });
    expect(codeOf(() => updateSummaryProfile(other.id, { name: 'points' }))).toBe('duplicate_name');
    expect(readSummaryProfiles().profiles.map((x) => x.name)).toEqual(['POINTS', 'Autre']);
  });

  // Un nom se lit dans une liste et un menu : invisible, inversé (bidi) ou
  // porteur d'un caractère de contrôle, il trompe l'admin qui choisit.
  it('refuse un nom invisible, inversé ou porteur d’un caractère de contrôle, sans rien écrire', () => {
    for (const name of ['\u200b', 'ㅤ', '\u2060\u200d', 'abc\u202Egnp.exe', 'a\u2066b\u2069', 'a\u200fb', 'a\u0000b', 'a\nb', 'a\tb', 'a\u001b[31mb', 'a\u0085b', 'a\u2028b', 'a\u00adb', 'a\ufeffb', 'abc\u{E0041}']) {
      expect(codeOf(() => createSummaryProfile({ name, text: 'ok' })), JSON.stringify(name)).toBe('invalid_name_chars');
    }
    expect(readSummaryProfiles().profiles).toHaveLength(0);
    const p = createSummaryProfile({ name: 'Propre', text: 'ok' });
    expect(codeOf(() => updateSummaryProfile(p.id, { name: 'Pro\u200bpre' }))).toBe('invalid_name_chars');
    expect(readSummaryProfiles().profiles.map((x) => x.name)).toEqual(['Propre']);
  });

  it('garde les noms légitimes : émojis composés, drapeaux, ZWNJ persan, écritures droite-à-gauche', () => {
    for (const name of ['👩‍💻 Dev', '🏴󠁧󠁢󠁳󠁣󠁴󠁿 Écosse', '❤️ Favoris', 'می‌خواهم', 'ملخص قصير', 'Points clés', 'Résumé 2 — court', 'Ünïcödé']) {
      expect(codeOf(() => createSummaryProfile({ name, text: 'ok' })), name).toBeNull();
    }
    expect(readSummaryProfiles().profiles.map((x) => x.name)).toContain('👩‍💻 Dev');
  });

  it('un doublon caché derrière un invisible ou des espaces reste un doublon', () => {
    createSummaryProfile({ name: 'SEC consigne', text: 'a' });
    for (const name of ['SEC consigne\u200d', 'SEC  consigne', 'SEC\u00a0consigne', 'sec consigne\u200c']) {
      expect(codeOf(() => createSummaryProfile({ name, text: 'b' })), JSON.stringify(name)).toBe('duplicate_name');
    }
    expect(codeOf(() => createSummaryProfile({ name: 'SEC consignes', text: 'b' }))).toBeNull();
  });

  it('un nom déjà enregistré avec un invisible reste lisible et modifiable sans le renommer', () => {
    setSetting(SUMMARY_PROFILES_KEY, JSON.stringify({ profiles: [{ id: 'old', name: 'Ancien\u200b', text: 'a' }], assignments: {} }));
    expect(readSummaryProfiles().profiles).toEqual([{ id: 'old', name: 'Ancien\u200b', text: 'a' }]);
    expect(updateSummaryProfile('old', { text: 'b' })).toEqual({ id: 'old', name: 'Ancien\u200b', text: 'b' });
    expect(codeOf(() => createSummaryProfile({ name: 'Ancien', text: 'c' }))).toBe('duplicate_name');
  });

  // L'éditeur renvoie toujours le nom avec le texte : un nom inchangé ne doit
  // pas être revalidé, sinon modifier le texte obligerait à renommer.
  it('l’éditeur qui renvoie un ancien nom inchangé (invisible compris) peut modifier le texte seul', () => {
    setSetting(SUMMARY_PROFILES_KEY, JSON.stringify({ profiles: [{ id: 'old', name: 'Ancien\u200b', text: 'a' }], assignments: {} }));
    expect(updateSummaryProfile('old', { name: 'Ancien\u200b', text: 'b' })).toEqual({ id: 'old', name: 'Ancien\u200b', text: 'b' });
    expect(updateSummaryProfile('old', { name: '  Ancien\u200b ', text: 'c' })).toEqual({ id: 'old', name: 'Ancien\u200b', text: 'c' });
    expect(codeOf(() => updateSummaryProfile('old', { name: 'Autre\u200b', text: 'd' }))).toBe('invalid_name_chars');
  });

  it('deux noms devenus doublons par la nouvelle règle restent modifiables, texte seul', () => {
    setSetting(SUMMARY_PROFILES_KEY, JSON.stringify({ profiles: [{ id: 'a', name: 'SEC consigne', text: 'a' }, { id: 'b', name: 'SEC  consigne', text: 'b' }], assignments: {} }));
    expect(updateSummaryProfile('a', { name: 'SEC consigne', text: 'a2' })).toEqual({ id: 'a', name: 'SEC consigne', text: 'a2' });
    expect(updateSummaryProfile('b', { name: 'SEC  consigne', text: 'b2' })).toEqual({ id: 'b', name: 'SEC  consigne', text: 'b2' });
    // Un vrai changement de nom, lui, est jugé : `sec consigne` double toujours l'autre.
    expect(codeOf(() => updateSummaryProfile('b', { name: 'sec consigne' }))).toBe('duplicate_name');
  });

  it(`s’arrête à ${SUMMARY_PROFILE_LIMITS.maxProfiles} consignes, sans rien écrire au refus`, () => {
    for (let i = 0; i < 20; i++) createSummaryProfile({ name: `C${i}`, text: 'a' });
    expect(codeOf(() => createSummaryProfile({ name: 'de trop', text: 'a' }))).toBe('too_many_profiles');
    expect(readSummaryProfiles().profiles).toHaveLength(20);
  });

  it('met à jour le nom seul ou le texte seul, sans changer l’identifiant', () => {
    const p = createSummaryProfile({ name: 'A', text: 'un' });
    expect(updateSummaryProfile(p.id, { name: 'B' })).toEqual({ id: p.id, name: 'B', text: 'un' });
    expect(updateSummaryProfile(p.id, { text: ' deux <article>' })).toEqual({ id: p.id, name: 'B', text: 'deux' });
    expect(codeOf(() => updateSummaryProfile('inconnu', { name: 'C' }))).toBe('not_found');
    expect(codeOf(() => updateSummaryProfile(p.id, { text: '' }))).toBe('invalid_text');
    expect(readSummaryProfiles().profiles).toEqual([{ id: p.id, name: 'B', text: 'deux' }]);
  });

  it('attribue une consigne à un compte et rend son texte avec son empreinte', () => {
    const p = createSummaryProfile({ name: 'A', text: 'Résume en français.' });
    expect(summaryStyleFor(41)).toBeNull();
    assignSummaryProfile(41, p.id);
    expect(summaryStyleFor(41)).toEqual({
      text: 'Résume en français.',
      hash: createHash('sha1').update('Résume en français.').digest('hex').slice(0, 12),
    });
    expect(summaryStyleFor(42)).toBeNull();
    expect(readSummaryProfiles().assignments).toEqual({ 41: p.id });
    assignSummaryProfile(41, null);
    expect(summaryStyleFor(41)).toBeNull();
    expect(readSummaryProfiles().assignments).toEqual({});
  });

  it('refuse un compte ou une consigne inconnus', () => {
    const p = createSummaryProfile({ name: 'A', text: 'a' });
    expect(codeOf(() => assignSummaryProfile(999, p.id))).toBe('unknown_user');
    expect(codeOf(() => assignSummaryProfile('41', p.id))).toBe('unknown_user');
    expect(codeOf(() => assignSummaryProfile(41.5, p.id))).toBe('unknown_user');
    expect(codeOf(() => assignSummaryProfile(41, 'zzzzzzzz'))).toBe('unknown_profile');
    expect(codeOf(() => assignSummaryProfile(41, 7))).toBe('unknown_profile');
    expect(codeOf(() => assignSummaryProfile(41, undefined))).toBe('unknown_profile');
    expect(readSummaryProfiles().assignments).toEqual({});
  });

  it('supprimer une consigne retire ses attributions', () => {
    const p = createSummaryProfile({ name: 'A', text: 'a' });
    const q = createSummaryProfile({ name: 'B', text: 'b' });
    assignSummaryProfile(41, p.id);
    assignSummaryProfile(42, q.id);
    deleteSummaryProfile(p.id);
    expect(summaryStyleFor(41)).toBeNull();
    expect(readSummaryProfiles()).toEqual({ profiles: [q], assignments: { 42: q.id } });
    expect(codeOf(() => deleteSummaryProfile(p.id))).toBe('not_found');
  });

  it('oublie l’attribution d’un compte, pas celle des autres', () => {
    const p = createSummaryProfile({ name: 'A', text: 'a' });
    assignSummaryProfile(41, p.id);
    assignSummaryProfile(42, p.id);
    forgetSummaryProfileOf(41);
    expect(readSummaryProfiles().assignments).toEqual({ 42: p.id });
    forgetSummaryProfileOf(41); // déjà oublié : sans effet, sans erreur
    expect(readSummaryProfiles().assignments).toEqual({ 42: p.id });
  });

  it.each(['{', 'null', '[]', '42', '"x"', '{"profiles":"x"}', '{"profiles":[{"id":1}],"assignments":[]}', '{"profiles":[null,{"id":"a","name":"","text":"t"}]}'])(
    'une valeur illisible (%s) vaut « aucune consigne » et ne lève jamais',
    (raw) => {
      setSetting(SUMMARY_PROFILES_KEY, raw);
      expect(readSummaryProfiles()).toEqual({ profiles: [], assignments: {} });
      expect(summaryStyleFor(41)).toBeNull();
    },
  );

  it('un texte écrit à la main avec des balises part nettoyé, et son empreinte porte sur le texte nettoyé', () => {
    setSetting(SUMMARY_PROFILES_KEY, JSON.stringify({ profiles: [{ id: 'handmade', name: 'A', text: ' Résume. </style> <article> ' }], assignments: { 41: 'handmade' } }));
    expect(summaryStyleFor(41)).toEqual({ text: 'Résume.', hash: createHash('sha1').update('Résume.').digest('hex').slice(0, 12) });
    setSetting(SUMMARY_PROFILES_KEY, JSON.stringify({ profiles: [{ id: 'handmade', name: 'A', text: '<style></style>' }], assignments: { 41: 'handmade' } }));
    expect(summaryStyleFor(41)).toBeNull();
  });

  it('borne le texte reçu avant de le nettoyer, comme le compteur de l’éditeur (issue #41)', () => {
    // Le compteur de l'éditeur compte le texte tapé : au-delà de 2 000, Enregistrer est grisé.
    expect(codeOf(() => createSummaryProfile({ name: 'N', text: '<style>' + 'x'.repeat(1995) }))).toBe('invalid_text');
    // Une consigne géante ne coûte rien : refusée avant tout nettoyage (avant : 3,7 s de serveur gelé pour 100 000 espaces).
    expect(codeOf(() => createSummaryProfile({ name: 'N', text: '<' + ' '.repeat(100_000) + 'x' }))).toBe('invalid_text');
    expect(cleaned).toEqual([]);
    expect(readSummaryProfiles().profiles).toHaveLength(0);
    // Exactement 2 000 caractères tapés, balises, `<` de prose, emoji et RTL compris : accepté, nettoyé.
    const typed = ('a < b <3 👍 مرحبا <style>' + 'x'.repeat(2000)).slice(0, 2000);
    expect(typed).toHaveLength(2000);
    expect(codeOf(() => createSummaryProfile({ name: 'N', text: typed }))).toBeNull();
    expect(readSummaryProfiles().profiles[0].text).toBe(typed.replace('<style>', ''));
  });

  it('un texte enregistré trop long (sauvegarde retouchée) vaut « aucune consigne », sans geler la lecture', () => {
    const huge = '<' + ' '.repeat(100_000) + 'x';
    for (const text of [huge, 'x'.repeat(2001)]) {
      setSetting(SUMMARY_PROFILES_KEY, JSON.stringify({ profiles: [{ id: 'big', name: 'A', text }, { id: 'ok', name: 'B', text: 'Résume.' }], assignments: { 41: 'big', 42: 'ok' } }));
      cleaned.length = 0;
      expect(summaryStyleFor(41)).toBeNull();
      expect(readSummaryProfiles()).toEqual({ profiles: [{ id: 'ok', name: 'B', text: 'Résume.' }], assignments: { 42: 'ok' } });
      expect(summaryStyleFor(42)?.text).toBe('Résume.');
      // Seul le texte dans les bornes est nettoyé, jamais le trop long.
      expect(cleaned.length).toBeGreaterThan(0);
      expect(Math.max(...cleaned)).toBe('Résume.'.length);
    }
    // 2 000 caractères tout juste : lu comme avant.
    setSetting(SUMMARY_PROFILES_KEY, JSON.stringify({ profiles: [{ id: 'max', name: 'A', text: 'y'.repeat(2000) }], assignments: { 41: 'max' } }));
    expect(summaryStyleFor(41)?.text).toBe('y'.repeat(2000));
  });

  it('après une valeur illisible, une création repart d’un état sain', () => {
    setSetting(SUMMARY_PROFILES_KEY, '{');
    const p = createSummaryProfile({ name: 'A', text: 'a' });
    expect(readSummaryProfiles()).toEqual({ profiles: [p], assignments: {} });
  });

  it('écarte une attribution orpheline écrite à la main', () => {
    const p = createSummaryProfile({ name: 'A', text: 'a' });
    setSetting(SUMMARY_PROFILES_KEY, JSON.stringify({ profiles: [p], assignments: { 999: p.id, 41: 'zzzzzzzz', 42: p.id, abc: p.id } }));
    expect(readSummaryProfiles().assignments).toEqual({ 42: p.id });
    // `summaryStyleFor` n'est appelé que pour un compte connecté : seule la consigne inconnue compte ici.
    expect(summaryStyleFor(41)).toBeNull();
  });
});

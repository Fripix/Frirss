import { describe, it, expect } from 'vitest';
import { languageDir, textDir } from './textDirection';

describe('languageDir', () => {
  it('droite à gauche pour les langues en écriture arabe ou hébraïque', () => {
    for (const l of ['ar', 'fa', 'fa-IR', 'he', 'iw', 'ur', 'ps', 'yi', 'ckb', 'dv', 'AR']) expect([l, languageDir(l)]).toEqual([l, 'rtl']);
  });
  it('gauche à droite pour une langue connue qui ne l’est pas', () => {
    for (const l of ['fr', 'en-US', 'zh-Hans', 'ja', 'uk', 'hi', 'th']) expect([l, languageDir(l)]).toEqual([l, 'ltr']);
  });
  it('la sous-étiquette d’écriture l’emporte : kurde ou pendjabi en écriture arabe, arabe latinisé', () => {
    expect(languageDir('ku-Arab')).toBe('rtl');
    expect(languageDir('pa-Arab-PK')).toBe('rtl');
    expect(languageDir('ar-Latn')).toBe('ltr');
    expect(languageDir('ku')).toBe('ltr');
  });
  it('auto quand la langue est inconnue ou illisible', () => {
    expect(languageDir(null)).toBe('auto');
    expect(languageDir(undefined)).toBe('auto');
    expect(languageDir('')).toBe('auto');
    expect(languageDir('!!')).toBe('auto');
  });
});

// `dir="auto"` suit le premier caractère fort : un titre arabe qui commence
// par « Meta » partait de gauche à droite. La majorité des lettres décide,
// et seulement pour passer à droite à gauche.
describe('textDir', () => {
  it('arabe, persan ou hébreu qui commence par un mot latin : rtl', () => {
    expect(textDir('Meta Muse متاح الآن في السعودية والإمارات.. ما مزاياه وكيف تستخدمه؟')).toBe('rtl');
    expect(textDir('Huawei تقدم 3 أساور')).toBe('rtl');
    expect(textDir('One UI 9.5 تصل إلى هواتف سامسونج')).toBe('rtl');
    expect(textDir('iPhone 17 پرو مکس رسماً معرفی شد')).toBe('rtl');
    expect(textDir('Apple מציגה את המחשב החדש שלה')).toBe('rtl');
  });
  it('texte de droite à gauche qui commence par sa propre écriture : rtl (comme auto)', () => {
    expect(textDir('سامسونج تطلق هاتف Galaxy الجديد')).toBe('rtl');
  });
  it('majorité latine, même avec un mot arabe en tête : auto (inchangé)', () => {
    expect(textDir('محمد says the deal is done')).toBe('auto');
    expect(textDir('Le ministre محمد a parlé')).toBe('auto');
    expect(textDir('Samsung Galaxy S25 Ultra مراجعة')).toBe('auto');
  });
  it('latin, chinois, cyrillique : auto', () => {
    for (const t of ['Hello World', '苹果发布新款 iPhone', 'Привет мир']) expect(textDir(t)).toBe('auto');
  });
  it('rien de fort (chiffres, ponctuation, chiffres arabes), vide, égalité : auto', () => {
    for (const t of ['', '   ', '2026 — 12/24', '٢٠٢٦', 'ab سب', null, undefined]) expect(textDir(t)).toBe('auto');
  });
});

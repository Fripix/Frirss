import { describe, it, expect } from 'vitest';
import { languageDir, needsRtl, plainLtr } from './textDirection';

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

// REG-446 : `rtl` seulement où `auto` donnerait `ltr` à un texte arabe entouré
// de texte de droite à gauche ; jamais `ltr`.
describe('needsRtl (blocs du corps)', () => {
  const one = (t: string) => ({ prose: t, ownProse: t, seen: t });
  const META = 'Meta تطلق نظارات Muse الجديدة في الأسواق العربية';
  it('arabe, persan, hébreu ou ourdou qui commence par un mot latin, dans un entourage rtl', () => {
    for (const t of [META, 'iPhone 17 پرو مکس رسماً معرفی شد', 'Apple מציגה את המחשב החדש שלה', 'Google نے پاکستان میں نیا دفتر کھولا ہے', 'Meta تُطْلِقُ نَظَّارَاتٍ جَدِيدَةً', '\u200Eهذا نص تجريبي']) expect([t, needsRtl(one(t), true)]).toEqual([t, true]);
    expect(needsRtl(one(META), false)).toBe(false);
  });
  it('`auto` tombe juste, ou le texte n’est pas surtout arabe : rien', () => {
    for (const t of ['سامسونج تطلق هاتف Galaxy الجديد', '4 ترقيات رئيسية في Huawei FreeBuds SE 5 Max', 'محمد says the deal is done', 'Plain English text', 'Le ministre محمد a parlé hier soir', '苹果发布新款 iPhone', 'ab سب']) expect([t, needsRtl(one(t), true)]).toEqual([t, false]);
  });
  it('ni lettre ni chiffre : le sens de l’entourage ; des chiffres : rien', () => {
    for (const t of ['', '🎉', '***']) expect([t, needsRtl(one(t), true), needsRtl(one(t), false)]).toEqual([t, true, false]);
    for (const t of ['2026 🎉', '+41 22 123 45 67', '5 + 3 = 8', '٥ + ٣']) expect([t, needsRtl(one(t), true)]).toEqual([t, false]);
  });
  it('le code ne compte pas pour la majorité, mais le navigateur le lit', () => {
    expect(needsRtl({ prose: ' يثبت الحزمة', ownProse: ' يثبت الحزمة', seen: 'npm install express يثبت الحزمة' }, true)).toBe(true);
    expect(needsRtl({ prose: '', ownProse: '', seen: 'npm install' }, true)).toBe(false);
  });
  it('une citation faite de paragraphes : son `auto` ne les lit pas', () => {
    expect(needsRtl({ prose: 'هذا نص تجريبي', ownProse: '', seen: '' }, true)).toBe(true);
    expect(needsRtl({ prose: 'An English quote', ownProse: '', seen: '' }, true)).toBe(false);
  });
});

describe('plainLtr', () => {
  it('des lettres ou des chiffres, rien de droite à gauche', () => {
    for (const x of ['Galaxy S26+', '+41 22', '€999']) expect(plainLtr(x)).toBe(true);
    for (const x of ['', '—', 'هاتف S26', '\u200F12', '٥٠٪']) expect(plainLtr(x)).toBe(false);
  });
});

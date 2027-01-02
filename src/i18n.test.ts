// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import i18n, { resolveInitialLanguage } from './i18n';

function setBrowserLanguages(langs: string[]) {
  Object.defineProperty(navigator, 'languages', { value: langs, configurable: true });
  Object.defineProperty(navigator, 'language', { value: langs[0], configurable: true });
}

describe('resolveInitialLanguage', () => {
  beforeEach(() => localStorage.clear());

  it('uses the saved language when set and supported', () => {
    localStorage.setItem('frirss_language', 'de');
    expect(resolveInitialLanguage()).toBe('de');
  });

  it('ignores an unsupported saved value and detects instead', () => {
    localStorage.setItem('frirss_language', 'xx');
    setBrowserLanguages(['it-IT']);
    expect(resolveInitialLanguage()).toBe('it');
  });

  it('matches the browser language on its primary subtag', () => {
    setBrowserLanguages(['de-DE']);
    expect(resolveInitialLanguage()).toBe('de');
  });

  it('walks navigator.languages in order until one is supported', () => {
    setBrowserLanguages(['ja-JP', 'pt-BR', 'en']);
    expect(resolveInitialLanguage()).toBe('pt');
  });

  it('matches Simplified Chinese on its primary subtag', () => {
    setBrowserLanguages(['zh-CN']);
    expect(resolveInitialLanguage()).toBe('zh');
  });

  it('matches a bare `zh` browser language', () => {
    setBrowserLanguages(['zh', 'en']);
    expect(resolveInitialLanguage()).toBe('zh');
  });

  it('falls back to English when nothing matches', () => {
    setBrowserLanguages(['ja-JP', 'ar-EG']);
    expect(resolveInitialLanguage()).toBe('en');
  });
});

describe('langue déclarée par le document', () => {
  it("déclare la langue active dès l'initialisation", () => {
    expect(document.documentElement.lang).toBe(i18n.language);
  });

  it('suit chaque changement de langue', async () => {
    await i18n.changeLanguage('de');
    expect(document.documentElement.lang).toBe('de');
    await i18n.changeLanguage('pl');
    expect(document.documentElement.lang).toBe('pl');
    await i18n.changeLanguage('pt');
    expect(document.documentElement.lang).toBe('pt-PT');
  });
});

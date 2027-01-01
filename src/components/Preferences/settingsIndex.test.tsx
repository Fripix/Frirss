// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';

vi.hoisted(() => {
  if (typeof window !== 'undefined' && !window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
    });
  }
});
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));
vi.mock('../../api/backend', async (original) => {
  const real = await original<Record<string, unknown>>();
  // Aucune requête : ce que l'instance la plus réglée répondrait.
  const never = Object.fromEntries(Object.entries(real).map(([k, v]) => [k, typeof v === 'function' ? vi.fn(() => new Promise(() => {})) : v]));
  return {
    ...never,
    getOidcConfig: vi.fn(async () => ({ enabled: true, buttonLabel: 'Authentik' })),
    getMe: vi.fn(async () => null),
    getAdminUsers: vi.fn(async () => [{ id: 1, username: 'root', role: 'admin', active: true, auth_provider: 'local' }]),
    getAdminSettings: vi.fn(async () => ({ registrationEnabled: true, loginAnimation: 'none', oidcEnabled: true, redirectUri: 'https://frirss.test/cb' })),
    getServers: vi.fn(async () => [{ id: 1, name: 'Maison', url: 'https://rss.frirss.test', freshrss_user: 'root', is_default: 1, has_refresh_token: true }]),
    getAiProviders: vi.fn(async () => ({ providers: [], settings: { enabled: true, userKeysAllowed: true, dailyCap: 50, defaultProvider: null } })),
    getAiSummaryProfiles: vi.fn(async () => ({ profiles: [], assignments: {}, defaultText: '', limits: { maxProfiles: 20, maxNameChars: 40, maxTextChars: 2000 } })),
  };
});

import i18n from '../../i18n';
import { useAiStore } from '../../stores/aiStore';
import { useAuthStore } from '../../stores/authStore';
import { useFeedStore } from '../../stores/feedStore';
import { useThemeStore } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';
import Preferences from './Preferences';
import { SETTINGS, findSettings, indexSettings, locateSetting, type Setting, type SettingContext, type SettingSection } from './settingsIndex';

const ALL: SettingSection[] = ['reading', 'appearance', 'layout', 'keyboard', 'feeds', 'labels', 'offline', 'ai', 'account', 'admin'];
const FULL: SettingContext = { sections: ALL, isAdmin: true, isLocal: true, ownKeys: true, sso: 'Authentik' };
const text = (key: string) => i18n.t(key, { provider: 'Authentik' });
const index = (c: SettingContext = FULL) => indexSettings((k, o) => i18n.t(k, o), (k) => i18n.exists(k), c);
const labels = (q: string, c?: SettingContext) => findSettings(index(c), q).map((r) => r.label);

beforeAll(async () => { await i18n.changeLanguage('fr'); });
beforeEach(() => {
  localStorage.clear();
  // Tout ce qui dépend d'un autre réglage est allumé : rien ne se cache.
  useAuthStore.setState({ backendUser: { id: 1, username: 'root', role: 'admin', auth_provider: 'local' } as never, backendToken: 'tok', activeServerId: 1 as never });
  useAiStore.setState({ config: { enabled: true, providers: [], userKeysAllowed: true, dailyCap: 50, usageToday: 0, defaultProvider: null } });
  useUiStore.setState({ limitReadingColumn: true, appLogo: 'data:image/png;base64,AA', logoMode: 'small', mutedWords: ['foot'] });
  useThemeStore.setState({ followSystem: true, labelColors: { 'user/-/label/Recettes': { color: '#ff0000' } } as never });
  useFeedStore.setState({ labels: [{ id: 'user/-/label/Recettes' }] as never, subscriptions: [{ id: 'feed/1', title: 'Muet', categories: [] }] as never, newestItems: { 'feed/1': 1 } });
});
afterEach(cleanup);

async function page(section: SettingSection): Promise<HTMLElement> {
  useThemeStore.setState({ preferencesTab: section });
  render(<Preferences />);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return document.querySelector<HTMLElement>(`[data-pane="${section}"]`)!;
}

/**
 * Ce que la page rend et que la recherche ne connaît pas : un titre, un libellé
 * de réglage, un interrupteur, un choix, un curseur, une liste, un champ.
 */
const NOT_A_SETTING = [
  // Des données et leurs actions, pas des réglages : on y arrive par leur sous-partie.
  '[data-routing-row]', '.ai-routing', 'ul.prefs-card',
  // La saisie d'un fichier ou d'un logo, dans le groupe du réglage.
  '[placeholder="https://example.com/logo.png"]',
  // Ce qui se lit sans se régler : le compte connecté, l'état de l'instance.
  '[data-pref-info]',
].join(', ');
function unknownTo(settings: readonly Setting[], pane: HTMLElement, section: SettingSection): string[] {
  const spots = settings.filter((s) => s.section === section).map((s) => ({ s, spot: locateSetting(pane, s, text) }));
  const name = (el: Element) => el.getAttribute('aria-label') || el.textContent?.trim() || el.id || el.outerHTML.slice(0, 80);
  // Dans sa ligne, ou du même nom qu'elle (la taille d'une qualité d'image) ;
  // un titre, ou l'unique réglage qui porte le nom de sa sous-partie.
  const known = (el: Element) => spots.some(({ s, spot }) =>
    (spot?.row && (spot.row.contains(el) || text(s.label) === name(el)))
    || (!s.sub && spot?.sub && !spot.row && (spot.sub === el || text(s.label) === name(el))));
  // Un groupe est connu dès qu'un de ses réglages l'est.
  const knownGroup = (el: Element) => settings.some((s) => s.group && text(s.group) === el.textContent?.trim()) || known(el);
  return [
    ...Array.from(pane.querySelectorAll('[data-pref-sub], .prefs-label, [role="switch"], [role="radiogroup"], select, textarea, input:not([type="file"]):not([hidden])'))
      .filter((el) => !el.closest(NOT_A_SETTING) && !known(el)).map(name),
    ...Array.from(pane.querySelectorAll('.prefs-h4')).filter((el) => !knownGroup(el)).map(name),
  ];
}

/** Rien à régler derrière : un aperçu, des listes, le choix du réglage que montre « Par flux et catégorie », et la ligne qui replie le jeton (son champ, lui, est un réglage). */
const NOTHING_TO_SET = /^(Aperçu|Jeton maître|Thèmes enregistrés \(\d+\)|Réglage à montrer)$/;

describe('index des réglages — il suit les pages', () => {
  it.each(ALL)('%s : chaque réglage affiché est dans l’index', async (section) => {
    const pane = await page(section);
    expect(unknownTo(SETTINGS, pane, section).filter((n) => !NOTHING_TO_SET.test(n))).toEqual([]);
  });

  it.each(ALL)('%s : chaque réglage de l’index se trouve dans la page', async (section) => {
    const pane = await page(section);
    const lost = SETTINGS.filter((s) => s.section === section && !s.label.startsWith('preferences.sections.')).filter((s) => {
      const spot = locateSetting(pane, { ...s, near: undefined }, text);
      return s.sub ? !spot?.row : !(spot?.sub || spot?.row);
    });
    expect(lost.map((s) => s.label)).toEqual([]);
  });

  it('le garde-fou voit un réglage oublié, quelle que soit sa forme', async () => {
    const without = (label: string) => SETTINGS.filter((s) => s.label !== label);
    const reading = await page('reading');
    expect(unknownTo(without('preferences.general.newArticlesPill'), reading, 'reading')).toContain(text('preferences.general.newArticlesPill'));
    expect(unknownTo(without('preferences.reading.random'), reading, 'reading')).toContain(text('preferences.reading.random'));
    cleanup();
    const sizes = await page('appearance');
    expect(unknownTo(without('preferences.gridCards.width'), sizes, 'appearance').length).toBeGreaterThan(0);
    cleanup();
    const ai = await page('ai');
    expect(unknownTo(without('ai.translation.language'), ai, 'ai').length).toBeGreaterThan(0);
  });

  // Les pages sont rendues dans un seul état ; un réglage caché dans cet état
  // passerait. Les libellés écrits dans le code, eux, y sont tous.
  it('chaque libellé de ligne écrit dans le code est dans l’index', () => {
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name);
      return e.isDirectory() ? files(full) : /\.tsx$/.test(e.name) && !/\.test\./.test(e.name) ? [full] : [];
    });
    const cited = (src: string) => Array.from(src.matchAll(/<(?:PrefRow|PrefFold|Row|FontRow|TabResetButton|PrefHeading|BlockTitle)\b(?:(?!\/>|<\/)[\s\S])*?(?:\blabel=\{t\(|>\s*\{?t\()'([\w.-]+)'/g), (m) => m[1]);
    const known = new Set(SETTINGS.map((s) => s.label));
    const missing = files(path.join(process.cwd(), 'src/components/Preferences')).flatMap((f) => cited(fs.readFileSync(f, 'utf8'))).filter((k) => !known.has(k) && !k.startsWith('app.') && k !== 'preferences.refresh.tokenShort');
    expect([...new Set(missing)]).toEqual([]);
    expect(cited("<PrefRow\n  stacked\n  label={t('preferences.nouveau')} control={null} />")).toEqual(['preferences.nouveau']);
  });
});

describe('index des réglages — ce que chacun voit', () => {
  it('un compte SSO sans IA : ni administration, ni IA, ni mot de passe', () => {
    const plain = index({ sections: ALL.filter((s) => s !== 'ai' && s !== 'admin'), isAdmin: false, isLocal: false, ownKeys: false, sso: 'Authentik' });
    expect(new Set(plain.map((r) => r.setting.section))).toEqual(new Set(['reading', 'appearance', 'layout', 'keyboard', 'feeds', 'labels', 'offline', 'account']));
    expect(plain.map((r) => r.setting.label).filter((l) => /password|account\.(current|new|confirm)|sso/i.test(l))).toEqual([]);
    expect(plain.map((r) => r.setting.label)).toContain('preferences.account.logoutOthers');
  });

  it('un compte avec l’IA, sans être administrateur : ses réglages, pas ceux de l’instance', () => {
    const user = index({ sections: ALL.filter((s) => s !== 'admin'), isAdmin: false, isLocal: true, ownKeys: false, sso: null }).map((r) => r.setting.label);
    expect(user).toContain('ai.user.auto');
    expect(user.filter((l) => /^ai\.(admin|instructions|keys)/.test(l))).toEqual([]);
    expect(user).not.toContain('preferences.account.ssoTitle');
  });

  it('un réglage pas encore affiché mène à celui dont il dépend', async () => {
    useUiStore.setState({ limitReadingColumn: false });
    const pane = await page('layout');
    const width = SETTINGS.find((s) => s.label === 'preferences.readingColumn.width')!;
    expect(locateSetting(pane, width, text)?.row?.textContent).toContain(text('preferences.readingColumn.limit'));
  });

  it('« Titre » existe deux fois : chacun mène à son groupe', async () => {
    const pane = await page('appearance');
    const rows = ['list-title', 'reading-title'].map((k) => locateSetting(pane, SETTINGS.find((s) => s.label === `preferences.fontKeys.${k}`)!, text)!.row!);
    expect(rows.map((r) => r.querySelector('input')?.max)).toEqual(['18', '36']);
  });
});

describe('recherche d’un réglage', () => {
  it('ce qui est replié, et les nouveaux blocs, se trouvent', () => {
    expect(labels('jeton')).toContain('Jeton d’identification maître');
    expect(labels('personnaliser')[0]).toBe('Personnaliser les couleurs');
    expect(labels('deconnecter')).toContain('Déconnecter mes autres appareils');
    expect(labels('etat de l instance')[0] ?? labels('etat')[0]).toBe('État de l’instance');
  });

  it('sans accents, sans majuscules, mots dans le désordre', () => {
    expect(labels('REPLI')[0]).toBe('Replier les autres sections');
    expect(labels('etiquettes')[0]).toBe('Étiquettes');
    expect(labels('lu defilement')).toContain('Marquer lu au défilement');
  });

  it('le libellé avant les aides, et les mots courants', () => {
    expect(labels('sombre')[0]).toBe('Thème sombre');
    expect(labels('sombre')).toContain('Préréglages');
    expect(labels('police')).toEqual(expect.arrayContaining(['Tailles', 'Corps']));
    expect(labels('youtube')).toContain('Lire les vidéos dans l’article');
    expect(labels('mdp')).toContain('Mot de passe');
  });

  it('un nom de section ne sort pas toute la section, mais précise une recherche', () => {
    expect(labels('apparence').length).toBeLessThan(8);
    const titles = findSettings(index(), 'lecture titre').filter((r) => r.label === 'Titre').map((r) => r.path);
    expect(titles).toEqual(['Apparence › Couleurs › Lecture', 'Apparence › Tailles › Lecture']);
  });

  it('rien pour une recherche vide, un guillemet ou un mot inconnu', () => {
    expect(labels('')).toEqual([]);
    expect(labels(' " ')).toEqual([]);
    expect(labels('zzzz')).toEqual([]);
  });

  it('« mode nuit », « clé API » et « accent » mènent au thème, aux clés d’IA et à la couleur, dans les dix langues', () => {
    const typed: Record<string, [night: string, key: string, accent: string]> = {
      fr: ['mode nuit', 'clé api', 'accent'], en: ['night mode', 'api key', 'accent'], de: ['Nachtmodus', 'API-Schlüssel', 'Akzentfarbe'],
      es: ['modo nocturno', 'clave de api', 'acento'], it: ['modalità notturna', 'chiave api', 'accento'], nl: ['nachtmodus', 'API-sleutel', 'accentkleur'],
      pl: ['tryb nocny', 'klucz api', 'akcent'], pt: ['modo noturno', 'chave de api', 'destaque'], uk: ['нічний режим', 'ключ api', 'акцент'], zh: ['夜间模式', 'API 密钥', '强调色'],
    };
    for (const [lang, [night, key, accent]] of Object.entries(typed)) {
      i18n.addResourceBundle(lang, 'translation', JSON.parse(fs.readFileSync(path.join(process.cwd(), `src/locales/${lang}.json`), 'utf8')));
      const t = i18n.getFixedT(lang);
      const find = (word: string) => findSettings(indexSettings((k, o) => t(k, o), (k) => i18n.exists(k, { lng: lang }), FULL), word).map((r) => r.setting.label);
      expect(find(night), `${lang} ${night}`).toContain('preferences.themes.followSystem');
      expect(find(key), `${lang} ${key}`).toEqual(expect.arrayContaining(['ai.admin.title', 'ai.keys.title']));
      expect(find(accent), `${lang} ${accent}`).toContain('preferences.colorKeys.accent');
    }
  });

  it('les mots courants sont écrits dans les dix langues', async () => {
    const quick: Record<string, string> = { en: 'font', de: 'Schrift', es: 'fuente', it: 'carattere', nl: 'lettertype', pl: 'czcionka', pt: 'tipo de letra', uk: 'шрифт', zh: '字体' };
    for (const [lang, word] of Object.entries(quick)) {
      const tree = JSON.parse(fs.readFileSync(path.join(process.cwd(), `src/locales/${lang}.json`), 'utf8'));
      i18n.addResourceBundle(lang, 'translation', tree);
      const t = i18n.getFixedT(lang);
      const found = findSettings(indexSettings((k, o) => t(k, o), (k) => i18n.exists(k, { lng: lang }), FULL), word);
      expect(found.map((r) => r.setting.label), lang).toContain('preferences.appearance.sizes');
    }
  });
});

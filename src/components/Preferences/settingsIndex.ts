import { SHIPPED_THEMES } from '../../stores/themeStore';
import { shortcutActions } from '../../stores/uiStore';
import { matchScore } from '../../lib/commandPalette';
import { matchesTerms, normalizeForSearch, parseQuery } from '../../lib/searchMatch';
import { TOOLBAR_ITEMS, type ToolbarZone } from '../../lib/toolbarItems';
import { ROW_ACTION_ORDER } from '../../lib/rowActions';
import { PREFS_SECTIONS, type PrefsSection } from '../../lib/prefsSections';
import { COLOR_SECTIONS, FONT_SECTIONS } from './appearanceKeys';

/**
 * « Chercher un réglage » : la liste des réglages, la recherche, et où chacun
 * se trouve dans sa page. Rien n'est recopié : un réglage est désigné par la
 * clé de traduction de son libellé, celle que la page affiche, et retrouvé dans
 * la page par ce même texte. `settingsIndex.test.tsx` rend toutes les sections
 * et refuse un réglage absent d'ici, ou d'ici introuvable dans la page.
 */

export type SettingSection = PrefsSection;

/** Ce qui décide si un réglage existe pour ce compte. */
export interface SettingContext {
  sections: readonly string[];
  isAdmin: boolean;
  /** Compte à mot de passe FriRSS, pas un compte SSO. */
  isLocal: boolean;
  /** L'administrateur permet les clés d'IA personnelles. */
  ownKeys: boolean;
  /** Nom du fournisseur SSO, `null` si l'instance n'en a pas. */
  sso: string | null;
}

export interface Setting {
  section: SettingSection;
  /** Clé du libellé affiché. */
  label: string;
  /** Clé du titre de sa sous-partie (`PrefHeading`), sauf si c'en est un. */
  sub?: string;
  /** Clé du titre de son groupe (`PrefGroupTitle`) : « Titre » existe deux fois. */
  group?: string;
  /** Clés d'autres textes à fouiller : aides, choix proposés, mots courants. */
  also?: readonly string[];
  /** Texte à fouiller qui ne se traduit pas. */
  plain?: string;
  /** Réglage dont celui-ci dépend : on y mène quand il n'est pas affiché. */
  near?: string;
  when?: (c: SettingContext) => boolean;
}

type Item = string | Omit<Setting, 'section' | 'sub' | 'group'>;
const rows = (at: Pick<Setting, 'section' | 'sub' | 'group' | 'when'>, items: readonly Item[]): Setting[] =>
  items.map((item) => ({ ...at, ...(typeof item === 'string' ? { label: item } : item) }));
/** Une sous-partie, son titre compris, puis ses réglages. */
const part = (section: SettingSection, heading: Item, items: readonly Item[] = []): Setting[] => {
  const [head] = rows({ section }, [heading]);
  return [head, ...rows({ section, sub: head.label, when: head.when }, items)];
};

/** Les mots courants : ce qu'on tape quand on ne connaît pas le libellé. */
const WORDS = 'preferences.search.words.';
const zone = (z: ToolbarZone) => TOOLBAR_ITEMS.filter((i) => i.zone === z).map((i) => `preferences.toolbars.items.${i.id}`);
const isAdmin = (c: SettingContext) => c.isAdmin;
const isLocal = (c: SettingContext) => c.isLocal;

export const SETTINGS: readonly Setting[] = [
  // Les sections elles-mêmes : « Étiquettes » n'a pas de sous-titre.
  ...PREFS_SECTIONS
    .map((section): Setting => ({ section, label: `preferences.sections.${section}`, also: section === 'ai' ? ['preferences.search.words.ai'] : undefined })),

  ...part('reading', 'preferences.reading.list', [
    { label: 'preferences.general.startupView', also: ['preferences.general.startupViewLast', 'sidebar.allFeeds', 'sidebar.unread'] },
    { label: 'preferences.general.articleOrder', also: ['preferences.general.articleOrderNewest', 'preferences.general.articleOrderOldest', 'preferences.search.words.order'] },
    { label: 'preferences.general.articleSort', also: ['preferences.general.articleSortReceived', 'preferences.general.articleSortPublished', 'preferences.search.words.order'] },
    { label: 'preferences.general.unreadScope', also: ['preferences.general.unreadScopeFeed', 'preferences.general.unreadScopeAll'] },
    'preferences.general.newArticlesPill',
  ]),
  ...part('reading', 'preferences.reading.markRead', ['preferences.general.confirmMarkAllRead', 'preferences.general.markAllJumpNext', 'preferences.general.markReadOnScroll']),
  ...part('reading', { label: 'preferences.swipe.title', also: ['preferences.search.words.swipe'] }, (['left', 'right'] as const).map((side) => (
    { label: `preferences.swipe.${side}`, also: ['preferences.swipe.hint', 'preferences.swipe.readLater', 'preferences.swipe.star'] }))),
  ...part('reading', { label: 'preferences.muted.title', also: ['preferences.search.words.muted'] }, [
    { label: 'preferences.muted.word', also: ['preferences.muted.wordHint'] },
    { label: 'preferences.muted.where', also: ['preferences.muted.whereTitle', 'preferences.muted.whereAll'] },
    { label: 'preferences.muted.received', also: ['preferences.muted.receivedHint'], near: 'preferences.muted.word' },
  ]),
  ...part('reading', 'preferences.reading.article', ['preferences.general.autoExtractDefault', 'preferences.general.inlineVideos']),
  ...part('reading', 'preferences.reading.random', [
    'preferences.general.randomCount',
    { label: 'preferences.general.randomWindow', also: ['preferences.general.randomHours', 'preferences.general.randomDays'] },
  ]),

  ...part('appearance', 'preferences.appearance.identity', [
    { label: 'preferences.branding.appName', near: 'preferences.branding.logo' },
    { label: 'preferences.branding.logo', also: ['preferences.branding.logoUrlHint'] },
    { label: 'preferences.branding.logoDisplay', also: ['preferences.branding.logoModeHint'], near: 'preferences.branding.logo' },
  ]),
  ...part('appearance', { label: 'preferences.appearance.theme', also: ['preferences.search.words.theme'] }, [
    { label: 'preferences.themes.presets', also: ['preferences.search.words.theme'], plain: SHIPPED_THEMES.map((th) => th.name).join(' ') },
    { label: 'preferences.themes.followSystem', also: ['preferences.search.words.theme'] },
    { label: 'preferences.themes.lightTheme', near: 'preferences.themes.followSystem' },
    { label: 'preferences.themes.darkTheme', near: 'preferences.themes.followSystem' },
    { label: 'preferences.themes.share', also: ['preferences.themes.export', 'preferences.themes.import'] },
  ]),
  ...part('appearance', 'preferences.appearance.colors', [
    { label: 'preferences.appearance.customColors', also: ['preferences.appearance.customize'] },
    { label: 'preferences.themes.saveTitle', also: ['preferences.themes.themeName', 'preferences.themes.saveHint', 'preferences.search.words.theme'] },
  ]),
  ...COLOR_SECTIONS.flatMap(({ titleKey, keys }) => rows(
    { section: 'appearance', sub: 'preferences.appearance.colors', group: `preferences.colorSections.${titleKey}` },
    keys.map((key) => (key === 'accent'
      ? { label: 'preferences.colorKeys.accent', also: ['preferences.search.words.accent'] }
      : `preferences.colorKeys.${key}`)),
  )),
  ...rows({ section: 'appearance', sub: 'preferences.appearance.colors' }, [{ label: 'preferences.colors.resetColors', also: ['preferences.search.words.reset'] }]),
  ...part('appearance', { label: 'preferences.appearance.sizes', also: ['preferences.search.words.font'] }),
  ...FONT_SECTIONS.flatMap(({ titleKey, keys }) => rows(
    { section: 'appearance', sub: 'preferences.appearance.sizes', group: `preferences.fontSections.${titleKey}` },
    [
      ...keys.map(({ key }) => ({ label: `preferences.fontKeys.${key}`, also: ['preferences.search.words.font'] })),
      ...(titleKey === 'articleList' ? [{ label: 'preferences.listThumb.width', also: ['preferences.listThumb.hint'] }] : []),
    ],
  )),
  ...rows({ section: 'appearance', sub: 'preferences.appearance.sizes', group: 'preferences.fontSections.grid' }, [
    'preferences.gridCards.width', 'preferences.gridCards.fill', 'preferences.gridCards.ratio',
  ]),
  ...rows({ section: 'appearance', sub: 'preferences.appearance.sizes' }, [{ label: 'preferences.fonts.resetFonts', also: ['preferences.search.words.reset'] }]),

  ...part('layout', { label: 'preferences.toolbars.listBar', also: ['preferences.search.words.toolbar'] }, ['preferences.toolbars.listBarWhole', ...zone('list')]),
  ...part('layout', { label: 'preferences.toolbars.readingBar', also: ['preferences.search.words.toolbar'] }, zone('reading')),
  ...part('layout', { label: 'preferences.toolbars.shortcutBar', also: ['preferences.search.words.toolbar'] }, ['preferences.toolbars.shortcutBarWhole']),
  ...part('layout', { label: 'preferences.toolbars.serverBar', also: ['preferences.search.words.toolbar'] }, ['articleList.showTopbar']),
  ...part('layout', 'preferences.readingColumn.title', [
    'preferences.readingColumn.limit',
    { label: 'preferences.readingColumn.width', near: 'preferences.readingColumn.limit' },
  ]),
  ...part('layout', { label: 'preferences.layout.title', also: ['preferences.layout.hint'] }, ROW_ACTION_ORDER.map((kind) => `preferences.layout.${kind}`)),
  ...part('layout', 'preferences.prefsNav.title', ['preferences.prefsNav.autoCollapse']),

  ...part('keyboard', { label: 'preferences.shortcuts.title', also: ['preferences.shortcuts.hint', 'preferences.search.words.shortcuts'] }, [
    { label: 'preferences.shortcuts.resetShortcuts', also: ['preferences.search.words.reset'] },
    ...shortcutActions.map((action) => `preferences.shortcuts.${action}`),
  ]),
  ...part('keyboard', { label: 'preferences.shortcuts.builtInTitle', also: ['preferences.search.words.shortcuts'] }, [
    'preferences.shortcuts.escExitFocus', 'preferences.shortcuts.escBackToGrid', 'preferences.shortcuts.doubleClickFocus',
    'preferences.shortcuts.holdToFile', 'preferences.shortcuts.spaceDown', 'preferences.shortcuts.spaceUp', 'palette.title', 'preferences.shortcuts.helpTitle',
  ]),

  ...part('feeds', { label: 'preferences.categories.title', also: ['preferences.categories.hint'] }),
  ...part('feeds', { label: 'preferences.silentFeeds.title', also: ['preferences.silentFeeds.hint', 'sidebar.unsubscribe'], near: 'preferences.categories.title' }),
  ...part('feeds', { label: 'servers.label', also: ['preferences.search.words.server', 'preferences.refresh.title'] }, [
    { label: 'preferences.refresh.tokenLabel', also: ['preferences.refresh.tokenShort', 'preferences.refresh.tokenHelp', 'preferences.refresh.title'] },
  ]),
  ...part('feeds', { label: 'preferences.opml.title', also: ['preferences.opml.export', 'preferences.opml.import', 'preferences.search.words.opml'] }),

  ...rows({ section: 'labels' }, [
    { label: 'preferences.labels.sortAlpha', also: ['preferences.search.words.order'] },
    { label: 'preferences.labels.afterFeeds', also: ['preferences.labels.afterFeedsHint', 'preferences.search.words.order'] },
    ...['showCounts', 'showLabelUnread', 'showSpecialTotals', 'showSpecialUnread'].map((key) => ({ label: `preferences.labels.${key}`, also: ['preferences.search.words.counts'] })),
    { label: 'preferences.labels.resetColors', also: ['preferences.search.words.reset'] },
  ]),

  ...part('offline', { label: 'preferences.offline.prepareTitle', also: ['preferences.offline.hint', 'preferences.search.words.offline'] }, [
    'preferences.offline.button',
    { label: 'preferences.offline.keepDays', also: ['preferences.offline.keepDaysHint'] },
    { label: 'preferences.offline.categories', also: ['preferences.offline.categoriesHint'], near: 'preferences.offline.keepDays' },
    'preferences.offline.auto',
  ]),
  ...part('offline', { label: 'preferences.offline.imagesTitle', also: ['preferences.offline.imagesHint', 'preferences.search.words.images'] }, [
    { label: 'preferences.offline.imagesDownload', also: ['preferences.search.words.images'] },
    'preferences.offline.imagesLight', 'preferences.offline.imagesStandard', 'preferences.offline.imagesMax',
    { label: 'preferences.offline.imagesClear', also: ['preferences.search.words.images'] },
  ]),

  ...part('ai', { label: 'ai.admin.title', when: isAdmin, also: ['preferences.search.words.ai', 'preferences.search.words.apiKey'] }, [
    { label: 'ai.admin.enable', also: ['preferences.search.words.ai'] }, 'ai.admin.userKeysAllowed', 'ai.admin.dailyCap',
  ]),
  ...part('ai', { label: 'ai.instructions.title', when: isAdmin, also: ['ai.instructions.intro'] }),
  ...part('ai', 'ai.user.title', [
    { label: 'ai.user.ratio', also: ['ai.ratioHint'] },
    'ai.user.preferred',
    { label: 'ai.user.fallback', also: ['ai.user.fallbackManualHint'] },
    'ai.user.auto', 'ai.user.summaryTranslate', 'ai.user.panel',
  ]),
  ...part('ai', 'ai.translation.title', ['ai.translation.language', 'ai.translation.provider']),
  ...part('ai', {
    label: 'ai.routing.title',
    also: ['ai.routing.hint', 'ai.routing.keySummary', 'ai.routing.keyTranslate', 'ai.routing.keySummaryTranslate', 'ai.routing.keyPanel', 'ai.routing.keyProvider'],
  }),
  ...part('ai', { label: 'ai.keys.title', also: ['ai.keys.hint', 'preferences.search.words.apiKey'], when: (c) => c.ownKeys }),

  ...part('account', 'preferences.account.sessionTitle', [
    'sidebar.disconnect',
    { label: 'preferences.account.logoutOthers', also: ['preferences.account.logoutOthersMessage'] },
  ]),
  ...part('account', { label: 'preferences.branding.language', also: ['preferences.search.words.language'] }),
  ...part('account', { label: 'preferences.account.passwordTitle', also: ['preferences.account.hint', 'preferences.search.words.password'], when: isLocal }, [
    'preferences.account.current', 'preferences.account.new', 'preferences.account.confirm',
  ]),
  ...part('account', { label: 'preferences.account.ssoTitle', plain: 'SSO', when: (c) => c.isLocal && !!c.sso }),
  ...part('account', { label: 'Instapaper', also: ['instapaper.intro'] }, ['instapaper.tokenLabel']),
  ...part('account', { label: 'preferences.resetThemeHeading', also: ['preferences.resetThemeTooltip', 'preferences.search.words.reset'] }),

  ...part('admin', { label: 'admin.statusTitle', also: ['admin.statusVersion', 'admin.statusUptime', 'admin.statusDatabase', 'admin.statusExtract'], plain: 'FreshRSS' }),
  ...part('admin', { label: 'admin.users', also: ['preferences.search.words.users'] }),
  ...part('admin', { label: 'admin.createUser', also: ['preferences.search.words.users'] }, [
    'admin.fieldUsername', 'admin.fieldDisplayName', 'admin.fieldEmail', 'admin.fieldPassword', 'admin.role',
  ]),
  ...part('admin', { label: 'admin.registration', also: ['admin.registrationOpen', 'admin.registrationClosed'] }),
  ...part('admin', { label: 'admin.loginAnimation', also: ['admin.animNone', 'admin.animPortal', 'admin.animScanline'] }),
  // Champs montrés une fois le SSO allumé : sinon, la recherche mène à son titre.
  ...part('admin', { label: 'admin.ssoConfig', also: ['admin.ssoEnabled', 'admin.ssoDisabled'] }, [
    { label: 'admin.redirectUri', also: ['admin.redirectUriHint'] },
    'admin.oidcIssuer', 'admin.oidcClientId', 'admin.oidcClientSecret', 'admin.oidcButtonLabel',
    { label: 'admin.authMode', also: ['admin.authModeLocalSso', 'admin.authModeSsoOnly'] },
    'admin.breakGlassUrl',
  ]),
  ...part('admin', { label: 'backup.title', also: ['backup.description', 'preferences.search.words.backup'] }, ['backup.passphrase', 'backup.passphraseConfirm']),
  ...part('admin', { label: 'backup.restoreTitle', also: ['preferences.search.words.backup'] }, ['backup.passphrase']),
];

export type Translate = (key: string, options?: Record<string, unknown>) => string;

export interface FoundSetting {
  setting: Setting;
  id: string;
  label: string;
  /** « Apparence › Tailles › Lecture » ; vide pour une section. */
  path: string;
}

interface IndexedSetting extends FoundSetting { name: string; words: string; own: string; all: string }

/** Les réglages de ce compte, dans la langue affichée. */
export function indexSettings(t: Translate, exists: (key: string) => boolean, c: SettingContext): IndexedSetting[] {
  const text = (key: string) => t(key, { provider: c.sso ?? 'SSO' });
  return SETTINGS.filter((s) => c.sections.includes(s.section) && (s.when?.(c) ?? true)).map((s, i) => {
    const section = `preferences.sections.${s.section}`;
    const label = text(s.label);
    const path = [section, s.sub, s.group].filter((key): key is string => !!key && key !== s.label).map(text).join(' › ');
    const also = s.also ?? [];
    // L'aide d'un réglage porte la clé de son libellé, suivie de « Hint ».
    const hints = also.filter((key) => !key.startsWith(WORDS)).concat(exists(`${s.label}Hint`) ? [`${s.label}Hint`] : []);
    const name = normalizeForSearch(label);
    const words = normalizeForSearch([name, ...also.filter((key) => key.startsWith(WORDS)).map(text), s.plain ?? ''].join(' '));
    const own = `${words} ${normalizeForSearch(hints.map(text).join(' '))}`;
    return { setting: s, id: `${s.section}-${i}`, label, path, name, words, own, all: `${own} ${normalizeForSearch(path)}` };
  });
}

/**
 * Tous les mots tapés, dans n'importe quel ordre, dont un au moins dans le
 * réglage lui-même : « flux » seul ne doit pas sortir toute la section Flux.
 * Le libellé d'abord, puis les mots courants, les aides, et le chemin.
 */
export function findSettings(index: readonly IndexedSetting[], query: string, limit = 30): FoundSetting[] {
  const terms = parseQuery(query);
  if (!terms.length) return [];
  return index
    .map((s, i) => {
      if (!matchesTerms(s.all, terms) || !terms.some((term) => s.own.includes(term))) return { s, i, score: 0 };
      const phrase = matchScore(query, s.label) ?? 0;
      const score = phrase >= 500 ? phrase : matchesTerms(s.name, terms) ? 400 : matchesTerms(s.words, terms) ? 300 : matchesTerms(s.own, terms) ? 200 : 100;
      return { s, i, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, limit)
    .map((r) => r.s);
}

/* ── Où il se trouve dans la page ── */

const CONTROL = 'button, input:not([type="file"]):not([hidden]), select, textarea, [role="switch"], [role="radio"]';

export interface Spot {
  /** Le titre de sa sous-partie, `null` dans une page qui n'en a pas. */
  sub: HTMLElement | null;
  /** Sa ligne ; `null` quand il s'agit de la sous-partie elle-même. */
  row: HTMLElement | null;
}

/** Du texte affiché au bloc qui porte aussi sa commande. */
function rowOf(el: HTMLElement, pane: HTMLElement): HTMLElement {
  let row = el;
  while (!row.matches(`.prefs-row, ${CONTROL}`) && !row.querySelector(CONTROL) && row.parentElement && row.parentElement !== pane) row = row.parentElement;
  return row;
}

/** Le réglage dans sa page ; à défaut celui dont il dépend, puis sa sous-partie. */
export function locateSetting(pane: HTMLElement, s: Setting, text: (key: string) => string): Spot | null {
  // Une section entière : le début de sa page.
  if (s.label === `preferences.sections.${s.section}`) return null;
  const subs = Array.from(pane.querySelectorAll<HTMLElement>('[data-pref-sub]'));
  const heading = (key: string) => {
    const wanted = text(key);
    return subs.find((h) => h.dataset.prefLabel === wanted || (h.querySelector('[data-pref-title]') ?? h).textContent?.trim() === wanted) ?? null;
  };
  if (!s.sub) {
    const sub = heading(s.label);
    if (sub) return { sub, row: null };
  }
  const sub = s.sub ? heading(s.sub) : null;
  if (s.sub && !sub) return null;
  const end = sub ? subs[subs.indexOf(sub) + 1] : undefined;
  // Après, et pas dedans : le titre ne contient pas son réglage du même nom.
  const isAfter = (a: Node, b: Node) => {
    const at = a.compareDocumentPosition(b);
    return !!(at & Node.DOCUMENT_POSITION_FOLLOWING) && !(at & Node.DOCUMENT_POSITION_CONTAINED_BY);
  };
  const inside = (n: Node, from: Node | null) => (!from || isAfter(from, n)) && (!end || isAfter(n, end));
  const group = s.group ? Array.from(pane.querySelectorAll('.prefs-h4')).find((h) => h.textContent?.trim() === text(s.group as string) && inside(h, sub)) : null;
  for (const key of [s.label, s.near]) {
    if (!key) continue;
    const wanted = text(key);
    const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.textContent?.trim() === wanted && n.parentElement && inside(n, group ?? sub)) return { sub, row: rowOf(n.parentElement, pane) };
    }
    // Un champ sans libellé visible porte son nom en `aria-label`.
    const named = Array.from(pane.querySelectorAll<HTMLElement>('[aria-label]')).find((el) => el.getAttribute('aria-label') === wanted && inside(el, group ?? sub));
    if (named) return { sub, row: named };
  }
  return sub ? { sub, row: null } : null;
}

/** Ce qui prend le focus dans la ligne : le choix en cours, sinon la première commande utilisable. */
export function controlOf(row: HTMLElement): HTMLElement | null {
  if (row.matches(CONTROL)) return row.matches(':disabled') ? null : row;
  return row.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')
    ?? Array.from(row.querySelectorAll<HTMLElement>(CONTROL)).find((el) => !el.matches(':disabled')) ?? null;
}

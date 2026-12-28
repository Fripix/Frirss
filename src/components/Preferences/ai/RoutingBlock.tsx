import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUiStore, normalizeAiProviderId } from '../../../stores/uiStore';
import { useAiStore } from '../../../stores/aiStore';
import { useFeedStore } from '../../../stores/feedStore';
import { useBreakpoint } from '../../../hooks/useBreakpoint';
import { groupFeedsByCategory } from '../../../lib/feedCategories';
import { autoFor, decidingCategory, panelFor, type AiAutoPrefs } from '../../../lib/aiAuto';
import { providerChoices } from '../../../lib/aiProviderChoices';
import { targetLanguage } from '../../../lib/aiLanguages';
import type { AiProviderView } from '../../../api/backend';
import type { Subscription } from '../../../types';
import ConfirmDialog from '../../ConfirmDialog';
import FeedFavicon from '../../FeedFavicon';
import { AutoSummaryConfirm, BlockTitle } from './shared';
import { PrefIntro, Segmented } from '../prefsUi';
import { ChoicePicker, type Choice } from './RoutingControls';

/** Référence stable : un `?? []` dans le sélecteur ferait rerendre sans fin. */
const NO_PROVIDERS: AiProviderView[] = [];
/** Clé de dépli du groupe « Sans catégorie » : un identifiant de catégorie commence par `user/-/label/`. */
const UNCATEGORISED = '__uncategorised';

type AutoKind = 'summary' | 'translate';

/** Les quatre réglages en oui / non ; « provider », le cinquième, choisit l'IA. */
type RowKind = 'summary' | 'translate' | 'summaryTranslate' | 'panel';
type Setting = RowKind | 'provider';

/**
 * Ce que vaut une ligne pour un réglage : sa valeur propre (`null` : aucune,
 * elle suit ce qui est au-dessus), ce que donne ce qui est au-dessus, la
 * catégorie qui en décide quand ce n'est pas celle affichée au-dessus (`by`),
 * et si « Traduire » impose un « Oui » (`viaTranslate`, « Résumé traduit »
 * seulement).
 */
type RowState = { own: boolean | null; above: boolean; by?: string; viaTranslate?: boolean };

/**
 * « Résumé traduit » sur une ligne dont l'article est traduit automatiquement :
 * le volet de lecture traduit alors le résumé quoi que dise ce réglage
 * (`ReadingPane`, `autoTranslate || …`). Seul un « Oui » propre garde son nom.
 */
function withTranslate(kind: RowKind, v: RowState, translateOn: boolean): RowState {
  return kind === 'summaryTranslate' && translateOn ? { own: v.own, above: true, viaTranslate: true } : v;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      className="flex-shrink-0 transition-transform" style={{ transform: open ? 'rotate(90deg)' : undefined }}
    >
      <path d="M6 3l5 5-5 5" />
    </svg>
  );
}

/**
 * Bloc « Par flux et catégorie » : on choisit un réglage en tête (Résumer,
 * Traduire, Résumé traduit, Panneau, IA), et chaque ligne — une par catégorie,
 * une par flux, jamais deux — porte ce réglage **écrit** : « Comme au-dessus
 * (oui) », « Oui » ou « Non » ; « Oui (par Culture) » quand un flux de deux
 * catégories suit l'autre que celle affichée au-dessus. Une phrase sous les
 * onglets dit ce que fait le réglage montré.
 *
 * Avant (1.8.0 à 1.12.0), une matrice montrait les cinq colonnes d'un coup, en
 * icônes à quatre aspects : il fallait une légende de dix lignes pour la lire,
 * et les noms des flux n'avaient plus que 9 à 10 caractères sur téléphone.
 *
 * Chaque catégorie forme un groupe cerclé : sa **bande** (nom en gras, « N
 * flux » et « , N réglés » pour le réglage montré) puis, une fois dépliée, ses
 * flux. Tout est replié à l'ouverture. Les flux sans catégorie forment un
 * dernier groupe, sans réglage de groupe. Un flux l'emporte sur sa catégorie,
 * qui l'emporte sur le réglage général.
 *
 * Entre parenthèses, ce que donne « Comme au-dessus » : calculé par les règles
 * du volet de lecture (`autoFor` / `panelFor`). Passer Traduire ou Résumer à « Oui » demande
 * une fois par compte la confirmation de coût ; Résumé traduit (un court appel
 * de plus) et Panneau n'en ont pas.
 *
 * Les catégories sont réglées par **nom** : en renommer une perd son réglage.
 */
export default function RoutingBlock() {
  const { t, i18n } = useTranslation();
  const uid = useId();
  const translationLanguage = useUiStore((s) => s.aiTranslationLanguage);
  // « Résumé FR » : la langue cible, en code court, porte le mot de la colonne sur une ligne.
  const targetCode = (translationLanguage === 'ui' ? targetLanguage(i18n?.language ?? 'fr') : translationLanguage).split('-')[0].toUpperCase();
  // Même partage que les menus du volet de lecture : souris au format bureau, doigt ailleurs.
  const breakpoint = useBreakpoint();
  const touch = breakpoint !== 'desktop';
  const providers = useAiStore((s) => s.config?.providers) ?? NO_PROVIDERS;
  const subscriptions = useFeedStore((s) => s.subscriptions);
  const categoryProviders = useUiStore((s) => s.aiCategoryProviders);
  const setCategoryProvider = useUiStore((s) => s.setAiCategoryProvider);
  const feedSettings = useUiStore((s) => s.feedSettings);
  const setFeedProvider = useUiStore((s) => s.setFeedAiProvider);
  const categoryAutoSummary = useUiStore((s) => s.aiCategoryAutoSummary);
  const categoryAutoTranslate = useUiStore((s) => s.aiCategoryAutoTranslate);
  const setCategoryAutoSummary = useUiStore((s) => s.setAiCategoryAutoSummary);
  const setCategoryAutoTranslate = useUiStore((s) => s.setAiCategoryAutoTranslate);
  const setFeedAutoSummary = useUiStore((s) => s.setFeedAiAutoSummary);
  const setFeedAutoTranslate = useUiStore((s) => s.setFeedAiAutoTranslate);
  const categoryPanel = useUiStore((s) => s.aiCategoryPanel);
  const setCategoryPanel = useUiStore((s) => s.setAiCategoryPanel);
  const setFeedPanel = useUiStore((s) => s.setFeedAiPanel);
  const categorySummaryTranslate = useUiStore((s) => s.aiCategoryAutoSummaryTranslate);
  const setCategorySummaryTranslate = useUiStore((s) => s.setAiCategoryAutoSummaryTranslate);
  const setFeedSummaryTranslate = useUiStore((s) => s.setFeedAiAutoSummaryTranslate);
  const summaryTranslate = useUiStore((s) => s.aiAutoSummaryTranslate);
  const panelAlways = useUiStore((s) => s.aiPanelAlways);
  const autoSummary = useUiStore((s) => s.aiAutoSummary);
  const summaryConfirmed = useUiStore((s) => s.aiAutoSummaryConfirmed);
  const setSummaryConfirmed = useUiStore((s) => s.setAiAutoSummaryConfirmed);
  const translateConfirmed = useUiStore((s) => s.aiAutoTranslateConfirmed);
  const setTranslateConfirmed = useUiStore((s) => s.setAiAutoTranslateConfirmed);
  // Un allumage en attente de la confirmation de coût.
  const [pending, setPending] = useState<{ kind: AutoKind; category: boolean; apply: () => void } | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [shown, setShown] = useState<Setting>('summary');
  const { categories, uncategorised } = useMemo(() => groupFeedsByCategory(subscriptions), [subscriptions]);

  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  // Les réglages synchronisés ne sont pas normalisés : une valeur corrompue vaut « par défaut ».
  const feedValue = (feedId: string) => normalizeAiProviderId(feedSettings[feedId]?.aiProvider);
  const categoryValue = (name: string) =>
    Object.hasOwn(categoryProviders, name) ? normalizeAiProviderId(categoryProviders[name]) : null;
  const autoPrefs: AiAutoPrefs = {
    feedSettings, aiCategoryAutoSummary: categoryAutoSummary, aiCategoryAutoTranslate: categoryAutoTranslate, aiAutoSummary: autoSummary,
    aiCategoryAutoSummaryTranslate: categorySummaryTranslate, aiAutoSummaryTranslate: summaryTranslate,
  };
  // Ce que donne « Comme au-dessus » pour un flux : les mêmes règles, sans ses propres valeurs.
  const abovePrefs = { ...autoPrefs, feedSettings: {}, aiCategoryPanel: categoryPanel, aiPanelAlways: panelAlways };
  /**
   * Une catégorie, même règle pour les quatre réglages : sa valeur propre,
   * sinon le réglage général. La traduction de l'article n'a pas de réglage
   * général : sans valeur propre, elle est éteinte.
   */
  const categoryValues = (kind: RowKind) => (kind === 'summary' ? categoryAutoSummary : kind === 'translate' ? categoryAutoTranslate
    : kind === 'summaryTranslate' ? categorySummaryTranslate : categoryPanel);
  const categoryState = (name: string, kind: RowKind): RowState => {
    const translateOn = Object.hasOwn(categoryAutoTranslate, name) && categoryAutoTranslate[name] === true;
    const values = categoryValues(kind);
    const own = Object.hasOwn(values, name) && typeof values[name] === 'boolean' ? values[name] : null;
    const global = kind === 'summary' ? autoSummary : kind === 'panel' ? panelAlways : kind === 'summaryTranslate' ? summaryTranslate : false;
    return withTranslate(kind, { own, above: global }, translateOn);
  };
  const feedOwn = (feedId: string, kind: RowKind): boolean | null => {
    const own = feedSettings[feedId];
    const v = kind === 'summary' ? own?.aiAutoSummary : kind === 'translate' ? own?.aiAutoTranslate
      : kind === 'summaryTranslate' ? own?.aiAutoSummaryTranslate : own?.aiPanel;
    return typeof v === 'boolean' ? v : null;
  };
  // « N réglés » : les flux qui ont leur propre valeur pour le réglage montré.
  const tuned = (feeds: Subscription[]) => feeds.filter((f) => (shown === 'provider' ? feedValue(f.id) : feedOwn(f.id, shown)) !== null).length;
  /**
   * « Non » et « Comme au-dessus » s'appliquent tout de suite ; « Oui » pour
   * Résumer ou Traduire passe d'abord, une fois par compte, par
   * l'avertissement de coût.
   */
  const switchAuto = (kind: AutoKind, category: boolean, value: boolean | null, apply: (v: boolean | null) => void) => {
    const ask = value === true && (kind === 'translate' ? !translateConfirmed : !autoSummary && !summaryConfirmed);
    if (ask) setPending({ kind, category, apply: () => apply(true) });
    else apply(value);
  };
  const confirmPending = () => {
    if (!pending) return;
    pending.apply();
    if (pending.kind === 'translate') setTranslateConfirmed(true);
    else setSummaryConfirmed(true);
    setPending(null);
  };
  // Marges serrées et espace insécable (« Résumé FR ») : les cinq mots tiennent
  // sur une ligne. Sur téléphone, trois puis deux : sinon « IA » passait seule
  // à la ligne.
  const settings: { value: Setting; label: string; text: string }[] = [
    { value: 'summary', label: t('ai.routing.autoSummary'), text: t('ai.routing.keySummary') },
    { value: 'translate', label: t('ai.routing.autoTranslate'), text: t('ai.routing.keyTranslate') },
    { value: 'summaryTranslate', label: t('ai.routing.summaryTranslateShort', { lang: targetCode }).replace(' ', '\u00a0'), text: t('ai.routing.keySummaryTranslate') },
    { value: 'panel', label: t('ai.routing.panel'), text: t('ai.routing.keyPanel') },
    { value: 'provider', label: t('ai.routing.providerColumn'), text: t('ai.routing.keyProvider') },
  ];

  /**
   * Le choix écrit d'une ligne, catégorie ou flux, pour un réglage en oui /
   * non ; `write(null)` retire la valeur propre. Sous « Traduire », un « Non »
   * ne changerait rien à la lecture : il reste dans la liste, inerte.
   */
  const yesNo = (kind: RowKind, name: string, v: RowState, category: boolean, write: (v: boolean | null) => void) => {
    const inherit = v.viaTranslate ? t('ai.routing.viaTranslate')
      : v.by === undefined ? t(v.above ? 'ai.routing.inheritOn' : 'ai.routing.inheritOff')
      : t(v.above ? 'ai.routing.byCategoryOn' : 'ai.routing.byCategoryOff', { name: v.by });
    // Sous « Traduire », un « Non » enregistré ne vaut pas : la ligne et la liste montrent ce qui s'applique.
    const value = v.viaTranslate && v.own === false ? null : v.own;
    const text = value === null ? inherit : t(value ? 'ai.routing.yes' : 'ai.routing.no');
    const menuLabel = t(kind === 'summary' ? 'ai.routing.autoSummaryFor' : kind === 'translate' ? 'ai.routing.autoTranslateFor'
      : kind === 'summaryTranslate' ? 'ai.routing.summaryTranslateFor' : 'ai.routing.panelFor', { name });
    const choices: Choice<boolean | null>[] = [
      { value: null, label: inherit },
      { value: true, label: t('ai.routing.yes') },
      { value: false, label: t('ai.routing.no'), disabled: v.viaTranslate },
    ];
    return (
      <ChoicePicker
        key={kind} name={t('ai.routing.labelValue', { label: text, value: menuLabel })} menuLabel={menuLabel}
        // Un nom de catégorie sans fin ne prend pas la place du nom du flux : coupé ici, entier dans la liste et l'infobulle.
        text={v.by === undefined ? text : <span className="block truncate max-w-[9.25rem]">{text}</span>}
        own={value !== null} choices={choices} value={value} touch={touch}
        onPick={(next) => (kind === 'summary' || kind === 'translate' ? switchAuto(kind, category, next, write) : write(next))}
      />
    );
  };
  const defaultLabel = t('ai.routing.default');
  const provider = (menuLabel: string, value: number | null, write: (v: number | null) => void) => {
    // La même règle que les sélecteurs : un fournisseur sans clé utilisable est
    // listé mais inerte, un fournisseur supprimé reste visible tant qu'il est choisi.
    const choices = providerChoices(providers, value, defaultLabel, t);
    const text = (choices.find((c) => c.value === value) ?? choices[0]).label;
    return (
      <ChoicePicker
        key="provider" name={t('ai.routing.labelValue', { label: menuLabel, value: text })} menuLabel={menuLabel} text={text}
        own={value !== null} choices={choices} value={value} touch={touch} onPick={write}
      />
    );
  };
  const categoryControl = (name: string) => {
    if (shown === 'provider') return provider(t('ai.routing.categoryProviderFor', { name }), categoryValue(name), (v) => setCategoryProvider(name, v));
    const write = shown === 'summary' ? setCategoryAutoSummary : shown === 'translate' ? setCategoryAutoTranslate
      : shown === 'summaryTranslate' ? setCategorySummaryTranslate : setCategoryPanel;
    return yesNo(shown, name, categoryState(name, shown), true, (v) => write(name, v));
  };
  const feedControl = (feed: Subscription, name: string, group: string) => {
    if (shown === 'provider') return provider(t('ai.routing.feedProviderFor', { name }), feedValue(feed.id), (v) => setFeedProvider(feed.id, v));
    const above = shown === 'panel' ? panelFor(feed.id, subscriptions, abovePrefs) : autoFor(shown, feed.id, subscriptions, abovePrefs);
    // Rangé aussi ailleurs, un flux peut suivre une autre catégorie que celle affichée au-dessus : la nommer.
    const values = categoryValues(shown);
    const decider = decidingCategory(feed, values);
    const by = decider && !(Object.hasOwn(values, group) && values[group] === decider.on) ? decider.name : undefined;
    const translateOn = shown === 'summaryTranslate' && autoFor('translate', feed.id, subscriptions, autoPrefs);
    const write = shown === 'summary' ? setFeedAutoSummary : shown === 'translate' ? setFeedAutoTranslate
      : shown === 'summaryTranslate' ? setFeedSummaryTranslate : setFeedPanel;
    return yesNo(shown, name, withTranslate(shown, { own: feedOwn(feed.id, shown), above, by }, translateOn), false, (v) => write(feed.id, v ?? ''));
  };

  const groups: { key: string; label: string; feeds: Subscription[]; category: boolean }[] = [
    ...categories.map((c) => ({ key: c.id, label: c.label, feeds: c.feeds, category: true })),
    ...(uncategorised.length ? [{ key: UNCATEGORISED, label: t('ai.routing.uncategorised'), feeds: uncategorised, category: false }] : []),
  ];

  return (
    <section className="space-y-3">
      <BlockTitle navLabel={t('preferences.navShort.routing')}>{t('ai.routing.title')}</BlockTitle>
      <PrefIntro>{t('ai.routing.hint')}</PrefIntro>
      <Segmented label={t('ai.routing.chooseSetting')} value={shown} options={settings} onChange={setShown} className={`ai-routing__settings [&>button]:px-2 ${breakpoint === 'mobile' ? '[&>button]:basis-[30%]' : ''}`} />
      <p data-routing-what className="text-[13px] leading-snug" style={{ color: 'var(--list-title)' }} aria-live="polite">
        {settings.find((x) => x.value === shown)?.text}
      </p>
      <ul className="ai-routing">
        {groups.map((group, index) => {
          const expanded = open.has(group.key);
          const count = tuned(group.feeds);
          const bodyId = `${uid}-group-${index}`;
          const name = group.label;
          return (
            <li key={group.key} className="rounded-lg" style={{ border: '1px solid var(--panel-border)' }}>
              <div
                data-routing-row="category" className={`ai-routing__row ${expanded ? 'rounded-t-[7px]' : 'rounded-[7px]'}`}
                style={{ background: 'var(--panel-header-bg)', borderBottom: expanded ? '1px solid var(--panel-border)' : undefined }}
              >
                <button
                  type="button" aria-expanded={expanded} aria-controls={expanded ? bodyId : undefined} onClick={() => toggle(group.key)}
                  className="ai-routing__name prefs-tap-row text-left cursor-pointer"
                  style={{ color: 'var(--list-title)' }}
                >
                  <Chevron open={expanded} />
                  <span className="min-w-0">
                    <span className="ai-routing__text font-semibold" title={name}>{name}</span>
                    {' '}
                    <span className="block text-xs font-normal" style={{ color: 'var(--list-summary)' }}>
                      {t('ai.routing.feedCount', { count: group.feeds.length })}
                      {count > 0 && <span style={{ color: 'var(--accent)' }}>{t('ai.routing.overrides', { count })}</span>}
                    </span>
                  </span>
                </button>
                {/* « Sans catégorie » n'est pas une catégorie : rien à y régler, ses flux ont chacun les leurs. */}
                {group.category && categoryControl(name)}
              </div>
              {expanded && (
                <ul id={bodyId} className="py-0.5">
                  {group.feeds.map((feed) => {
                    const feedName = feed.title || feed.id;
                    return (
                      <li key={feed.id} data-routing-row="feed" className="ai-routing__row ai-routing__row--feed">
                        <div className="ai-routing__name">
                          <FeedFavicon iconUrl={feed.iconUrl} title={feedName} size={14} />
                          <span className="ai-routing__text" style={{ color: 'var(--list-title)' }} title={feedName}>{feedName}</span>
                        </div>
                        {feedControl(feed, feedName, name)}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      <AutoSummaryConfirm open={pending?.kind === 'summary'} onConfirm={confirmPending} onCancel={() => setPending(null)} />
      <ConfirmDialog
        open={pending?.kind === 'translate'}
        title={t('ai.routing.translateConfirmTitle')}
        message={t(pending?.category ? 'ai.routing.translateConfirmMessageCategory' : 'ai.routing.translateConfirmMessage')}
        confirmLabel={t('ai.user.autoConfirm')}
        onConfirm={confirmPending}
        onCancel={() => setPending(null)}
      />
    </section>
  );
}

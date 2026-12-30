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
import { PrefIntro } from '../prefsUi';
import { ChoicePicker, SettingToggle } from './RoutingControls';

/** Référence stable : un `?? []` dans le sélecteur ferait rerendre sans fin. */
const NO_PROVIDERS: AiProviderView[] = [];
/** Clé de dépli du groupe « Sans catégorie » : un identifiant de catégorie commence par `user/-/label/`. */
const UNCATEGORISED = '__uncategorised';

type AutoKind = 'summary' | 'translate';

/** Les quatre réglages en oui / non ; le cinquième choisit l'IA. */
type RowKind = 'summary' | 'translate' | 'summaryTranslate' | 'panel';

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
 * Bloc « Par flux et catégorie » : une ligne par catégorie et par flux, le nom
 * et l'IA en haut, les quatre réglages en oui / non dessous, chacun un bouton
 * qui porte son mot. Tout se voit d'un coup, et un clic allume ou éteint.
 *
 * Couleur pleine : réglé sur cette ligne. Couleur pâle : la ligne suit ce qui
 * est au-dessus (la catégorie pour un flux, les réglages généraux sinon), par
 * les règles du volet de lecture (`autoFor` / `panelFor`). Un clic qui ramène à
 * ce que donne « au-dessus » retire la valeur propre : la ligne suit de
 * nouveau. Un flux de deux catégories qui suit l'autre que celle affichée
 * au-dessus le dit sous son nom.
 *
 * Avant : une matrice d'icônes (1.8.0 à 1.12.0), illisible sans une longue
 * légende et qui coupait les noms ; puis, sans être publié, un seul réglage
 * montré à la fois, où l'on ne voyait plus l'ensemble.
 *
 * Chaque catégorie forme un groupe cerclé : sa **bande** de titre (« N flux »
 * et « , N réglés »), puis, une fois dépliée, ses flux en retrait. Tout est
 * replié à l'ouverture. Les flux sans catégorie forment un dernier groupe,
 * sans réglage de groupe.
 *
 * Allumer Traduire ou Résumer demande une fois par compte la confirmation de
 * coût ; Résumé traduit (un court appel de plus) et Panneau n'en ont pas.
 *
 * Les catégories sont réglées par **nom** : en renommer une perd son réglage.
 */
export default function RoutingBlock() {
  const { t, i18n } = useTranslation();
  const uid = useId();
  const translationLanguage = useUiStore((s) => s.aiTranslationLanguage);
  // « Résumé FR » : la langue cible, en code court, tient dans un bouton.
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
  const pushToast = useUiStore((s) => s.pushToast);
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
  // Ce que donne « au-dessus » pour un flux : les mêmes règles, sans ses propres valeurs.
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
  // Sous « Traduire », le résumé est traduit de toute façon : un « Non » enregistré ne vaut pas.
  const shownOwn = (v: RowState) => (v.viaTranslate && v.own === false ? null : v.own);
  // « N réglés » : les flux qui montrent au moins une valeur propre.
  const tuned = (feeds: Subscription[], group: string) =>
    feeds.filter((f) => feedValue(f.id) !== null || settings.some(({ kind }) => shownOwn(feedState(f, group)(kind)) !== null)).length;
  /**
   * Éteindre et revenir à « au-dessus » s'appliquent tout de suite ; allumer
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
  const settings: { kind: RowKind; word: string; text: string }[] = [
    { kind: 'summary', word: t('ai.routing.autoSummary'), text: t('ai.routing.keySummary') },
    { kind: 'translate', word: t('ai.routing.autoTranslate'), text: t('ai.routing.keyTranslate') },
    { kind: 'summaryTranslate', word: t('ai.routing.summaryTranslateShort', { lang: targetCode }), text: t('ai.routing.keySummaryTranslate') },
    { kind: 'panel', word: t('ai.routing.panel'), text: t('ai.routing.keyPanel') },
  ];
  const byCategory = (v: RowState) => t(v.above ? 'ai.routing.byCategoryOn' : 'ai.routing.byCategoryOff', { name: v.by });

  /** Un bouton d'une ligne, catégorie ou flux ; `write(null)` retire la valeur propre. */
  const toggleOf = ({ kind, word, text }: (typeof settings)[number], name: string, category: boolean, v: RowState, write: (v: boolean | null) => void) => {
    const own = shownOwn(v);
    const on = own ?? v.above;
    const inert = v.viaTranslate && own === null;
    const source = own !== null ? t(own ? 'ai.routing.yes' : 'ai.routing.no') : v.viaTranslate ? t('ai.routing.viaTranslate')
      : v.by !== undefined ? byCategory(v) : t(v.above ? 'ai.routing.inheritOn' : 'ai.routing.inheritOff');
    const value = t('ai.routing.labelValue', { label: word, value: source });
    // Remis à ce que donne « au-dessus », le réglage suit de nouveau.
    const next = !on === v.above || v.viaTranslate ? null : !on;
    return (
      <SettingToggle
        key={kind} word={word} name={t('ai.routing.labelValue', { label: word, value: name })} title={`${value}\n${text}`}
        on={on} own={own !== null} inert={inert}
        onToggle={() => {
          // Le bouton reste allumé, qu'on retire un « Oui » propre ou non : dire pourquoi.
          if (v.viaTranslate) pushToast(t('ai.routing.labelValue', { label: word, value: t('ai.routing.viaTranslate') }));
          if (inert) return;
          if (kind === 'summary' || kind === 'translate') switchAuto(kind, category, next, write);
          else write(next);
        }}
      />
    );
  };
  /** Les quatre boutons, par paires : une rangée de quatre ou deux de deux, jamais trois et un. */
  const toggles = (name: string, category: boolean, state: (kind: RowKind) => RowState, write: Record<RowKind, (v: boolean | null) => void>) => (
    <div className="ai-routing__toggles">
      {[settings.slice(0, 2), settings.slice(2)].map((pair) => (
        <div key={pair[0].kind} className="ai-routing__pair">
          {pair.map((x) => toggleOf(x, name, category, state(x.kind), write[x.kind]))}
        </div>
      ))}
    </div>
  );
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
  const categoryToggles = (name: string) => toggles(name, true, (kind) => categoryState(name, kind), {
    summary: (v) => setCategoryAutoSummary(name, v),
    translate: (v) => setCategoryAutoTranslate(name, v),
    summaryTranslate: (v) => setCategorySummaryTranslate(name, v),
    panel: (v) => setCategoryPanel(name, v),
  });
  const feedState = (feed: Subscription, group: string) => (kind: RowKind): RowState => {
    const above = kind === 'panel' ? panelFor(feed.id, subscriptions, abovePrefs) : autoFor(kind, feed.id, subscriptions, abovePrefs);
    // Rangé aussi ailleurs, un flux peut suivre une autre catégorie que celle affichée au-dessus : la nommer.
    const values = categoryValues(kind);
    const decider = decidingCategory(feed, values);
    const by = decider && !(Object.hasOwn(values, group) && values[group] === decider.on) ? decider.name : undefined;
    const translateOn = kind === 'summaryTranslate' && autoFor('translate', feed.id, subscriptions, autoPrefs);
    return withTranslate(kind, { own: feedOwn(feed.id, kind), above, by }, translateOn);
  };
  const feedToggles = (feed: Subscription, name: string, state: (kind: RowKind) => RowState) => toggles(name, false, state, {
    summary: (v) => setFeedAutoSummary(feed.id, v ?? ''),
    translate: (v) => setFeedAutoTranslate(feed.id, v ?? ''),
    summaryTranslate: (v) => setFeedSummaryTranslate(feed.id, v ?? ''),
    panel: (v) => setFeedPanel(feed.id, v ?? ''),
  });

  const groups: { key: string; label: string; feeds: Subscription[]; category: boolean }[] = [
    ...categories.map((c) => ({ key: c.id, label: c.label, feeds: c.feeds, category: true })),
    ...(uncategorised.length ? [{ key: UNCATEGORISED, label: t('ai.routing.uncategorised'), feeds: uncategorised, category: false }] : []),
  ];

  return (
    <section className="space-y-3">
      <BlockTitle navLabel={t('preferences.navShort.routing')}>{t('ai.routing.title')}</BlockTitle>
      <PrefIntro>{t('ai.routing.hint')}</PrefIntro>
      <details data-routing-help className="text-[13px] leading-snug" style={{ color: 'var(--list-title)' }}>
        <summary className="ai-routing__help cursor-pointer w-fit">{t('ai.routing.help')}</summary>
        <dl className="mt-1.5 space-y-1">
          {[...settings, { kind: 'provider', word: t('ai.routing.providerColumn'), text: t('ai.routing.keyProvider') }].map((x) => (
            <div key={x.kind}><dt className="inline font-semibold">{x.word}</dt>{' '}<dd className="inline">{x.text}</dd></div>
          ))}
        </dl>
      </details>
      <ul className="ai-routing">
        {groups.map((group, index) => {
          const expanded = open.has(group.key);
          const count = tuned(group.feeds, group.label);
          const bodyId = `${uid}-group-${index}`;
          const name = group.label;
          return (
            <li key={group.key} className="ai-routing__group">
              <div
                data-routing-row="category" className={`ai-routing__row ai-routing__row--category ${expanded ? 'rounded-t-[7px]' : 'rounded-[7px]'}`}
              >
                <div className="ai-routing__head">
                  <button
                    type="button" aria-expanded={expanded} aria-controls={expanded ? bodyId : undefined} onClick={() => toggle(group.key)}
                    className="ai-routing__name prefs-tap-row text-left cursor-pointer"
                    style={{ color: 'var(--list-title)' }}
                  >
                    <Chevron open={expanded} />
                    <span className="min-w-0">
                      <span className="ai-routing__text" title={name}>{name}</span>
                      {' '}
                      <span className="ai-routing__count">
                        {t('ai.routing.feedCount', { count: group.feeds.length })}
                        {count > 0 && <span>{t('ai.routing.overrides', { count })}</span>}
                      </span>
                    </span>
                  </button>
                  {/* « Sans catégorie » n'est pas une catégorie : rien à y régler, ses flux ont chacun les leurs. */}
                  {group.category && provider(t('ai.routing.categoryProviderFor', { name }), categoryValue(name), (v) => setCategoryProvider(name, v))}
                </div>
                {group.category && categoryToggles(name)}
              </div>
              {expanded && (
                <ul id={bodyId}>
                  {group.feeds.map((feed) => {
                    const feedName = feed.title || feed.id;
                    const state = feedState(feed, name);
                    // Ce que décide une autre catégorie que celle affichée au-dessus ne se devine pas : l'écrire.
                    const elsewhere = settings.flatMap(({ kind, word }) => {
                      const v = state(kind);
                      return v.own === null && !v.viaTranslate && v.by !== undefined ? [t('ai.routing.labelValue', { label: word, value: byCategory(v) })] : [];
                    });
                    return (
                      <li key={feed.id} data-routing-row="feed" className="ai-routing__row ai-routing__row--feed">
                        <div className="ai-routing__head">
                          <div className="ai-routing__name">
                            <FeedFavicon iconUrl={feed.iconUrl} title={feedName} size={14} />
                            <span className="ai-routing__text" style={{ color: 'var(--list-title)' }} title={feedName}>{feedName}</span>
                          </div>
                          {provider(t('ai.routing.feedProviderFor', { name: feedName }), feedValue(feed.id), (v) => setFeedProvider(feed.id, v))}
                        </div>
                        {feedToggles(feed, feedName, state)}
                        {elsewhere.map((line) => <p key={line} data-routing-elsewhere className="ai-routing__elsewhere">{line}</p>)}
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

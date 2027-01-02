import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useUiStore } from '../stores/uiStore';
import { useReturnFocus } from '../hooks/useReturnFocus';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useBackLayer } from '../hooks/useAndroidBack';
import { useThemeStore } from '../stores/themeStore';
import { useFeedStore, READ_LATER_LABEL } from '../stores/feedStore';
import { useAiStore, aiEnabled, aiUsable } from '../stores/aiStore';
import { useAuthStore } from '../stores/authStore';
import { displayServers, hostnameOf } from '../lib/serverList';
import { switchToServer } from '../lib/switchServer';
import { paletteOptionId, rankCommands, type Command } from '../lib/commandPalette';
import { translateWouldAct, summarizeWouldAct } from '../lib/aiTranslateProbe';
import { probeToolbarCommands, runToolbarCommand } from '../lib/toolbarCommands';
import { nameOwners, takenBy } from '../lib/labelNames';
import { visiblePrefsSections } from '../lib/prefsSections';
import { useModeThemeNotice } from './Preferences/useModeThemeNotice';
import AddFeedDialog from './Sidebar/AddFeedDialog';
import { isBackdropClick } from '../lib/backdropClick';

/**
 * Les offres des barres portent le libellé de leur bouton. Celle dont le
 * raccourci a un autre nom se cherche aussi sous ce nom : « Tout lu » sous
 * « Tout marquer comme lu » (campagne r3, I1).
 */
const TOOLBAR_KEYWORDS: Record<string, string[]> = {
  markAllRead: ['preferences.shortcuts.markAllRead'],
};

/**
 * Entrée unique : aller à un flux, une étiquette, une vue, ou lancer une
 * action. Ouverte par ⌘K / Ctrl+K.
 *
 * Avec soixante-et-onze flux, atteindre le bon demandait de dérouler la barre
 * latérale et de lire. Rien de nouveau n'est stocké : la palette assemble ce
 * que les stores contiennent déjà.
 */
export default function CommandPalette() {
  const { t } = useTranslation();
  const open = useUiStore((s) => s.commandPaletteOpen);
  const setOpen = useUiStore((s) => s.setCommandPaletteOpen);
  useReturnFocus(open);
  // « Ajouter un flux » ouvre la même boîte que la barre latérale, qui n'est
  // pas toujours là (téléphone, mode Focus).
  const [addingFeed, setAddingFeed] = useState(false);
  useReturnFocus(addingFeed);
  const paletteRef = useRef<HTMLDivElement>(null);
  useFocusTrap(paletteRef, open);
  // Android : le retour ferme cette surface, elle seule (M-08).
  useBackLayer(open, () => setOpen(false));
  const setPanelLayout = useUiStore((s) => s.setPanelLayout);
  const openPreferences = useThemeStore((s) => s.openPreferences);

  const servers = useAuthStore((s) => s.servers);
  const activeServerId = useAuthStore((s) => s.activeServerId);
  const serverUrl = useAuthStore((s) => s.serverUrl);
  const subscriptions = useFeedStore((s) => s.subscriptions);
  const labels = useFeedStore((s) => s.labels);
  const unreadCounts = useFeedStore((s) => s.unreadCounts);
  const hasOpenArticle = useFeedStore((s) => !!s.selectedArticle);
  const aiAvailable = useAiStore(aiUsable);
  const aiOn = useAiStore(aiEnabled);
  const isAdmin = useAuthStore((s) => s.backendUser?.role === 'admin');
  const savedThemes = useThemeStore((s) => s.savedThemes);
  const themeName = useThemeStore((s) => s.theme.name);
  const followSystem = useThemeStore((s) => s.followSystem);
  const sayMode = useModeThemeNotice();
  const sayModeRef = useRef(sayMode);
  useEffect(() => { sayModeRef.current = sayMode; });

  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  // L'utilisateur a-t-il choisi une ligne (flèche, souris) depuis sa dernière
  // frappe ? Voir `noMatch`.
  const [chosen, setChosen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const commands = useMemo<Command[]>(() => {
    if (!open) return [];
    const feedStore = useFeedStore.getState();
    const close = () => setOpen(false);
    const out: Command[] = [];
    // En mode Focus, ni liste ni barre : la vue choisie ouvrait un écran vide.
    // Son premier article non lu s'ouvre dès la liste arrivée (M3, 1.10.1).
    const go = (select: () => void) => { select(); feedStore.openFirstUnreadInFocus(); };

    // Vues fixes — l'équivalent des entrées du haut de la barre latérale.
    const views: Array<[string, string, () => void]> = [
      ['all', t('sidebar.allFeeds'), () => go(() => feedStore.selectHomeAll())],
      ['unread', t('sidebar.unread'), () => go(() => feedStore.selectView(null, 'unread'))],
      ['starred', t('sidebar.starred'), () => go(() => feedStore.selectView(null, 'starred'))],
      ['readlater', t('sidebar.readLater'), () => go(() => feedStore.selectView(null, 'readlater'))],
      // Issue #35 : le flux suivant qui a des non-lus, comme la touche.
      ['nextUnreadFeed', t('preferences.shortcuts.nextUnreadFeed'), () => feedStore.selectNextUnreadFeed()],
    ];
    for (const [id, label, run] of views) {
      out.push({ id: `view:${id}`, label, group: 'views', run: () => { run(); close(); } });
    }

    // Catégories, dédupliquées : un flux les porte, elles ne sont pas listées
    // à part dans le store.
    const seenCategories = new Map<string, string>();
    for (const sub of subscriptions) {
      for (const category of sub.categories ?? []) {
        if (category.id && category.label) seenCategories.set(category.id, category.label);
      }
    }
    for (const [id, label] of seenCategories) {
      out.push({
        id: `cat:${id}`,
        label,
        group: 'categories',
        run: () => { go(() => feedStore.selectCategory({ id, label })); close(); },
      });
    }

    for (const sub of subscriptions) {
      const unread = unreadCounts[sub.id] || 0;
      out.push({
        id: `feed:${sub.id}`,
        label: sub.title,
        group: 'feeds',
        hint: unread ? String(unread) : undefined,
        run: () => { go(() => feedStore.selectView(sub)); close(); },
      });
    }

    for (const label of labels) {
      if (label.id === READ_LATER_LABEL) continue;
      const name = label.id.split('/label/').pop() ?? label.id;
      out.push({
        id: `label:${label.id}`,
        label: name,
        group: 'labels',
        run: () => { go(() => feedStore.selectView({ id: label.id, title: name } as never)); close(); },
      });
    }

    // Serveurs — seulement s'il y en a plusieurs : une entrée « basculer »
    // unique désignerait le serveur sur lequel on est déjà.
    const rows = displayServers(servers, activeServerId, serverUrl)
      .filter((srv) => !srv.synthetic && String(srv.id) !== String(activeServerId));
    for (const server of rows) {
      out.push({
        id: `server:${server.id}`,
        // Un serveur peut n'avoir pas de nom : son hôte le désigne alors,
        // comme ailleurs dans l'interface.
        label: server.name || hostnameOf(server.url),
        group: 'servers',
        hint: server.is_default ? t('servers.defaultBadge') : undefined,
        run: () => { switchToServer(server); close(); },
      });
    }

    const actions: Array<[string, string, () => void]> = [
      ['search', t('articleList.search'), () => window.dispatchEvent(new CustomEvent('frirss:open-search'))],
      ['refresh', t('sidebar.refresh'), () => { void feedStore.refresh(); }],
      ['addFeed', t('sidebar.addFeed'), () => setAddingFeed(true)],
      ['shortcuts', t('preferences.shortcuts.helpTitle'), () => useUiStore.getState().setShortcutHelpOpen(true)],
      // Le ☰ vit dans la barre de la liste, masquable : la palette garde la sortie.
      ['toggleSidebar', t('preferences.shortcuts.toggleSidebar'), () => useUiStore.getState().toggleSidebar()],
      ['layout2', t('articleList.listOnly'), () => setPanelLayout('2')],
      ['layout3', t('articleList.listAndReading'), () => setPanelLayout('3')],
      ['layoutGrid', t('articleList.gridLayout'), () => setPanelLayout('grid')],
      // Le « + » de la barre des serveurs, masquée d'office avec un seul serveur.
      ['addServer', t('servers.addTitle'), () => openPreferences('feeds', 'addServer')],
    ];
    // Résumer ou traduire l'article ouvert : n'a de sens que s'il y en a un et
    // que l'IA est utilisable. Le libellé est celui du raccourci — c'est la
    // même commande. Chacune seulement si le volet ferait quelque chose (pas
    // de résumé déjà là ou en cours ; du texte à traduire, aucune traduction
    // déjà affichée) : il le dit en répondant à une sonde (`aiTranslateProbe.ts`).
    if (hasOpenArticle && aiAvailable) {
      if (summarizeWouldAct()) {
        actions.push(['aiSummarize', t('preferences.shortcuts.summarize'), () => window.dispatchEvent(new CustomEvent('frirss:ai-summarize'))]);
      }
      if (translateWouldAct()) {
        actions.push(['aiTranslate', t('preferences.shortcuts.translate'), () => window.dispatchEvent(new CustomEvent('frirss:ai-translate'))]);
      }
    }
    for (const [id, label, run] of actions) {
      out.push({ id: `action:${id}`, label, group: 'actions', run: () => { close(); run(); } });
    }

    // Ce que les barres de la liste et du volet offrent (`toolbarCommands.ts`) :
    // un bouton masqué dans Préférences → Mise en page reste atteignable ici.
    // Fermer d'abord : « Tout lu » peut ouvrir sa boîte de confirmation.
    for (const offer of probeToolbarCommands()) {
      // « Créer l'étiquette » dépend de la saisie : ajoutée plus bas.
      if (offer.command === 'newLabel') continue;
      out.push({
        id: `toolbar:${offer.command}`,
        label: offer.label,
        keywords: TOOLBAR_KEYWORDS[offer.command]?.map((key) => t(key)),
        group: 'actions',
        run: () => { close(); runToolbarCommand(offer.command); },
      });
    }

    // Les réglages, en dernier : sans rien taper, la liste s'arrête à quarante
    // lignes, et les actions d'ici passent avant. Le nom seul (« Compte »,
    // « Night ») compte comme un début de libellé.
    out.push({
      id: 'action:followSystem',
      label: t('palette.setting', { name: t('preferences.themes.followSystem') }),
      group: 'settings',
      hint: followSystem ? t('preferences.themes.active') : undefined,
      run: () => { close(); useThemeStore.getState().setFollowSystem(!followSystem); },
    });
    for (const { name } of savedThemes) {
      if (name === themeName) continue;
      const short = name.replace(/^FriRSS /, '');
      out.push({
        id: `theme:${name}`,
        label: t('app.labelValue', { label: t('preferences.appearance.theme'), value: short }),
        keywords: [short, name],
        group: 'settings',
        run: () => { close(); sayModeRef.current(() => useThemeStore.getState().loadSavedTheme(name)); },
      });
    }
    for (const section of visiblePrefsSections({ isAdmin, aiOn })) {
      const name = t(`preferences.sections.${section}`);
      out.push({
        id: `action:prefs:${section}`,
        label: t('app.labelValue', { label: t('preferences.title'), value: name }),
        keywords: [name],
        group: 'settings',
        run: () => { close(); openPreferences(section); },
      });
    }

    return out;
  }, [open, subscriptions, labels, unreadCounts, servers, activeServerId, serverUrl, hasOpenArticle, aiAvailable, aiOn, isAdmin, savedThemes, themeName, followSystem, t, setOpen, setPanelLayout, openPreferences]);

  // Le volet de lecture accepte-t-il une étiquette nouvelle ? (sonde à l'ouverture)
  const canCreateLabel = useMemo(
    () => open && hasOpenArticle && probeToolbarCommands().some((o) => o.command === 'newLabel'),
    [open, hasOpenArticle],
  );
  const results = useMemo(() => {
    const ranked = rankCommands(commands, query);
    const name = query.trim();
    // Un nom tapé qui n'est pas déjà une étiquette : le créer sur l'article
    // ouvert. Le seul chemin quand le bouton « Étiquettes » est masqué. Pas
    // au nom d'une catégorie, même vide : FreshRSS l'ignorerait en silence.
    const exists = takenBy(name, nameOwners({ ...useFeedStore.getState(), labels })) !== null;
    if (!canCreateLabel || !name || exists) return ranked;
    return [...ranked, {
      id: 'toolbar:newLabel',
      label: t('palette.labelCreate', { name }),
      group: 'actions',
      run: () => { setOpen(false); runToolbarCommand('newLabel', name); },
    }];
  }, [commands, query, canCreateLabel, labels, t, setOpen]);

  // Rien ne correspond, seule « Créer l'étiquette … » reste : elle n'est pas
  // sous le curseur tant qu'on ne l'a pas choisie (↓, ↑, souris). Une faute de
  // frappe + Entrée posait sinon une étiquette sur l'article ouvert.
  const noMatch = results.length > 0 && results.every((c) => c.id === 'toolbar:newLabel');
  const active = noMatch && !chosen ? -1 : cursor;

  // Repartir du haut à chaque frappe : le curseur d'une liste précédente n'a
  // aucun sens sur la suivante.
  useEffect(() => { setCursor(0); setChosen(false); }, [query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setCursor(0);
      inputRef.current?.focus();
    }
  }, [open]);

  // Garder l'élément sous le curseur visible quand on descend au clavier.
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  // Ouverte, elle est devant tout le reste : Échap est à elle, où que soit le
  // focus. Sur `window` en capture, donc avant les boîtes du dessous : elles
  // l'écoutent sur le document et se fermaient les premières (« Ajouter un flux »
  // y perdait l'adresse tapée). Seule une question s'affiche par-dessus.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if ([...document.querySelectorAll('.confirm-dialog-root')].some((d) => !d.closest('.article-content'))) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, setOpen]);

  // À la même place, palette ouverte ou non : ⌘K par-dessus ne vide pas la saisie.
  const addFeed = addingFeed && <AddFeedDialog onClose={() => setAddingFeed(false)} />;
  if (!open) return <>{addFeed}{null}</>;

  // Écouté sur toute la boîte, pas sur le seul champ : une option qui a pris
  // le focus (un clic, un lecteur d'écran) laissait les flèches sans effet.
  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setChosen(true);
      setCursor(active < 0 ? 0 : Math.min(active + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setChosen(true);
      setCursor(Math.max(active - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      results[active]?.run();
    }
  }

  // Une suite de lignes par famille : la liste ne contient que des groupes
  // nommés, les groupes que des options (structure listbox/option valide ; un
  // <li> s'intercalait entre la liste et ses options).
  const sections: Array<{ group: string; rows: Array<{ command: Command; index: number }> }> = [];
  results.forEach((command, index) => {
    const last = sections.at(-1);
    if (last && last.group === command.group) last.rows.push({ command, index });
    else sections.push({ group: command.group, rows: [{ command, index }] });
  });

  return <>{addFeed}{createPortal(
    <div className="palette-backdrop" onClick={(e) => { if (isBackdropClick(e)) setOpen(false); }} role="presentation">
      <div
        ref={paletteRef}
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label={t('palette.title')}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="palette__input"
          placeholder={t('palette.placeholder')}
          aria-label={t('palette.placeholder')}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-results"
          aria-activedescendant={results[active] ? paletteOptionId(results[active].id) : undefined}
        />

        {/* Au-dessus de « Créer l'étiquette … » quand rien d'autre ne
            correspond : la proposition n'est pas un résultat. */}
        {(results.length === 0 || noMatch) && <p className="palette__empty">{t('palette.empty')}</p>}
        {results.length > 0 && (
          <div className="palette__results" id="palette-results" role="listbox" aria-label={t('palette.title')} ref={listRef}>
            {sections.map(({ group, rows }) => (
              <div key={group + rows[0].index} role="group" aria-label={t(`palette.group.${group}`)}>
                <div className="palette__group" aria-hidden="true">
                  {t(`palette.group.${group}`)}
                </div>
                {rows.map(({ command, index }) => (
                  <button
                    key={command.id}
                    type="button"
                    // Hors de la tabulation : le focus reste dans le champ, le
                    // curseur passe par `aria-activedescendant` (combobox).
                    tabIndex={-1}
                    id={paletteOptionId(command.id)}
                    role="option"
                    aria-selected={index === active}
                    data-active={index === active}
                    className="palette__item"
                    // `mousemove`, pas `mouseenter` : une liste qui se
                    // redessine sous un pointeur immobile ne doit pas déplacer
                    // le curseur — ni armer « Créer l'étiquette … ».
                    onMouseMove={() => { if (index !== active) { setChosen(true); setCursor(index); } }}
                    onClick={() => command.run()}
                  >
                    <span className="palette__label" dir="auto">{command.label}</span>
                    {command.hint && <span className="palette__hint">{command.hint}</span>}
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}

        <p className="palette__foot">{t('palette.navHint')}</p>
      </div>
    </div>,
    document.body
  )}</>;
}

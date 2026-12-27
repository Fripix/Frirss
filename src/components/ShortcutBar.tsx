import { useTranslation } from 'react-i18next';
import { useUiStore, shortcutGroups, AI_SHORTCUTS, INSTAPAPER_SHORTCUT } from '../stores/uiStore';
import { useInstapaperStore, instapaperConnected } from '../stores/instapaperStore';
import { useFeedStore } from '../stores/feedStore';
import { useAiStore, aiUsable } from '../stores/aiStore';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { commandKeyLabel } from '../lib/platformKeys';
import { keyLabel } from '../lib/keyLabel';
import { effectiveLayout } from '../lib/effectiveLayout';
import { useAuthStore } from '../stores/authStore';


export default function ShortcutBar() {
  const { t } = useTranslation();
  const shortcuts = useUiStore((s) => s.shortcuts);
  const readingFocus = useUiStore((s) => s.readingFocus);
  const panelLayout = useUiStore((s) => s.panelLayout);
  const feedSettings = useUiStore((s) => s.feedSettings);
  const selectedFeedId = useFeedStore((s) => s.selectedFeed?.id);
  const activeServerId = useAuthStore((s) => s.activeServerId);
  const selectedArticle = useFeedStore((s) => s.selectedArticle);
  const aiAvailable = useAiStore(aiUsable);
  const instapaperOn = useInstapaperStore(instapaperConnected);
  const breakpoint = useBreakpoint();
  const barShown = useUiStore((s) => s.toolbarVisibility.shortcutBar);
  const setCommandPaletteOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const setShortcutHelpOpen = useUiStore((s) => s.setShortcutHelpOpen);

  // No keyboard shortcuts bar on touch devices. Sur desktop, masquable depuis
  // Préférences → Mise en page : le volet et la liste récupèrent sa hauteur.
  if (breakpoint !== 'desktop' || !barShown) return null;

  const context = selectedArticle ? 'reading' : 'list';
  // Un raccourci pour une fonction éteinte n'est que du bruit.
  const actions = (shortcutGroups[context] || shortcutGroups.list)
    .filter((a) => !AI_SHORTCUTS.includes(a) || aiAvailable)
    .filter((a) => a !== INSTAPAPER_SHORTCUT || instapaperOn)
    // Une action sans touche (`''` : sa touche par défaut était déjà prise) n'a rien à montrer.
    .filter((a) => !!shortcuts[a]);

  // Escape isn't a configurable shortcut; surface it contextually so users know
  // it exits Focus mode / returns from an open card to the grid.
  const escLabel = readingFocus
    ? t('preferences.shortcuts.escExitFocus')
    // La disposition du flux s'il a la sienne : c'est elle qu'Échap suit (`useKeyboardNav`).
    : effectiveLayout(panelLayout, feedSettings, selectedFeedId, activeServerId) === 'grid' && selectedArticle
      ? t('preferences.shortcuts.escBackToGrid')
      : null;

  // Les deux entrées « toujours là » — la palette et l'aide-mémoire — sont
  // séparées du reste : elles ne sont pas réassignables et ne dépendent pas du
  // contexte, contrairement à tout ce qui les précède.
  // Dessinées comme des touches, elles se cliquent aussi : à la souris, ou sur
  // une tablette sans clavier, c'est le seul accès visible à l'une et à l'autre.
  const globals: Array<[string, string, () => void]> = [
    [`${commandKeyLabel()}K`, t('palette.title'), () => setCommandPaletteOpen(true)],
    ['?', t('preferences.shortcuts.helpTitle'), () => setShortcutHelpOpen(true)],
  ];

  return (
    <div
      className="flex-shrink-0 flex items-center gap-3 edge-px-3 py-1"
      style={{
        background: 'var(--panel-header-bg)',
        borderTop: '1px solid var(--panel-border)',
      }}
    >
      {/* Une seule ligne : un raccourci qui ne tient pas passe à la ligne
          suivante, rognée, au lieu de faire défiler la barre (1280 px avec un
          article ouvert). L'ordre de shortcutGroups fait la priorité, après
          Échap : la seule sortie du mode Focus ne doit pas être rognée.
          19 px : la touche en fait 18, plus son liseré d'1 px ; gap-y-2 pousse
          la rangée suivante (dès 26 px) entièrement hors de la zone. */}
      <div data-shortcut-context className="flex-1 min-w-0 h-[19px] overflow-hidden flex flex-wrap items-center gap-x-3 gap-y-2">
        {escLabel && (
          <div className="flex items-center gap-1 flex-shrink-0">
            <kbd
              className="inline-flex items-center justify-center min-w-[20px] h-[18px] px-1 text-[9px] font-mono font-medium rounded"
              style={{
                background: 'var(--panel-bg)',
                border: '1px solid var(--panel-border)',
                color: 'var(--list-title)',
                boxShadow: '0 1px 0 var(--panel-border)',
              }}
            >
              {keyLabel('Escape', t)}
            </kbd>
            <span className="text-[9px]" style={{ color: 'var(--list-summary)' }}>
              {escLabel}
            </span>
          </div>
        )}
        {actions.map((action) => (
          <div key={action} className="flex items-center gap-1 flex-shrink-0">
            <kbd
              className="inline-flex items-center justify-center min-w-[20px] h-[18px] px-1 text-[9px] font-mono font-medium rounded"
              style={{
                background: 'var(--panel-bg)',
                border: '1px solid var(--panel-border)',
                color: 'var(--list-title)',
                boxShadow: '0 1px 0 var(--panel-border)',
              }}
            >
              {keyLabel(shortcuts[action], t)}
            </kbd>
            <span className="text-[9px]" style={{ color: 'var(--list-summary)' }}>
              {t(`preferences.shortcuts.${action}`)}
            </span>
          </div>
        ))}
      </div>

      {/* Les globales, poussées à droite et jamais rognées. */}
      <div
        className="flex items-center gap-3 flex-shrink-0 pl-3"
        style={{ borderLeft: '1px solid var(--panel-border)' }}
      >
        {globals.map(([key, label, open]) => (
          <button key={key} type="button" onClick={open} className="shortcut-global flex items-center gap-1 flex-shrink-0 rounded">
            <kbd
              className="inline-flex items-center justify-center min-w-[20px] h-[18px] px-1 text-[9px] font-mono font-medium rounded"
              style={{
                background: 'var(--panel-bg)',
                border: '1px solid var(--panel-border)',
                color: 'var(--accent)',
                boxShadow: '0 1px 0 var(--panel-border)',
              }}
            >
              {key}
            </kbd>
            <span className="text-[9px]" style={{ color: 'var(--list-summary)' }}>
              {label}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

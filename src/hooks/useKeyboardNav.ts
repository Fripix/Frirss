import { useEffect } from 'react';
import { isOffline } from '../lib/network';
import { useFeedStore } from '../stores/feedStore';
import { useAiStore, aiUsable } from '../stores/aiStore';
import { useInstapaperStore, instapaperConnected, INSTAPAPER_SAVE_EVENT } from '../stores/instapaperStore';
import { useUiStore } from '../stores/uiStore';
import { effectiveLayout } from '../lib/effectiveLayout';
import { useAuthStore } from '../stores/authStore';
import { openExternal } from '../lib/openExternal';
import { safeHref } from '../lib/safeHref';
import { shortcutKey } from '../lib/shortcutKeys';
import { inSidewaysScroller } from '../lib/horizontalScroller';
import { PAGE_ARTICLE_EVENT } from '../lib/pageArticle';
import { probeToolbarCommands, runToolbarCommand } from '../lib/toolbarCommands';

// Actions qui ne sont pas idempotentes : les rejouer défait ou multiplie.
// `nextUnreadFeed` aussi : une touche tenue sauterait de flux en flux.
// `markAllRead` aussi : une touche tenue rouvrirait la confirmation, ou marquerait flux après flux.
const TOGGLE_ACTIONS = ['toggleStar', 'readLater', 'toggleSidebar', 'openOriginal', 'nextUnreadFeed', 'instapaper', 'markAllRead'];

/** Ce qu'Espace presse ou lit : il y garde son rôle. */
const TAKES_SPACE = 'button, summary, video, audio, iframe, [role="button"], [role="switch"], [role="checkbox"], [role="radio"], [role="tab"], [role="slider"], [role="separator"]';

export function useKeyboardNav(): void {
  const shortcuts = useUiStore((s) => s.shortcuts);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);

  useEffect(() => {
    // L'élément qui tient le focus d'un clic, pas du clavier.
    let clicked: EventTarget | null = null;
    let pointing = false;
    const onPointer = (e: Event) => {
      pointing = true;
      const active = document.activeElement;
      if (active?.contains(e.target as Node)) clicked = active;
    };
    const onFocus = (e: Event) => { clicked = pointing ? e.target : null; };
    const onAnyKey = () => { pointing = false; };

    function handleKeyDown(e: KeyboardEvent) {
      // Palette de commandes — AVANT le filtre des champs de saisie : ⌘K doit
      // fonctionner même le curseur dans la recherche, c'est la convention.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        // Sauf sous une question : la palette s'y ouvrait dessous, grisée, et
        // recevait la frappe.
        if (Array.from(document.querySelectorAll('.confirm-dialog-root')).some((d) => !d.closest('.article-content'))) return;
        const ui = useUiStore.getState();
        ui.setCommandPaletteOpen(!ui.commandPaletteOpen);
        return;
      }

      // Ignore when typing in an input/textarea/contenteditable, or in a
      // focused <select> (its type-ahead picks options letter by letter).
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      // Une boîte ouverte (préférences, confirmation, palette, feuille du bas,
      // aide-mémoire) possède le clavier : rien ne doit agir sur l'article
      // qu'elle recouvre — surtout pas `s`, qui peut lancer un appel payant
      // derrière les préférences, où le panneau de lecture reste monté. Un
      // simple bouton hors boîte, lui, garde les raccourcis : après un clic
      // dans la barre d'outils, le focus y reste, et j/k doivent suivre.
      // Seules les boîtes de l'app comptent : le corps d'un article
      // (`.article-content`, y compris l'aperçu du balayage) peut porter une
      // modale de newsletter en `role="dialog"`, que DOMPurify conserve — elle
      // coupait tous les raccourcis tant que l'article restait ouvert.
      if (Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).some((d) => !d.closest('.article-content'))) return;
      // Un menu (« Traduire en… », « Résumer avec… ») n'est pas une boîte,
      // mais quand le focus est sur une de ses entrées, il possède le clavier
      // lui aussi : `t` y lançait une traduction payante derrière le menu.
      if (target?.closest?.('[role="menu"]')) return;
      // Une surface flottante ouverte (menu contextuel d'article ou de flux,
      // sélecteur de catégorie, Popover) possède le clavier quel que soit le
      // focus. Le test précédent ne la voit que si le focus est DANS un
      // `role="menu"` : le menu d'article n'en a pas (boutons simples, voulu),
      // les deux autres sont des portails nus, et un Popover reste ouvert quand
      // le focus est ailleurs — `t` et `s` lançaient alors un appel d'IA payant
      // derrière lui. Chaque surface marque la racine de son portail avec
      // `data-floating-surface` ; Échap reste à elle (elle l'écoute elle-même).
      // ⌘K, traité plus haut, garde son comportement. Comme pour les boîtes,
      // seules celles de l'app comptent : le corps d'un article pourrait
      // porter l'attribut (le sanitizer le retire, cette garde ne s'y fie pas).
      if (Array.from(document.querySelectorAll('[data-floating-surface]')).some((el) => !el.closest('.article-content'))) return;

      // Un Échap déjà traité appartient à la surface qui l'a traité. Les
      // Préférences se ferment dans leur gestionnaire React ; dans un vrai
      // navigateur, la file des microtâches se vide entre deux écouteurs, React
      // rend aussitôt, et la boîte a déjà quitté le DOM quand la touche atteint
      // `window` : la garde ci-dessus ne la voit plus, et le même Échap
      // refermait aussi l'article ouvert en grille (ou quittait le mode Focus).
      if (e.key === 'Escape' && e.defaultPrevented) return;

      // Escape leaves Reading Focus mode (only when active — otherwise let other
      // handlers, e.g. search / preferences, deal with Escape).
      if (e.key === 'Escape' && useUiStore.getState().readingFocus) {
        e.preventDefault();
        useUiStore.getState().setReadingFocus(false);
        return;
      }

      // In grid layout, Escape closes the reader overlay and returns to the grid.
      const ui = useUiStore.getState();
      const layout = effectiveLayout(ui.panelLayout, ui.feedSettings, useFeedStore.getState().selectedFeed?.id, useAuthStore.getState().activeServerId);
      if (e.key === 'Escape'
          && layout === 'grid'
          && useFeedStore.getState().selectedArticle) {
        e.preventDefault();
        useFeedStore.getState().selectArticle(null);
        return;
      }

      // Une touche tenue avec ⌘, Ctrl ou Alt appartient au navigateur ou au
      // système (⌘R recharge, Ctrl+L va à la barre d'adresse…) : on la laisse
      // passer sans `preventDefault`. Seul ⌘K, plus haut, fait exception.
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      // Dans un tableau ou du code de l'article qui déborde, ← et → le font
      // défiler, même arrivés au bout. Les autres touches gardent leur raccourci.
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && inSidewaysScroller(target)) return;

      // La casse d'une lettre suit Maj, pas le verrouillage des majuscules.
      const key = shortcutKey(e);
      // Sans nom de touche, l'événement valait `''`, soit toutes les actions sans touche.
      if (!key) return;

      // Aide-mémoire des raccourcis. Placé avant les raccourcis configurables :
      // `?` n'est pas réassignable, et le laisser en dernier permettrait de le
      // masquer en l'attribuant à une action.
      if (key === '?') {
        if (e.repeat) return;
        e.preventDefault();
        useUiStore.getState().setShortcutHelpOpen(!useUiStore.getState().shortcutHelpOpen);
        return;
      }

      // Espace : l'article descend d'un écran, puis le suivant s'ouvre. Pas
      // réassignable non plus ; donné à une action par un ancien réglage, il lui reste.
      if (key === ' ' && !Object.values(shortcuts).includes(' ')) {
        if (!useFeedStore.getState().selectedArticle) return;
        const pressed = target?.closest?.<HTMLElement>(TAKES_SPACE);
        if (pressed) {
          // Le focus reste sur un bouton cliqué à la souris (l'étoile, un flux) :
          // Espace le pressait de nouveau. Le quitter suffit, relâchement compris.
          if (pressed !== clicked || pressed.matches('video, audio, iframe')) return;
          pressed.blur();
        }
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(PAGE_ARTICLE_EVENT, { detail: { up: e.shiftKey, repeat: e.repeat } }));
        return;
      }

      // Une touche maintenue se répète : les flèches doivent continuer de
      // défiler, mais une bascule ou une ouverture d'onglet ne doit pas se
      // rejouer à chaque répétition.
      if (e.repeat && TOGGLE_ACTIONS.some((a) => shortcuts[a] === key)) return;

      const store = useFeedStore.getState();

      if (key === shortcuts.nextArticle) {
        e.preventDefault();
        store.selectNextArticle();
      } else if (key === shortcuts.prevArticle) {
        e.preventDefault();
        store.selectPrevArticle();
      } else if (key === shortcuts.openArticle) {
        e.preventDefault();
        if (!store.selectedArticle) {
          // Select first article if none selected
          if (store.articles.length) store.selectArticle(store.articles[0]);
        }
        // In 2-panel mode, this naturally opens the article
      } else if (key === shortcuts.markUnread) {
        e.preventDefault();
        if (store.selectedArticle && store.selectedArticle.read) {
          store.toggleRead(store.selectedArticle);
        }
      } else if (key === shortcuts.toggleStar) {
        e.preventDefault();
        if (store.selectedArticle) {
          store.toggleStar(store.selectedArticle);
        }
      } else if (key === shortcuts.markRead) {
        e.preventDefault();
        if (store.selectedArticle && !store.selectedArticle.read) {
          store.toggleRead(store.selectedArticle);
        }
      } else if (key === shortcuts.openOriginal) {
        e.preventDefault();
        openExternal(store.selectedArticle?.url);
      } else if (key === shortcuts.toggleSidebar) {
        e.preventDefault();
        toggleSidebar();
      } else if (key === shortcuts.readLater) {
        e.preventDefault();
        if (store.selectedArticle) {
          store.toggleReadLater(store.selectedArticle);
        }
      } else if (key === shortcuts.nextUnreadFeed) {
        // Issue #35 : le flux suivant qui a des non-lus, sans rien marquer.
        e.preventDefault();
        store.selectNextUnreadFeed();
      } else if (key === shortcuts.markAllRead
          && probeToolbarCommands().some((o) => o.command === 'markAllRead')) {
        // Discussion #40. La liste exécute sa propre commande, celle de son
        // bouton « Tout lu » : même confirmation, même annulation, même
        // passage au suivant (issue #35). Là où elle ne l'offre pas (Favoris,
        // À lire plus tard, pas de liste), la touche reste au navigateur.
        e.preventDefault();
        runToolbarCommand('markAllRead');
      } else if (key === shortcuts.search) {
        e.preventDefault();
        // Ask the list to open its search. Focusing the input directly could
        // never work: it is only rendered once the search is already open.
        window.dispatchEvent(new CustomEvent('frirss:open-search'));
      } else if ((key === shortcuts.summarize || key === shortcuts.translate)
          && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat
          && store.selectedArticle
          && aiUsable(useAiStore.getState())) {
        // Résumer (`s`) et traduire (`t`) partagent cette garde. Pas de `else`
        // nu : sans IA utilisable ou sans article, la touche n'appartient à
        // personne et doit rester disponible au navigateur. Les modificateurs
        // aussi : ⌘S / Ctrl+S est « Enregistrer », ⌘T / Ctrl+T un nouvel
        // onglet, et ne doivent ni être bloqués ni déclencher un appel
        // (peut-être payant). Une touche maintenue (`repeat`) n'en relance pas
        // un à chaque répétition.
        e.preventDefault();
        const event = key === shortcuts.summarize ? 'frirss:ai-summarize' : 'frirss:ai-translate';
        window.dispatchEvent(new CustomEvent(event));
      } else if (key === shortcuts.instapaper
          && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat
          && store.selectedArticle
          && safeHref(store.selectedArticle.url)
          && !isOffline()
          && instapaperConnected(useInstapaperStore.getState())) {
        // Discussion #36. Même garde que l'IA : sans article à adresse web,
        // hors ligne ou sans compte Instapaper branché, personne n'écoute
        // l'événement — la touche reste alors au navigateur au lieu d'être
        // avalée sans effet. Le volet refait ces contrôles et écarte un envoi
        // déjà en cours, exactement comme pour son bouton.
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(INSTAPAPER_SAVE_EVENT));
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keydown', onAnyKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('focusin', onFocus);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keydown', onAnyKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('focusin', onFocus);
    };
  }, [shortcuts, toggleSidebar]);
}

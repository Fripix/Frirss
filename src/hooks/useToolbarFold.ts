import { useLayoutEffect, type RefObject } from 'react';
import { markOrphanSeparators } from '../lib/orphanSeparators';

/**
 * Replie les libellés d'une barre d'action EN MESURANT : celle du volet de lecture,
 * et la ligne d'actions de la liste.
 *
 * Écrit `data-fold` sur l'élément, impérativement : `"0"` (tout tient), `"1"`
 * (libellés secondaires masqués : Étiquettes, Partager, Ouvrir l'original), `"2"` (tous
 * masqués). On part de `"0"`, on mesure (`scrollWidth > clientWidth` = la barre
 * déborde), on passe à `"1"`, on mesure encore, et seulement si ça déborde
 * toujours on passe à `"2"`. Le CSS fait le reste (`index.css`).
 *
 * Jamais d'attribut posé par le JSX ni d'état : React n'écraserait pas la
 * valeur, et aucun rendu n'est déclenché — donc aucune boucle. La largeur de la
 * barre ne dépend pas de son contenu, la mesure est stable. Sa hauteur peut en
 * dépendre (`.list-actions` passe à la ligne au dernier niveau), et une mesure part
 * alors sur le contenu du moment. `deps` : tout ce qui change le contenu de la barre,
 * un libellé comme un bouton qui apparaît ou disparaît.
 *
 * Un titre dans la barre (`[data-fold-title]`, la liste seule) : il se coupait avant
 * que la ligne déborde, et « Tous les flux » devenait « Tous le… » sur une tablette
 * debout. Court (`SHORT_TITLE_EM`), un titre coupé compte donc comme un débordement,
 * si un palier suffit à le rendre entier. Un long nom de flux ne change rien : il
 * ferait perdre leurs mots aux boutons de chaque flux.
 *
 * Après le palier, chaque trait `[data-toolbar-sep]` resté seul au bout ou en
 * tête d'une ligne reçoit `data-orphan` (`markOrphanSeparators`) ; seule la
 * liste en pose.
 */
/** « Tous les flux » dans la plus longue des dix langues fait 8,5 fois la taille du titre. */
const SHORT_TITLE_EM = 9;

function cutShortTitle(title: HTMLElement | null): boolean {
  if (!title || title.scrollWidth <= title.clientWidth) return false;
  return title.scrollWidth <= SHORT_TITLE_EM * (parseFloat(getComputedStyle(title).fontSize) || 16);
}

export function useToolbarFold(ref: RefObject<HTMLElement | null>, deps: unknown[]): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const overflows = () => el.scrollWidth > el.clientWidth;
    const LEVELS = ['0', '1', '2'];
    const fold = () => {
      let level = 0;
      el.dataset.fold = '0';
      while (level < 2 && overflows()) el.dataset.fold = LEVELS[++level];
      const title = el.querySelector<HTMLElement>('[data-fold-title]');
      for (let more = level; cutShortTitle(title);) {
        if (more === 2) { el.dataset.fold = LEVELS[level]; return; }
        el.dataset.fold = LEVELS[++more];
      }
    };
    // Une fois le palier choisi, la barre a peut-être passé à la ligne : un
    // trait séparateur resté seul en bout de ligne est marqué, puis rendu
    // invisible par le CSS (`orphanSeparators.ts`).
    const measure = () => {
      fold();
      markOrphanSeparators(el);
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, ...deps]);
}

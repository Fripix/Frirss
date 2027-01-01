/**
 * Le toucher qui ferme un menu flottant ne fait que cela. Ces menus se ferment
 * dès l'appui (`pointerdown`), et le clic qui suit tombait sur ce qui est
 * dessous : sur iPad, l'article s'ouvrait. Les menus posés sur un voile
 * (`Popover`, la feuille du bas) n'ont pas ce défaut.
 *
 * Au doigt et au stylet seulement : à la souris, le clic traverse, comme
 * toujours. La consigne tombe au premier clic, ou si le geste n'en donne pas
 * (défilement, appui long) : au `pointercancel`, sinon à l'appui suivant.
 */
export function absorbOutsideTap(e: Event): void {
  const { pointerType } = e as PointerEvent;
  if (pointerType !== 'touch' && pointerType !== 'pen') return;
  const done = () => {
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('pointercancel', done, true);
    window.removeEventListener('pointerdown', done, true);
  };
  const onClick = (click: MouseEvent) => {
    if (!click.detail) return; // Entrée au clavier, lecteur d'écran
    done();
    click.preventDefault();
    click.stopPropagation();
  };
  window.addEventListener('click', onClick, true);
  window.addEventListener('pointercancel', done, true);
  window.addEventListener('pointerdown', done, true);
}

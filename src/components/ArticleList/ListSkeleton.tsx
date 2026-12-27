/**
 * Lignes d'attente de la liste, pendant le premier chargement.
 *
 * Elles reprennent la forme des vraies lignes du mode choisi, pour que la liste
 * ne saute pas quand les articles arrivent (idée de la campagne 1.9.2) :
 * - Aperçu : une vignette de la largeur réglée (`--list-thumb-w`, même règle
 *   que `.article-row__thumb`), puis source, titre et résumé ;
 * - Standard : pas de vignette ;
 * - Compact : une seule ligne.
 * Avant, chaque ligne avait une vignette de 80 × 64 quel que soit le réglage.
 */
export function ListSkeleton({ viewMode }: { viewMode: string }) {
  const compact = viewMode === 'compact';
  return (
    <div className="py-2" data-list-skeleton={compact ? 'compact' : viewMode === 'preview' ? 'preview' : 'simple'}>
      {[...Array(compact ? 14 : 8)].map((_, i) =>
        compact ? (
          <div key={i} className="flex items-center gap-2 edge-px-4 py-2" style={{ borderBottom: '1px solid var(--panel-border)' }}>
            <div className="skeleton h-3 w-16 flex-shrink-0" />
            <div className="skeleton h-3.5 flex-1" />
          </div>
        ) : (
          <div key={i} className="flex gap-3 edge-px-4 py-3" style={{ borderBottom: '1px solid var(--panel-border)' }}>
            {viewMode === 'preview' && <div className="skeleton list-skeleton__thumb rounded flex-shrink-0" />}
            <div className="flex-1 space-y-2 py-1">
              <div className="skeleton h-3 w-24" />
              <div className="skeleton h-4 w-full" />
              <div className="skeleton h-3 w-3/4" />
            </div>
          </div>
        ),
      )}
    </div>
  );
}

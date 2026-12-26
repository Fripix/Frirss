/**
 * La dernière copie connue de compteurs du serveur, par compte et serveur
 * (portée), pour une relance hors ligne.
 *
 * Elle dit ce que FreshRSS COMPTE : le dernier relevé, plus les gestes qu'il a
 * confirmés depuis. Un geste en attente n'y entre pas : la file, gardée à
 * part, s'applique à la relance, et il serait compté deux fois.
 */
export type Counts = Record<string, number>;

export function createKeptCounts(
  load: (scope: string) => Promise<Counts | undefined>,
  save: (scope: string, counts: Counts) => void,
) {
  const known = new Map<string, Counts>();
  const readings = new Map<string, number>();

  /** La copie de cette portée, relue du stockage au premier besoin. */
  async function get(scope: string): Promise<Counts | undefined> {
    if (known.has(scope)) return known.get(scope);
    let stored: Counts | undefined;
    try { stored = await load(scope); } catch { return known.get(scope); }
    if (!known.has(scope) && stored && Object.keys(stored).length) known.set(scope, stored);
    return known.get(scope);
  }

  return {
    get,
    /** Combien de relevés reçus pour cette portée : un geste qui en voit passer
     *  un pendant son envoi ne sait pas s'il y est déjà compté. */
    readings: (scope: string) => readings.get(scope) ?? 0,
    /** Un relevé du serveur : il a le dernier mot. */
    fresh(scope: string, counts: Counts): void {
      readings.set(scope, (readings.get(scope) ?? 0) + 1);
      known.set(scope, counts);
      save(scope, counts);
    },
    /** Un changement confirmé par le serveur. Sans copie, il n'y a rien à tenir à jour. */
    async patch(scope: string, change: (counts: Counts) => Counts): Promise<void> {
      if (!await get(scope)) return;
      const counts = known.get(scope);
      if (!counts) return; // oubliée pendant la lecture
      const next = change(counts);
      if (next === counts) return;
      known.set(scope, next);
      save(scope, next);
    },
    /** La déconnexion a effacé les copies de ce compte : la mémoire aussi. */
    forget(accountPrefix: string): void {
      for (const scope of [...known.keys()]) if (scope.startsWith(accountPrefix)) known.delete(scope);
    },
  };
}

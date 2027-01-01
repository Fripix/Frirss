/**
 * Combien de mots-clés d'un article tiennent sur une ligne (`ArticleTags`).
 * Calcul seul : les largeurs sont mesurées par le composant.
 */
export interface KeywordRoom {
  /** Largeur naturelle de chaque mot-clé, dans l'ordre. */
  keywords: readonly number[];
  /** La pastille « +N », à son plus large. */
  more: number;
  /** La ligne entière. */
  width: number;
  /** Ce que les étiquettes du lecteur occupent déjà de leur dernière ligne. */
  used: number;
  /** « Résumer », qui suit les mots-clés ; 0 : absent. */
  after: number;
  gap: number;
}

export interface KeywordFit {
  shown: number;
  /** Plafond des mots-clés et de leur « +N » quand le premier doit être coupé. */
  maxWidth: number | null;
}

/** En deçà, un mot-clé coupé ne se lit plus : « Résumer » passe à la ligne. */
const MIN_CUT_PX = 64;

/** Combien de mots-clés ENTIERS tiennent, la place du « +N » gardée s'il en reste. */
function whole({ keywords, more, gap }: KeywordRoom, room: number): number {
  let end = 0;
  let shown = 0;
  for (const [i, w] of keywords.entries()) {
    end += (i ? gap : 0) + w;
    if (end > room) return shown;
    if (i === keywords.length - 1) return keywords.length;
    if (end + gap + more <= room) shown = i + 1;
  }
  return shown;
}

/**
 * À côté des étiquettes si au moins un mot-clé entier y tient, sinon sur leur
 * propre ligne ; et là, si même le premier est trop long, il est coupé.
 */
export function fitKeywords(r: KeywordRoom): KeywordFit {
  const { keywords, width, gap } = r;
  const all = keywords.length;
  if (!all || width <= 0) return { shown: all, maxWidth: null };
  const line = width - (r.after ? r.after + gap : 0);
  const beside = r.used ? whole(r, line - r.used - gap) : 0;
  if (beside) return { shown: beside, maxWidth: null };
  const own = whole(r, line);
  if (own) return { shown: own, maxWidth: null };
  // Un « +1 » pas moins large que le mot-clé qu'il cache n'économise rien.
  const last = all === 2 && keywords[1] <= r.more ? keywords[1] : r.more;
  const cut = all === 1 ? line : line - gap - last;
  if (r.after && cut < Math.min(keywords[0], MIN_CUT_PX)) return fitKeywords({ ...r, after: 0, used: 0 });
  return { shown: all === 2 && last === keywords[1] ? 2 : 1, maxWidth: Math.max(0, line) };
}

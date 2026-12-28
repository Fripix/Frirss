interface Props {
  /** L'article est dans « À lire plus tard » : horloge pleine, aiguilles en creux. */
  filled?: boolean;
  className: string;
  strokeWidth: number;
}

/**
 * L'horloge des boutons « À lire plus tard » d'un article (lignes, cartes,
 * volet, barre du bas). Pleine quand c'est fait, comme l'étoile : la couleur
 * seule ne disait pas l'état.
 */
export default function ReadLaterIcon({ filled, className, strokeWidth }: Props) {
  if (filled) {
    return (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor" data-filled="">
        <path fillRule="evenodd" clipRule="evenodd" d="M12 2.25c-5.385 0-9.75 4.365-9.75 9.75s4.365 9.75 9.75 9.75 9.75-4.365 9.75-9.75S17.385 2.25 12 2.25zM12.75 6a.75.75 0 00-1.5 0v6c0 .414.336.75.75.75h4.5a.75.75 0 000-1.5h-3.75V6z" />
      </svg>
    );
  }
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={strokeWidth}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}

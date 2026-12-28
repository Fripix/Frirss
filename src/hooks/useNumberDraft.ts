import { useEffect, useRef, useState } from 'react';

/**
 * Une saisie gardée jusqu'à la sortie du champ. À chaque frappe, « 501 » laissait
 * 50 en route, et un champ vidé pour retaper un nombre était regarni sous les
 * doigts. `bad` : `type="number"` rend une valeur vide pour « e » ou « - », qu'il
 * ne faut pas prendre pour un champ vidé. Fermer le panneau ne perd pas la saisie.
 */
export function useNumberDraft(commit: (value: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  const pending = useRef<{ value: string; bad: boolean } | null>(null);
  const latestCommit = useRef(commit);
  useEffect(() => { latestCommit.current = commit; });

  const flush = () => {
    const entry = pending.current;
    pending.current = null;
    if (entry && !entry.bad) latestCommit.current(entry.value);
  };
  useEffect(() => flush, []);

  return {
    draft,
    onChange: (el: HTMLInputElement) => {
      pending.current = { value: el.value, bad: el.validity.badInput };
      setDraft(el.value);
    },
    onBlur: (el: HTMLInputElement) => {
      // Lu ici : depuis un champ vide, « e » n'émet aucun `onChange`, la valeur
      // restant vide. React compare à `node.value` et n'écrirait rien, et Chrome
      // ignore `''` sur un champ qui vaut déjà `''` : passer par une vraie valeur.
      if (el.validity.badInput) {
        pending.current = null;
        el.value = '0';
        el.value = '';
      }
      flush();
      setDraft(null);
    },
    /** Valide sans quitter le champ (Entrée). */
    commit: () => {
      flush();
      setDraft(null);
    },
  };
}

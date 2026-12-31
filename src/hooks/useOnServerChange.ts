import { useEffect, useRef } from 'react';
import { useAuthStore } from '../stores/authStore';

/**
 * Le serveur actif, en texte : relu du stockage c'est une chaîne, choisi à
 * l'écran un nombre. `''` sans serveur (déconnexion, autre compte).
 */
export function useServerKey(): string {
  return useAuthStore((s) => String(s.activeServerId ?? ''));
}

/**
 * Appelle `onChange` quand le serveur actif change. Pour ce qui retient un numéro
 * de flux ou un nom de catégorie : l'autre FreshRSS a souvent le même, et le geste
 * commencé sur l'un finissait sur l'autre.
 */
export function useOnServerChange(onChange: () => void): void {
  const server = useServerKey();
  const seen = useRef(server);
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if (seen.current === server) return;
    seen.current = server;
    latest.current();
  }, [server]);
}

import { useEffect, useState } from 'react';
import { isOffline } from '../lib/network';

/**
 * Track the online/offline status, as `src/lib/network.ts` believes it.
 *
 * Seeds from `isOffline()` and updates on the window `online` / `offline`
 * events. SSR-safe (assumes online when `navigator` is unavailable).
 */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => !isOffline());

  useEffect(() => {
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    // Changé entre le premier rendu et cette écoute.
    setOnline(!isOffline());
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  return online;
}

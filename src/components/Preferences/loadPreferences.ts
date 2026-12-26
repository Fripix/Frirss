import type { ComponentType } from 'react';
import PreferencesUnavailable from './PreferencesUnavailable';
import { outerAuthGuard, sessionStore } from '../../api/outerAuthGuard';
import { PROBE_PATH, XHR_HEADERS } from '../../lib/outerAuth';
import { chunkLoaded, hasTypedText, reloadForMissingChunk } from '../../lib/missingChunk';

const PROBE_TIMEOUT_MS = 8000;
type Loaded = { default: ComponentType };

/** Charge le panneau des Préférences ; voir `lib/missingChunk.ts` quand il manque. */
export async function loadPreferences(
  load: () => Promise<Loaded> = () => import('./Preferences'),
  reload: () => void = () => window.location.reload(),
): Promise<Loaded> {
  const storage = sessionStore();
  try {
    const loaded = await load();
    chunkLoaded(storage);
    return loaded;
  } catch (err) {
    console.error('[FriRSS] Preferences could not be loaded:', err);
    const reloading = await reloadForMissingChunk({
      probe: async () => {
        const res = await fetch(PROBE_PATH, {
          redirect: 'manual', cache: 'no-store', credentials: 'same-origin',
          headers: { ...XHR_HEADERS }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        return { type: res.type, status: res.status };
      },
      // Son garde refait la sonde, et reste seul juge d'une navigation.
      outerAuth: () => { void outerAuthGuard.noteFailure({ code: 'ERR_NETWORK' }); },
      online: () => navigator.onLine !== false,
      typing: () => hasTypedText(),
      storage,
      reload,
    });
    // La page s'en va : rien à montrer d'ici là.
    if (reloading) return new Promise<Loaded>(() => {});
    return { default: PreferencesUnavailable };
  }
}

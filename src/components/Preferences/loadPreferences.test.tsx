// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { lazy, Suspense } from 'react';
import { readFileSync } from 'node:fs';
import { render, act, cleanup, screen } from '@testing-library/react';

vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));
const noteFailure = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../api/outerAuthGuard', () => ({ outerAuthGuard: { noteFailure }, sessionStore: () => store }));

import { loadPreferences } from './loadPreferences';
import { useThemeStore } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';
import { RELOAD_MARK_KEY } from '../../lib/missingChunk';
import type { OuterAuthStorage } from '../../lib/outerAuth';

/*
 * Un onglet resté ouvert pendant une mise à jour : ouvrir les Préférences
 * remplaçait toute l'app par l'écran d'erreur, leur fichier n'existant plus.
 */
const missing = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));
const present = async () => ({ default: () => <p>panneau</p> });
let store: OuterAuthStorage | null;
let kept: Map<string, string>;
let reload: ReturnType<typeof vi.fn<() => void>>;
let fetched: ReturnType<typeof vi.fn>;
let online = true;

const answer = ({ body = '{"hasUsers":true}', ...over }: { status?: number; type?: string; body?: string } = {}) =>
  fetched.mockResolvedValue({ status: 200, type: 'basic', text: async () => body, ...over });
const toasts = () => useUiStore.getState().toasts;

function App({ load }: { load: () => Promise<{ default: () => React.JSX.Element }> }) {
  const open = useThemeStore((s) => s.preferencesOpen);
  const Panel = panels.get(load) ?? panels.set(load, lazy(() => loadPreferences(load, reload))).get(load)!;
  return <><p>liste</p>{open && <Suspense fallback={null}><Panel /></Suspense>}</>;
}
const panels = new Map<unknown, React.LazyExoticComponent<React.ComponentType>>();

/** Ouvre les Préférences dans une page neuve. */
async function openPrefs(load = missing as never as typeof present, extra?: React.ReactNode) {
  cleanup();
  panels.clear();
  useThemeStore.getState().closePreferences();
  render(<><App load={load} />{extra}</>);
  await act(async () => { useThemeStore.getState().openPreferences(); await new Promise((r) => setTimeout(r, 10)); });
}

beforeEach(() => {
  kept = new Map();
  store = { get: (k) => kept.get(k) ?? null, set: (k, v) => { kept.set(k, v); }, remove: (k) => { kept.delete(k); } };
  reload = vi.fn();
  fetched = vi.fn();
  answer();
  vi.stubGlobal('fetch', fetched);
  online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  noteFailure.mockClear();
  useUiStore.setState({ toasts: [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** La page n'a pas bougé : la liste est là, un message le dit. */
function staysUsable(message = 'app.errorBody') {
  expect(reload).not.toHaveBeenCalled();
  expect(screen.getByText('liste')).toBeTruthy();
  expect(useThemeStore.getState().preferencesOpen).toBe(false);
  expect(toasts().map((t) => t.message)).toEqual([message]);
}

describe('Préférences introuvables après une mise à jour', () => {
  it('la page se recharge une fois, sans écran d’erreur ni message', async () => {
    await openPrefs();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByText('liste')).toBeTruthy();
    expect(toasts()).toEqual([]);
  });

  it('toujours introuvables après ce rechargement : pas de boucle, un message et un bouton', async () => {
    await openPrefs();
    reload.mockClear();
    await openPrefs();
    staysUsable();
    expect(toasts()[0].action?.label).toBe('app.errorReload');
  });

  it('plusieurs clics de suite : un seul message, le dernier', async () => {
    await openPrefs();
    await openPrefs();
    const first = toasts()[0].id;
    for (let i = 0; i < 2; i++) {
      await act(async () => { useThemeStore.getState().openPreferences(); await new Promise((res) => setTimeout(res, 10)); });
    }
    expect(toasts().map((t) => t.message)).toEqual(['app.errorBody']);
    expect(toasts()[0].id).not.toBe(first);
    // Un autre message en cours n'est pas emporté.
    act(() => { useUiStore.getState().pushToast('autre'); });
    await act(async () => { useThemeStore.getState().openPreferences(); await new Promise((res) => setTimeout(res, 10)); });
    expect(toasts().map((t) => t.message)).toEqual(['autre', 'app.errorBody']);
  });

  it('revenues : la marque tombe, la mise à jour suivante recharge de nouveau', async () => {
    await openPrefs();
    await openPrefs(present);
    expect(screen.getByText('panneau')).toBeTruthy();
    expect(kept.has(RELOAD_MARK_KEY)).toBe(false);
    await openPrefs();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('App charge bien les Préférences par ici', () => {
    const app = readFileSync('src/App.tsx', 'utf8');
    expect(app).toContain('lazy(() => loadPreferences())');
    expect(app).not.toMatch(/import\(['"][^'"]*Preferences/);
  });

  it('en temps normal : rien n’est sondé ni rechargé', async () => {
    await openPrefs(present);
    expect(screen.getByText('panneau')).toBeTruthy();
    expect(fetched).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('Préférences introuvables : quand la page ne se recharge pas', () => {
  it('hors ligne', async () => {
    online = false;
    await openPrefs();
    staysUsable('preferences.offline.needsNetwork');
    expect(fetched).not.toHaveBeenCalled();
    // Recharger hors ligne pourrait ne rien ramener : ce n'est pas proposé.
    expect(toasts()[0].action).toBeUndefined();
  });

  it('le navigateur se dit en ligne, mais le serveur ne répond pas', async () => {
    fetched.mockRejectedValue(new TypeError('Failed to fetch'));
    await openPrefs();
    staysUsable();
  });

  it('le serveur redémarre derrière son proxy (502)', async () => {
    answer({ status: 502 });
    await openPrefs();
    staysUsable();
    expect(noteFailure).not.toHaveBeenCalled();
  });

  it.each([
    ['redirection vers la connexion', { status: 0, type: 'opaqueredirect' }],
    ['refus 401', { status: 401 }],
    ['page de connexion en 200', { body: '<!DOCTYPE html><html></html>' }],
  ])('portail d’accès expiré (%s) : son garde prend la suite', async (_name, res) => {
    answer(res);
    await openPrefs();
    staysUsable();
    expect(noteFailure).toHaveBeenCalledTimes(1);
    expect(kept.has(RELOAD_MARK_KEY)).toBe(false);
  });

  it('un texte est en cours de saisie : il reste', async () => {
    await openPrefs(undefined, <input type="search" defaultValue="climat" />);
    staysUsable();
    expect(screen.getByDisplayValue('climat')).toBeTruthy();
  });

  it('un champ vide, une case ou le formulaire d’un article ne comptent pas', async () => {
    await openPrefs(undefined, <>
      <input type="search" defaultValue="" />
      <input type="checkbox" defaultChecked value="oui" />
      <input type="range" defaultValue="4" />
      <div className="article-content"><input type="email" defaultValue="vous@exemple.org" /></div>
    </>);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['absent', () => { store = null; }],
    ['illisible', () => { store = { get: () => { throw new Error('refusé'); }, set: () => {}, remove: () => { throw new Error('refusé'); } }; }],
    ['plein', () => { store = { get: () => null, set: () => { throw new Error('plein'); }, remove: () => {} }; }],
  ])('stockage de session %s : aucune garde contre une boucle, donc pas de rechargement', async (_name, breakIt) => {
    breakIt();
    await openPrefs();
    staysUsable();
  });
});

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';

const store = vi.hoisted(() => ({
  selectedArticle: { id: 'a1', read: false, url: 'https://example.com/article' },
  selectedFeed: null, articles: [], labels: [], feedErrors: {}, refreshResult: null,
}));
vi.mock('../stores/feedStore', () => ({
  useFeedStore: Object.assign((sel: (s: unknown) => unknown) => sel(store), { getState: () => store }),
  READ_LATER_LABEL: 'user/-/label/Read later',
  getSampleArticleUrl: () => undefined,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import { useKeyboardNav } from '../hooks/useKeyboardNav';
import { useUiStore } from '../stores/uiStore';
import { FeedContextMenu } from '../components/Sidebar/Sidebar';
import type { Subscription } from '../types';

/*
 * REG-027 (1.4.10) : une page ouverte par la touche `O` ou par « Ouvrir le
 * site » gardait `window.opener`, et pouvait remplacer l'onglet FriRSS resté
 * derrière par une fausse page de connexion. `openExternal` est vérifié à
 * part ; ici, ce sont les deux gestes, jusqu'à l'appel au navigateur.
 */
function Keys() { useKeyboardNav(); return null; }
let open: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  useUiStore.getState().resetShortcuts();
  useUiStore.setState({ shortcutHelpOpen: false, commandPaletteOpen: false });
  open = vi.fn(() => null);
  vi.stubGlobal('open', open);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('la page ouverte ne tient pas l’onglet FriRSS', () => {
  it('par la touche O', () => {
    render(<Keys />);
    fireEvent.keyDown(window, { key: 'o' });
    expect(open.mock.calls).toEqual([['https://example.com/article', '_blank', 'noopener,noreferrer']]);
  });

  it('par « Ouvrir le site » du menu d’un flux', () => {
    const feed = { id: 'feed/1', title: 'Exemple', htmlUrl: 'https://example.com/' } as Subscription;
    render(<FeedContextMenu feed={feed} x={0} y={0} onRename={async () => true} onDelete={async () => true} onClose={() => {}} />);
    fireEvent.click(screen.getByText('sidebar.openSite'));
    expect(open.mock.calls).toEqual([['https://example.com/', '_blank', 'noopener,noreferrer']]);
  });

  it('aucun autre fichier n’appelle window.open', () => {
    const src = path.join(process.cwd(), 'src');
    const files = (fs.readdirSync(src, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.startsWith('test'));
    expect(files.length).toBeGreaterThan(100);
    for (const f of files) {
      const code = fs.readFileSync(path.join(src, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      if (f !== path.join('lib', 'openExternal.ts')) expect(code, f).not.toMatch(/\bwindow\s*\.\s*open\s*\(/);
    }
  });
});

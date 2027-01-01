// @vitest-environment jsdom
//
// Un menu resté ouvert sous la palette (⌘K) prenait le premier Échap, et restait
// affiché, actif, par-dessus les Préférences ouvertes depuis la palette.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import BottomSheet from '../components/BottomSheet';
import CommandPalette from '../components/CommandPalette';
import Popover from '../components/ReadingPane/Popover';
import { SidebarMenu } from '../components/Sidebar/SidebarMenu';
import { useKeyboardNav } from './useKeyboardNav';
import { useUiStore } from '../stores/uiStore';
import { useThemeStore } from '../stores/themeStore';

type Kind = 'ancré' | 'flottant' | 'feuille';

function Menu({ kind, locked, anchor, onClose }: { kind: Kind; locked?: boolean; anchor: HTMLElement | null; onClose: () => void }) {
  if (kind === 'ancré') return createPortal(<Popover anchor={anchor} onClose={onClose} label="menu"><button role="menuitem">entrée</button></Popover>, document.body);
  return <SidebarMenu x={0} y={0} sheet={kind === 'feuille'} locked={locked} onClose={onClose} title="menu"><button>entrée</button></SidebarMenu>;
}

function App({ kind = 'flottant', locked, onClose }: { kind?: Kind; locked?: boolean; onClose?: () => void }) {
  useKeyboardNav();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={btn} onClick={() => setOpen(true)}>ligne</button>
      {open && <Menu kind={kind} locked={locked} anchor={btn.current} onClose={() => { onClose?.(); setOpen(false); }} />}
      <CommandPalette />
    </>
  );
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
const openMenu = () => { const row = screen.getByText('ligne'); row.focus(); fireEvent.click(row); return row; };
const commandK = () => fireEvent.keyDown(document.activeElement!, { key: 'k', metaKey: true });
const palette = () => screen.queryByRole('dialog', { name: 'palette.title' });

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  useUiStore.setState({ commandPaletteOpen: false });
  useThemeStore.setState({ preferencesOpen: false });
});
afterEach(cleanup);

describe('un menu s’efface devant la palette et les Préférences', () => {
  it.each<Kind>(['ancré', 'flottant', 'feuille'])('menu %s : ⌘K le ferme, un seul Échap ferme la palette et le focus revient à la ligne', async (kind) => {
    render(<App kind={kind} />);
    const row = openMenu();
    expect(screen.getByText('entrée')).toBeTruthy();
    commandK();
    await settle();
    expect(screen.queryByText('entrée')).toBeNull();
    expect(palette()!.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await settle();
    expect(palette()).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it.each<Kind>(['ancré', 'flottant', 'feuille'])('menu %s : les Préférences qui s’ouvrent le ferment', async (kind) => {
    render(<App kind={kind} />);
    openMenu();
    act(() => useThemeStore.getState().openPreferences('account'));
    await settle();
    expect(screen.queryByText('entrée')).toBeNull();
  });

  it('un menu ouvert DEPUIS les Préférences ou après la palette reste ouvert', async () => {
    render(<App />);
    act(() => useThemeStore.getState().openPreferences('account'));
    commandK();
    act(() => useUiStore.getState().setCommandPaletteOpen(false));
    openMenu();
    act(() => useThemeStore.getState().openPreferences('labels'));
    act(() => useThemeStore.getState().closePreferences());
    await settle();
    expect(screen.getByText('entrée')).toBeTruthy();
  });

  it('pendant une question posée à sa place, le menu la garde : la fermer perdrait un travail en cours', async () => {
    const onClose = vi.fn();
    render(<App locked onClose={onClose} />);
    openMenu();
    act(() => useThemeStore.getState().openPreferences('account'));
    await settle();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('une feuille fermée n’écoute rien', async () => {
    const onClose = vi.fn();
    render(<><BottomSheet open={false} onClose={onClose}>x</BottomSheet></>);
    act(() => useUiStore.getState().setCommandPaletteOpen(true));
    await settle();
    expect(onClose).not.toHaveBeenCalled();
  });
});

// Chaque nouveau menu doit passer par la même règle : l'oubli ne se voit qu'en
// tapant ⌘K par-dessus.
it('toute surface flottante passe par useFloatingLayer', () => {
  const root = path.resolve(__dirname, '../components');
  const files = (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx') && !f.includes('.test.'));
  const floating = files.filter((f) => /^\s*data-floating-surface|[^`"]data-floating-surface[ >{]/m.test(fs.readFileSync(path.join(root, f), 'utf8')));
  expect(floating.length).toBeGreaterThanOrEqual(6);
  const forgotten = floating.filter((f) => !/useFloatingLayer\(|useFloatingMenu\(/.test(fs.readFileSync(path.join(root, f), 'utf8')));
  expect(forgotten).toEqual([]);
});

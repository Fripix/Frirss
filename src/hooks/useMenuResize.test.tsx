// @vitest-environment jsdom
//
// iPad tourné : un menu ouvert en bas de page restait sous l'écran, son champ
// avec lui. Mais le clavier d'un téléphone raccourcit aussi la fenêtre : lui ne
// doit ni fermer ni déplacer le menu où l'on écrit.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act, screen } from '@testing-library/react';
import type { Article } from '../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import { SidebarMenu } from '../components/Sidebar/SidebarMenu';
import ArticleContextMenu from '../components/ArticleList/ArticleContextMenu';
import LabelPicker from '../components/LabelPicker';

const onClose = vi.fn();
const article = { id: 'a1', title: 'T', labels: [], url: 'https://x.example' } as unknown as Article;
const noop = () => {};
const menu = () => document.querySelector<HTMLElement>('[data-floating-surface]')!;
const resizeTo = (w: number, h: number) => {
  vi.stubGlobal('innerWidth', w);
  vi.stubGlobal('innerHeight', h);
  act(() => { window.dispatchEvent(new Event('resize')); });
};

beforeEach(() => {
  onClose.mockClear();
  vi.stubGlobal('innerWidth', 1100);
  vi.stubGlobal('innerHeight', 1366);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 240, height: 200, top: 0, left: 0, right: 240, bottom: 200 } as DOMRect);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const menus = {
  'menu de flux': () => <SidebarMenu x={300} y={1100} sheet={false} onClose={onClose} title="menu"><input aria-label="champ" /></SidebarMenu>,
  'menu d’article': () => (
    <ArticleContextMenu article={article} isReadLater={false} canMarkRange x={300} y={1100} sheet={false} onClose={onClose}
      onOpenSource={noop} onToggleRead={noop} onMarkRange={noop} onToggleStar={noop} onToggleReadLater={noop} onLabels={noop} onCopyLink={noop} onShare={noop} />
  ),
  'étiquettes': () => <LabelPicker article={article} open onClose={onClose} at={{ x: 300, y: 1100 }} />,
};

describe('menu ouvert, fenêtre redimensionnée', () => {
  it.each(Object.entries(menus))('%s : replacé dans l’écran, pas fermé, puis rendu à sa place', (_, ui) => {
    render(ui());
    expect(menu().style.top).toBe('1100px');
    resizeTo(1366, 1024);
    expect(menu().style.top).toBe('816px'); // 1024 - 200 - 8
    resizeTo(1100, 1366);
    expect(menu().style.top).toBe('1100px');
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each(['menu de flux', 'étiquettes'] as const)('%s : le clavier ouvert pour son champ ne le déplace ni ne le ferme', (name) => {
    render(menus[name]());
    screen.getByRole('textbox').focus();
    resizeTo(1100, 700);
    expect(menu().style.top).toBe('1100px');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('tourné pendant la saisie : le champ revient dans l’écran et garde le focus', () => {
    render(menus['menu de flux']());
    screen.getByRole('textbox').focus();
    resizeTo(1366, 1024);
    expect(menu().style.top).toBe('816px');
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
  });
});

// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import ArticleContextMenu from './ArticleList/ArticleContextMenu';
import { LIST_TITLE_MAX } from '../lib/articleTitle';
import type { Article } from '../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

/*
 * Sur téléphone, un titre sans espace (« V2FLAG » suivi de 284 « A ») passait
 * sous le bord droit de la feuille du menu d'un article. La ligne de la liste,
 * elle, le coupait déjà.
 */
const css = fs.readFileSync(path.resolve(__dirname, '../styles/index.css'), 'utf8');
const rule = (selector: string) =>
  css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

const noop = () => {};
const article = (title: string) => ({
  id: 'a1', title, summary: '', source: 'Src', sourceId: 'feed/1',
  content: '<p>corps</p>', url: 'https://example.com/1', published: Date.now(),
  read: false, starred: false, labels: [],
} as unknown as Article);

function sheetTitle(title: string): HTMLElement | null {
  render(
    <ArticleContextMenu article={article(title)} isReadLater={false} canMarkRange x={0} y={0} sheet
      onClose={noop} onOpenSource={noop} onToggleRead={noop} onToggleStar={noop}
      onToggleReadLater={noop} onLabels={noop} onCopyLink={noop} onShare={noop} onMarkRange={noop} />,
  );
  return document.querySelector<HTMLElement>('.bottom-sheet__title');
}

describe('titre de la feuille du bas', () => {
  it('un titre sans espace se coupe au lieu de déborder à droite', () => {
    expect(rule('.bottom-sheet__title')).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it('les mots séparés par des espaces ne sont pas coupés au milieu, rien n’est tronqué', () => {
    const r = rule('.bottom-sheet__title');
    expect(r).not.toMatch(/word-break:\s*break-all/);
    expect(r).not.toMatch(/white-space:\s*nowrap|text-overflow|line-clamp|overflow:\s*hidden/);
  });

  it('l’allure du titre ne change pas (marges, taille, graisse, couleur)', () => {
    const r = rule('.bottom-sheet__title');
    expect(r).toMatch(/padding:\s*0 16px 8px/);
    expect(r).toMatch(/font-size:\s*14px/);
    expect(r).toMatch(/font-weight:\s*600/);
    expect(r).toMatch(/color:\s*var\(--list-title\)/);
  });

  it('le titre long sans espace reste entier dans le h2, à la borne de la liste', () => {
    const long = 'V2FLAG' + 'A'.repeat(284) + '🇨🇭🇫🇷';
    const h2 = sheetTitle(long);
    expect(h2?.tagName).toBe('H2');
    expect(h2?.textContent).toBe(long);
    const tooLong = 'B'.repeat(LIST_TITLE_MAX + 50);
    cleanup();
    expect(sheetTitle(tooLong)?.textContent).toBe('B'.repeat(LIST_TITLE_MAX) + '…');
  });

  it('un titre de droite à gauche ou avec espaces garde son texte tel quel', () => {
    expect(sheetTitle('Meta تطلق Muse Wonder في عالم التقنية')?.textContent).toBe('Meta تطلق Muse Wonder في عالم التقنية');
  });
});

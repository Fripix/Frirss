// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { render, cleanup } from '@testing-library/react';
import { ListSkeleton } from './ListSkeleton';

// Idée de la campagne 1.9.2 : les lignes d'attente avaient toujours une vignette
// de 80 × 64. À 160 ou 56 px, ou en Standard et Compact (sans vignette), la
// liste sautait quand les vrais articles arrivaient.
describe('ListSkeleton — lignes d’attente à la forme du mode choisi', () => {
  afterEach(cleanup);
  it('Aperçu : une vignette qui suit la taille réglée, plus de 80 × 64 fixe', () => {
    const { container } = render(<ListSkeleton viewMode="preview" />);
    const thumbs = container.querySelectorAll('.list-skeleton__thumb');
    expect(thumbs.length).toBeGreaterThan(0);
    expect(container.querySelector('.w-20, .h-16')).toBeNull();
  });

  it('Standard : pas de vignette', () => {
    const { container } = render(<ListSkeleton viewMode="simple" />);
    expect(container.querySelector('.list-skeleton__thumb')).toBeNull();
    expect(container.querySelectorAll('.skeleton').length).toBeGreaterThan(0);
  });

  it('Compact : une seule ligne par article, sans vignette', () => {
    const { container } = render(<ListSkeleton viewMode="compact" />);
    expect(container.querySelector('.list-skeleton__thumb')).toBeNull();
    const rows = container.querySelectorAll('[data-list-skeleton="compact"] > div');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.querySelectorAll('.skeleton').length).toBe(2);
  });

  it('la vignette d’attente partage la règle de taille de la vraie vignette', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'src/styles/index.css'), 'utf8');
    const shared = css.match(/\.article-row__thumb\s*,\s*\.list-skeleton__thumb\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(shared).toMatch(/width:\s*min\(var\(--list-thumb-w/);
    expect(shared).toMatch(/aspect-ratio:\s*5\s*\/\s*4/);
  });
});

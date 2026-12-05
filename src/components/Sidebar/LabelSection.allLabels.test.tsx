// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';
import { LabelSection } from './Sidebar';
import { useUiStore } from '../../stores/uiStore';
import type { Tag } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const labels = [{ id: 'user/-/label/Veille', type: 'tag' }] as Tag[];

beforeEach(() => {
  useUiStore.setState({ labelsCollapsed: false, collapsedLabelGroups: {} });
});
afterEach(cleanup);

// Discussion #7 : le nom de la section ouvre tous les articles étiquetés,
// comme celui d'une catégorie ; la flèche seule replie.
describe('section Étiquettes : le nom ouvre la vue, la flèche replie', () => {
  it('le nom ouvre « Toutes les étiquettes » sans replier la section', () => {
    const onViewAll = vi.fn();
    render(<LabelSection labels={labels} selectedFeed={null} selectLabel={() => {}} onArticleDrop={() => {}} onViewAll={onViewAll} />);
    fireEvent.click(screen.getByRole('button', { name: 'sidebar.labels' }));
    expect(onViewAll).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().labelsCollapsed).toBe(false);
  });

  it('la flèche replie et déplie, sans ouvrir la vue', () => {
    const onViewAll = vi.fn();
    render(<LabelSection labels={labels} selectedFeed={null} selectLabel={() => {}} onArticleDrop={() => {}} onViewAll={onViewAll} />);
    const chevron = screen.getByRole('button', { name: 'sidebar.collapseLabels' });
    expect(chevron.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(chevron);
    expect(useUiStore.getState().labelsCollapsed).toBe(true);
    expect(onViewAll).not.toHaveBeenCalled();
    expect(screen.queryByText('Veille')).toBeNull();
  });

  it('la vue ouverte est marquée comme une catégorie choisie', () => {
    const { container } = render(
      <LabelSection labels={labels} selectedFeed={null} selectLabel={() => {}} onArticleDrop={() => {}} onViewAll={() => {}} allSelected />,
    );
    expect(container.querySelector('.sidebar-feed-active')).not.toBeNull();
  });
  it('avec seulement des catégories enregistrées, le nom replie au lieu d’ouvrir une vue vide', () => {
    const onViewAll = vi.fn();
    const saved = [{ id: 'user/-/label/À lire plus tard/Tech', type: 'tag' }] as Tag[];
    render(<LabelSection labels={saved} selectedFeed={null} selectLabel={() => {}} onArticleDrop={() => {}} onViewAll={onViewAll} />);
    fireEvent.click(screen.getByRole('button', { name: 'sidebar.labels' }));
    expect(onViewAll).not.toHaveBeenCalled();
    expect(useUiStore.getState().labelsCollapsed).toBe(true);
  });
});

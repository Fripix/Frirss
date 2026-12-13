// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr', changeLanguage: vi.fn() } }),
}));
vi.mock('../../i18n', () => ({ loadLanguage: vi.fn() }));

const reloadForSort = vi.fn();
const feedState = { selectedFeed: null, randomView: false, reloadForSort };
vi.mock('../../stores/feedStore', () => ({
  useFeedStore: { getState: () => feedState },
}));

import ReadingTab from './ReadingTab';
import { useUiStore } from '../../stores/uiStore';

const radio = (name: string) => screen.getByRole('radio', { name });

describe('ReadingTab — trier par', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    feedState.randomView = false;
    useUiStore.setState({ articleSort: 'received' });
  });
  afterEach(() => {
    cleanup();
    useUiStore.setState({ articleSort: 'received' });
  });

  it('montre la valeur du store', () => {
    useUiStore.setState({ articleSort: 'published' });
    render(<ReadingTab />);
    expect(radio('preferences.general.articleSortPublished').getAttribute('aria-checked')).toBe('true');
    expect(radio('preferences.general.articleSortReceived').getAttribute('aria-checked')).toBe('false');
  });

  // Le tirage (laissé tel quel) et la remise à zéro de la liste sont décidés
  // par `reloadForSort` dans le store : voir feedStore.publishedOrder.test.ts.
  it('range le choix et recharge la liste ouverte', () => {
    render(<ReadingTab />);
    fireEvent.click(radio('preferences.general.articleSortPublished'));
    expect(useUiStore.getState().articleSort).toBe('published');
    expect(reloadForSort).toHaveBeenCalledTimes(1);
  });

  it('ne fait rien quand on reclique la valeur déjà choisie', () => {
    render(<ReadingTab />);
    fireEvent.click(radio('preferences.general.articleSortReceived'));
    expect(reloadForSort).not.toHaveBeenCalled();
  });
});

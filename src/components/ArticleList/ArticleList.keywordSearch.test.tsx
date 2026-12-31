// @vitest-environment jsdom
//
// Une recherche lancée ailleurs (mot-clé d'un article) se lit dans le champ ouvert.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));

import ArticleList from './ArticleList';
import { useFeedStore } from '../../stores/feedStore';

afterEach(cleanup);

describe('le champ de recherche', () => {
  it('montre la recherche en cours, et garde ce qu’on est en train de taper', () => {
    useFeedStore.setState({ articles: [], filter: 'all', selectedFeed: null, searchQuery: '', loading: false, search: vi.fn() } as never);
    const c = render(<ArticleList />);
    act(() => { window.dispatchEvent(new Event('frirss:open-search')); });
    const field = () => c.container.querySelector<HTMLInputElement>('input')!;
    fireEvent.change(field(), { target: { value: 'linux' } });
    act(() => { useFeedStore.setState({ searchQuery: 'linux' } as never); });
    expect(field().value).toBe('linux');
    act(() => { useFeedStore.setState({ searchQuery: 'Nucléaire' } as never); });
    expect(field().value).toBe('Nucléaire');
    fireEvent.change(field(), { target: { value: 'Nucléaire fr' } });
    act(() => { useFeedStore.setState({ articles: [] } as never); });
    expect(field().value).toBe('Nucléaire fr');
  });
});

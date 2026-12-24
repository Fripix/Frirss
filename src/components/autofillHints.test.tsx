// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import type { Article } from '../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../api/backend', () => ({ addServer: vi.fn(), updateServer: vi.fn() }));
vi.mock('../api/auth', () => ({ login: vi.fn() }));
vi.mock('../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));

import SearchBar from './ArticleList/SearchBar';
import AddFeedDialog from './Sidebar/AddFeedDialog';
import AddServerDialog from './Preferences/servers/AddServerDialog';
import { LabelMenu } from './ReadingPane/ReadingPane';
import { useFeedStore } from '../stores/feedStore';

afterEach(cleanup);

/*
 * Android : au toucher de la recherche, d'« Ajouter un flux » ou de
 * « Nouvelle étiquette… », Chrome posait au-dessus du clavier sa barre de
 * remplissage (mots de passe, cartes, adresses). Ces champs ne reçoivent ni
 * identifiant, ni adresse : `autocomplete="off"` le dit au navigateur. Les
 * champs d'identifiants, eux, gardent leurs jetons pour le gestionnaire de
 * mots de passe.
 */
describe('champs sans remplissage automatique', () => {
  it('la recherche', () => {
    render(<SearchBar value="" scope="Tout" mobile onChange={() => {}} onSubmit={() => {}} onClose={() => {}} />);
    const field = screen.getByLabelText('articleList.searchIn');
    expect(field.getAttribute('autocomplete')).toBe('off');
  });

  it('la recherche garde son clavier : touche « Rechercher », ni majuscule ni correction, type texte', () => {
    render(<SearchBar value="" scope="Tout" mobile onChange={() => {}} onSubmit={() => {}} onClose={() => {}} />);
    const field = screen.getByLabelText('articleList.searchIn');
    expect(field.getAttribute('type')).toBe('text');
    expect(field.getAttribute('enterkeyhint')).toBe('search');
    expect(field.getAttribute('autocapitalize')).toBe('none');
    expect(field.getAttribute('autocorrect')).toBe('off');
  });

  it('« Ajouter un flux » : adresse, nom, nouvelle catégorie', () => {
    render(<AddFeedDialog onClose={() => {}} />);
    expect(screen.getByLabelText(/addFeed\.urlLabel/).getAttribute('autocomplete')).toBe('off');
    expect(screen.getByLabelText('addFeed.nameLabel').getAttribute('autocomplete')).toBe('off');
    fireEvent.change(screen.getByLabelText('addFeed.categoryLabel'), { target: { value: '__new__' } });
    expect(screen.getByLabelText('addFeed.newCategory').getAttribute('autocomplete')).toBe('off');
  });

  it('l’adresse du flux garde le clavier des adresses (type url)', () => {
    render(<AddFeedDialog onClose={() => {}} />);
    expect(screen.getByLabelText(/addFeed\.urlLabel/).getAttribute('type')).toBe('url');
  });

  it('« Nouvelle étiquette… » du volet', () => {
    useFeedStore.setState({ labels: [], loadLabels: vi.fn() } as never);
    render(<LabelMenu article={{ id: 'a1', title: 'T', labels: [] } as unknown as Article} />);
    fireEvent.click(screen.getByTitle('readingPane.labels'));
    expect(screen.getByLabelText('readingPane.newLabel').getAttribute('autocomplete')).toBe('off');
  });

  it('les identifiants d’un serveur gardent le gestionnaire de mots de passe', () => {
    render(<AddServerDialog onClose={() => {}} onAdded={() => {}} />);
    expect(screen.getByLabelText('login.freshrssPassword').getAttribute('autocomplete')).toBe('current-password');
    expect(screen.getByLabelText('preferences.refresh.tokenLabel').getAttribute('autocomplete')).toBe('new-password');
  });
});

// @vitest-environment jsdom
//
// Un nom arabe trop long, coupé dans un bloc de gauche à droite, perdait son
// DÉBUT : deux étiquettes qui finissent pareil ne se distinguaient plus (REG-279
// avait corrigé la barre latérale et la palette, pas ces listes).
import { it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import type { Article } from '../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));

import LabelPicker from './LabelPicker';
import SavedCategoryPicker from './ArticleList/SavedCategoryPicker';
import CategoryList from './Preferences/CategoryList';
import LabelsTab from './Preferences/LabelsTab';
import { useFeedStore } from '../stores/feedStore';
import { useUiStore } from '../stores/uiStore';

afterEach(cleanup);

const AR = 'العناوين الرئيسية للأخبار';
const article = { id: 'a1', title: 'T', labels: [] } as unknown as Article;

it.each([
  ['la liste « Étiquettes »', () => <LabelPicker article={article} open onClose={() => {}} at={{ x: 0, y: 0 }} />],
  ['le classement d’un favori', () => <SavedCategoryPicker prefix="Favoris" article={article} anchor={{ x: 0, y: 0 }} onClose={() => {}} />],
  ['Préférences › Étiquettes', () => <LabelsTab resetLabelColors={() => {}} />],
  ['Préférences › Flux, catégorie et flux', () => <CategoryList />],
])('%s : le nom suit son propre sens de lecture', (_, ui) => {
  useUiStore.setState({ savedCategoryNames: { Favoris: [AR] } });
  useFeedStore.setState({
    labels: [{ id: `user/-/label/${AR}`, type: 'tag' }], categoryIds: [], folderIds: [], loadLabels: vi.fn(),
    subscriptions: [{ id: 'feed/1', title: AR, categories: [{ id: 'user/-/label/C', label: `${AR} ` }] }],
  } as never);
  render(ui());
  const fold = document.querySelector('[aria-expanded="false"][data-cat-toggle]');
  if (fold) fireEvent.click(fold);
  const names = screen.getAllByText((_t, el) => !!el?.classList.contains('truncate') && el.textContent!.trim() === AR);
  expect(names.map((n) => n.getAttribute('dir'))).toEqual(names.map(() => 'auto'));
});

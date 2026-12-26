// @vitest-environment jsdom
//
// Un groupe d'étiquettes nommé comme une propriété de JavaScript
// (« constructor ») s'affichait replié sans l'avoir été : l'objet des groupes
// repliés répondait par une fonction héritée.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import { LabelSection } from './Sidebar';
import { useUiStore } from '../../stores/uiStore';
import type { Tag } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const show = (...names: string[]) => render(
  <LabelSection
    labels={names.map((n) => ({ id: `user/-/label/${n}`, type: 'tag' })) as Tag[]}
    selectedFeed={null} selectLabel={() => {}} onArticleDrop={() => {}} onViewAll={() => {}}
  />,
);

beforeEach(() => {
  localStorage.clear();
  useUiStore.setState({ labelsCollapsed: false, collapsedLabelGroups: {} });
});
afterEach(cleanup);

describe('groupes d’étiquettes nommés comme une propriété de JavaScript', () => {
  it('une étiquette « constructor » s’affiche avec les autres', () => {
    show('constructor', 'Veille');
    expect(screen.getByText('constructor')).toBeTruthy();
    expect(screen.getByText('Veille')).toBeTruthy();
  });

  it.each(['constructor', 'toString', '__proto__'])('le groupe « %s » s’ouvre déplié, et se replie au premier appui', (name) => {
    show(`${name}/enfant`);
    expect(screen.getByText('enfant')).toBeTruthy();
    useUiStore.getState().toggleLabelGroup(name);
    cleanup();
    show(`${name}/enfant`);
    expect(screen.queryByText('enfant')).toBeNull();
    useUiStore.getState().toggleLabelGroup(name);
    cleanup();
    show(`${name}/enfant`);
    expect(screen.getByText('enfant')).toBeTruthy();
  });

  it('un groupe ordinaire déjà replié le reste', () => {
    useUiStore.setState({ collapsedLabelGroups: { Tech: true } });
    show('Tech/AI', 'Zoo/Chat');
    expect(screen.queryByText('AI')).toBeNull();
    expect(screen.getByText('Chat')).toBeTruthy();
  });
});

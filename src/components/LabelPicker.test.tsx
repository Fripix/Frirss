// @vitest-environment jsdom
//
// Trouver une étiquette en tapant : le champ qui en crée une filtre la liste.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';
import type { Article } from '../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { name?: string }) => (o?.name ? `${k}:${o.name}` : k), i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
let breakpoint = 'desktop';
vi.mock('../hooks/useBreakpoint', () => ({ useBreakpoint: () => breakpoint }));

import LabelPicker from './LabelPicker';
import { useFeedStore } from '../stores/feedStore';

const article = { id: 'a1', title: 'T', labels: [] } as unknown as Article;
const toggle = vi.fn(async () => {});
const id = (name: string) => ({ id: `user/-/label/${name}` });

function open(names = ['Élections', 'Tech/Apple', 'Tech/Linux', 'Cuisine'], coarse = false) {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: coarse && q.includes('coarse'), addEventListener() {}, removeEventListener() {} }));
  useFeedStore.setState({ labels: names.map(id), categoryIds: [id('Presse').id], folderIds: [], loadLabels: vi.fn(), toggleArticleLabel: toggle } as never);
  return render(<LabelPicker article={article} open onClose={() => {}} at={{ x: 0, y: 0 }} />);
}
const field = () => screen.getByRole<HTMLInputElement>('textbox');
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const shown = () => screen.queryAllByRole('button').filter((b) => b.hasAttribute('aria-pressed')).map((b) => b.textContent);

beforeEach(() => { breakpoint = 'desktop'; toggle.mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('LabelPicker — trouver en tapant', () => {
  it('réduit la liste, sans casse ni accents, au milieu du nom et dans le groupe', () => {
    open();
    type('elec');
    expect(shown()).toEqual(['Élections']);
    type(' LINUX ');
    expect(shown()).toEqual(['Tech/Linux']);
    type('tech');
    expect(shown()).toEqual(['Tech/Apple', 'Tech/Linux']);
    type('');
    expect(shown()).toHaveLength(4);
  });

  it('rien ne correspond : le dit, et Entrée la crée', () => {
    open();
    type('Voyage');
    expect(shown()).toEqual([]);
    expect(screen.getByRole('status').textContent).toBe('readingPane.labelMissing:Voyage');
    fireEvent.submit(field().closest('form')!);
    expect(toggle).toHaveBeenCalledExactlyOnceWith(article, 'user/-/label/Voyage');
  });

  it('Entrée crée ce qui est écrit, même quand la liste montre des noms proches', () => {
    open();
    type('tech');
    expect(screen.getByRole('status').textContent).toBe('');
    fireEvent.submit(field().closest('form')!);
    expect(toggle).toHaveBeenCalledExactlyOnceWith(article, 'user/-/label/tech');
  });

  it('un nom de catégorie : le refus seul, pas une invitation à la créer', () => {
    open();
    type('Presse');
    expect(screen.getByRole('status').textContent).toBe('');
    expect(screen.getByText('preferences.labels.nameIsCategory:Presse')).toBeTruthy();
  });

  it('aucune étiquette : le message d’avant, tant que rien n’est écrit', () => {
    open([]);
    expect(screen.getByText('preferences.labels.noLabels')).toBeTruthy();
    type('Voyage');
    expect(screen.queryByText('preferences.labels.noLabels')).toBeNull();
  });

  it('la liste garde sa hauteur pendant la frappe, et repart du haut', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(192);
    open();
    const list = screen.getByText('Cuisine').closest<HTMLElement>('.overflow-y-auto')!;
    expect(list.style.minHeight).toBe('');
    list.scrollTop = 90;
    type('elec');
    expect(list.style.minHeight).toBe('192px');
    expect(list.scrollTop).toBe(0);
    type('');
    expect(list.style.minHeight).toBe('192px');
  });

  it('refermée, elle oublie ce qui était écrit', () => {
    const c = open();
    type('elec');
    const at = { x: 0, y: 0 };
    c.rerender(<LabelPicker article={article} open={false} onClose={() => {}} at={at} />);
    c.rerender(<LabelPicker article={article} open onClose={() => {}} at={at} />);
    expect(field().value).toBe('');
    expect(shown()).toHaveLength(4);
  });
});

describe('LabelPicker — le champ à l’ouverture', () => {
  it('ordinateur : prêt à écrire, la flèche bas descend dans la liste', () => {
    open();
    expect(document.activeElement).toBe(field());
    type('tech');
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe('Tech/Apple');
  });

  it('au doigt, le clavier virtuel ne s’ouvre pas tout seul', () => {
    open(undefined, true); // un iPad couché a la disposition d'un ordinateur
    expect(document.activeElement).not.toBe(field());
    cleanup();
    breakpoint = 'mobile';
    open(undefined, true);
    expect(document.activeElement).not.toBe(field());
  });

  it('téléphone : le champ est au-dessus de la liste', () => {
    breakpoint = 'mobile';
    open(['Cuisine'], true);
    const row = screen.getByText('Cuisine');
    expect(field().compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

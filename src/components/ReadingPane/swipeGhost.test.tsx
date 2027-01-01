// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fillSwipeGhost, removeSwipeGhost, type GhostOptions } from './swipeGhost';
import { useUiStore } from '../../stores/uiStore';
import type { Article } from '../../types';
import type { AiProviderView } from '../../api/backend';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'mobile' }));

// Le fantôme du balayage montrait autre chose que le rendu (iPhone, 2026-11-24) :
// texte arabe calé à gauche puis à droite à la fin du geste, boîte « Résumé IA »
// qui surgissait, article qui sautait dans la colonne limitée. Chaque test
// échouait sur le fantôme d'avant (`blockDir: false`, ni boîte ni colonne).

const adj = {
  id: 'a2', title: 'عنوان المقال', summary: '', source: 'عالم التقنية', author: '',
  content: '<p>هذا نص عربي طويل للاختبار.</p><p>Second paragraph.</p>',
  url: 'https://example.com/2', published: 1_700_000_000_000, read: false, starred: false, labels: [], tags: [],
} as unknown as Article;

const providers: AiProviderView[] = [
  { id: 1, name: 'Claude', type: 'anthropic', hasAdminKey: true, shared: true, hasUserKey: false, available: true },
];

const base: GhostOptions = {
  autoExtract: false, extractedHtml: null, columnWidth: null, ai: null, labels: [], icon: null,
  t: (k) => k, skeletonHtml: '<div class="reading-skeleton"></div>',
};

function ghost(o: Partial<GhostOptions> = {}): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'swipe-ghost';
  document.body.appendChild(el);
  fillSwipeGhost(el, adj, { ...base, ...o });
  return el;
}

beforeEach(() => {
  document.body.innerHTML = '';
  useUiStore.setState({ aiPanelCollapsed: false });
});

describe('fantôme du balayage — même rendu que l’article', () => {
  it('donne à chaque bloc, au titre et au corps leur sens de lecture', () => {
    const el = ghost();
    expect(el.querySelector('h1')?.getAttribute('dir')).toBe('auto');
    // Titre équilibré comme dans l'article : sinon il se recoupe à la fin du geste.
    expect(el.querySelector('h1')?.classList.contains('reading-title')).toBe(true);
    // Corps surtout arabe : `rtl`, comme dans l'article (REG-446 : le
    // `dir="auto"` du conteneur ignore les blocs, qui portent tous un `dir`).
    expect(el.querySelector('.article-content')?.getAttribute('dir')).toBe('rtl');
    const paragraphs = [...el.querySelectorAll('.article-content p')];
    expect(paragraphs.length).toBe(2);
    for (const p of paragraphs) expect(p.getAttribute('dir')).toBe('auto');
  });

  it('un corps latin garde `auto`, ses paragraphes aussi ; dans un corps arabe, « Meta تطلق… » part de droite à gauche', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    fillSwipeGhost(el, { ...adj, content: '<p>Plain English text.</p><p>Meta تطلق نظارات Muse الجديدة في الأسواق العربية</p><p>And more English text here to keep the majority.</p>' }, base);
    expect(el.querySelector('.article-content')?.getAttribute('dir')).toBe('auto');
    expect([...el.querySelectorAll('.article-content p')].map((p) => p.getAttribute('dir'))).toEqual(['auto', 'auto', 'auto']);
    fillSwipeGhost(el, { ...adj, content: '<p>Meta تطلق نظارات Muse الجديدة في الأسواق العربية</p>' }, base);
    expect(el.querySelector('.article-content')?.getAttribute('dir')).toBe('rtl');
    expect(el.querySelector('.article-content p')?.getAttribute('dir')).toBe('rtl');
  });

  it('prend la colonne limitée de l’appareil, avec sa largeur', () => {
    const inner = ghost({ columnWidth: 480 }).firstElementChild as HTMLElement;
    expect(inner.classList.contains('reading-column-limited')).toBe(true);
    expect(inner.style.getPropertyValue('--reading-column-width')).toBe('480px');
  });

  it('reste en pleine largeur sans colonne limitée', () => {
    const inner = ghost().firstElementChild as HTMLElement;
    expect(inner.classList.contains('reading-column-limited')).toBe(false);
    expect(inner.style.getPropertyValue('--reading-column-width')).toBe('');
  });

  it('a les mêmes marges que l’article (tablette : md:px-8, et non px-4 seul)', () => {
    const inner = ghost().firstElementChild as HTMLElement;
    for (const c of ['px-4', 'py-4', 'md:px-8', 'md:py-6', 'lg:px-12', 'lg:py-8']) expect(inner.classList.contains(c)).toBe(true);
  });

  it('montre la boîte « Résumé IA » quand un résumé partira seul, avant le corps', () => {
    const el = ghost({ ai: { providers, targetLang: 'fr', loading: true } });
    const box = el.querySelector('.ai-summary');
    expect(box!.textContent).toContain('ai.summarize');
    expect(el.querySelector('.summarize-pill')).toBeNull();
    const body = el.querySelector('.article-content')!;
    expect(box!.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('sinon le bouton « Résumer », après les étiquettes, même sans étiquette', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    for (const tags of [['Web'], []]) {
      fillSwipeGhost(el, { ...adj, tags } as unknown as Article, { ...base, labels: [], ai: { providers, targetLang: 'fr', loading: false } });
      expect(el.querySelectorAll('.summarize-pill')).toHaveLength(1);
      expect(el.querySelector('.ai-summary')).toBeNull();
      expect(el.querySelector('.summarize-pill')!.closest('.flex-wrap')!.textContent).toBe(`${tags.join('')}ai.summarizeAction`);
      removeSwipeGhost(el);
      document.body.appendChild(el);
    }
  });

  it('n’a pas de boîte quand le rendu n’en aura pas', () => {
    expect(ghost().querySelector('.ai-summary, .summarize-pill')).toBeNull();
    expect(ghost().querySelector('[data-ghost-ai]')).toBeNull();
  });

  it('porte l’icône du flux devant son nom, selon le réglage', () => {
    const name = (el: HTMLElement) => [...el.querySelectorAll('div')].find((d) => d.children.length === 0 && d.textContent === adj.source)!;
    const el = ghost({ icon: {} });
    // Sans adresse, la pastille-lettre du vrai composant, à la place de l'icône.
    expect(name(el).previousElementSibling?.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(name(ghost({ icon: null })).previousElementSibling).toBeNull();
  });

  it('montre l’auteur trouvé dans l’article complet, seulement quand c’est lui qui s’affiche', () => {
    const extractedHtml = `<p>${'Texte complet de l’article. '.repeat(40)}</p>`;
    expect(ghost({ extractedHtml, byline: 'Anthony' }).querySelector('bdi')?.textContent).toBe('Anthony');
    expect(ghost({ byline: 'Anthony' }).querySelector('bdi')).toBeNull();
  });

  it('est inerte : ses boutons ne prennent ni le focus ni les clics', () => {
    const el = ghost({ ai: { providers, targetLang: 'fr', loading: false } });
    expect(el.inert).toBe(true);
  });

  it('se retire en démontant la boîte, sans erreur, même deux fois', () => {
    const el = ghost({ icon: {}, ai: { providers, targetLang: 'fr', loading: true } });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    removeSwipeGhost(el);
    removeSwipeGhost(el);
    removeSwipeGhost(null);
    expect(el.isConnected).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('fantôme du balayage — image très haute (issue #46)', () => {
  const info = { ...adj, id: 'a3', content: '<p>Infographie.</p><img src="https://example.com/a.png" width="300" height="5000"><img src="https://example.com/b.png">' } as unknown as Article;
  it('marque comme le rendu : d’après les attributs, puis au chargement', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    fillSwipeGhost(el, info, base);
    const [a, b] = Array.from(el.querySelectorAll<HTMLImageElement>('.article-content img'));
    expect(a.classList.contains('tall-image')).toBe(true);
    expect(b.classList.contains('tall-image')).toBe(false);
    Object.defineProperty(b, 'naturalWidth', { value: 600, configurable: true });
    Object.defineProperty(b, 'naturalHeight', { value: 4000, configurable: true });
    b.dispatchEvent(new Event('load'));
    expect(b.classList.contains('tall-image')).toBe(true);
  });
});

describe('fantôme du balayage — mots-clés sur une ligne', () => {
  it('replie les mêmes que le rendu, dès son apparition', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.classList.contains('article-tags') ? 300 : 70;
      return { left: 0, right: width, width, top: 0, bottom: 27, height: 27 } as DOMRect;
    });
    const el = document.createElement('div');
    document.body.appendChild(el);
    fillSwipeGhost(el, { ...adj, tags: ['a', 'b', 'c', 'd', 'e', 'f'] } as unknown as Article, { ...base, labels: [{ id: 'l', name: 'Tech', color: 'red', ink: 'white' }] });
    // 300 − 76 (l'étiquette) : deux mots-clés et « +4 ».
    expect([...el.querySelectorAll<HTMLElement>('[data-keyword]')].filter((k) => !k.hidden).map((k) => k.textContent)).toEqual(['a', 'b']);
    expect(el.querySelector('[aria-expanded="false"]')?.textContent).toBe('+4');
    expect(el.textContent).toContain('Tech');
    removeSwipeGhost(el);
    spy.mockRestore();
  });
});

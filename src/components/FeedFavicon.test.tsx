// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor, act, fireEvent } from '@testing-library/react';
import { useAuthStore } from '../stores/authStore';
import { resetFeedIcons } from '../lib/feedIcons';

const fetchFeedIcon = vi.hoisted(() => vi.fn());
vi.mock('../api/backend', () => ({ fetchFeedIcon }));

import FeedFavicon, { LetterAvatar } from './FeedFavicon';

/*
 * Issue #37 : le navigateur gardait lui-même les icônes de flux dans son
 * `localStorage` et les revérifiait chaque semaine ; quelques centaines de
 * flux remplissaient ce stockage. Le serveur FriRSS les garde désormais pour
 * tous les appareils (`server/routes/favicons.ts`) : le navigateur les lui
 * demande, et son cache ordinaire les garde une semaine.
 */

const URL_ = 'https://rss.example/f.php?h=abc';
const imageBlob = (type = 'image/png') => new Blob(['PNG'], { type });
let objectUrls = 0;

beforeEach(() => {
  localStorage.clear();
  resetFeedIcons();
  fetchFeedIcon.mockReset();
  useAuthStore.setState({ activeServerId: '7' });
  objectUrls = 0;
  URL.createObjectURL = vi.fn(() => `blob:icon-${++objectUrls}`);
});
afterEach(cleanup);

const img = (c: HTMLElement) => c.querySelector('img');

describe('FeedFavicon — icône gardée par le serveur FriRSS', () => {
  it('affiche l’icône que le serveur a gardée', async () => {
    fetchFeedIcon.mockResolvedValue(imageBlob());
    const { container } = render(<FeedFavicon iconUrl={URL_} title="Clubic" />);
    await waitFor(() => expect(img(container)?.getAttribute('src')).toBe('blob:icon-1'));
    expect(fetchFeedIcon).toHaveBeenCalledWith('7', URL_);
  });

  it('une seule demande quand plusieurs endroits montrent la même icône', async () => {
    fetchFeedIcon.mockResolvedValue(imageBlob());
    const { container } = render(<><FeedFavicon iconUrl={URL_} title="A" /><FeedFavicon iconUrl={URL_} title="A" size={16} /></>);
    await waitFor(() => expect(container.querySelectorAll('img')).toHaveLength(2));
    expect(fetchFeedIcon).toHaveBeenCalledTimes(1);
  });

  it('déjà reçue dans la session : affichée tout de suite, sans nouvelle demande', async () => {
    fetchFeedIcon.mockResolvedValue(imageBlob());
    const first = render(<FeedFavicon iconUrl={URL_} title="A" />);
    await waitFor(() => expect(img(first.container)).not.toBeNull());
    first.unmount();
    const again = render(<FeedFavicon iconUrl={URL_} title="A" />);
    expect(img(again.container)?.getAttribute('src')).toBe('blob:icon-1'); // au premier rendu
    expect(fetchFeedIcon).toHaveBeenCalledTimes(1);
  });

  it('en attendant la réponse, une place vide à sa taille, pas une pastille qui clignote', async () => {
    let answer!: (b: Blob) => void;
    fetchFeedIcon.mockReturnValue(new Promise<Blob>((r) => { answer = r; }));
    const { container } = render(<FeedFavicon iconUrl={URL_} title="Clubic" size={16} />);
    expect(img(container)).toBeNull();
    expect(container.textContent).toBe('');
    const box = container.firstElementChild as HTMLElement;
    expect([box.style.width, box.style.height]).toEqual(['16px', '16px']);
    await act(async () => { answer(imageBlob()); });
    expect(img(container)).not.toBeNull();
  });

  it('le serveur n’a pas d’icône : l’adresse de FreshRSS est essayée directement', async () => {
    fetchFeedIcon.mockRejectedValue(new Error('404'));
    const { container } = render(<FeedFavicon iconUrl={URL_} title="Clubic" />);
    await waitFor(() => expect(img(container)?.getAttribute('src')).toBe(URL_));
  });

  it('ce qui revient n’est pas une image : l’adresse de FreshRSS est essayée directement', async () => {
    fetchFeedIcon.mockResolvedValue(imageBlob('text/html'));
    const { container } = render(<FeedFavicon iconUrl={URL_} title="Clubic" />);
    await waitFor(() => expect(img(container)?.getAttribute('src')).toBe(URL_));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('si rien ne charge, la pastille-lettre', async () => {
    fetchFeedIcon.mockRejectedValue(new Error('404'));
    const { container } = render(<FeedFavicon iconUrl={URL_} title="Clubic" />);
    await waitFor(() => expect(img(container)).not.toBeNull());
    fireEvent.error(img(container)!);
    expect(img(container)).toBeNull();
    expect(container.textContent).toBe('C');
  });

  it('sans adresse d’icône : la pastille-lettre, sans rien demander', () => {
    const { container } = render(<FeedFavicon title="Clubic" />);
    expect(container.textContent).toBe('C');
    expect(fetchFeedIcon).not.toHaveBeenCalled();
  });

  it('n’écrit rien dans le stockage du navigateur', async () => {
    fetchFeedIcon.mockResolvedValue(imageBlob());
    const { container } = render(<FeedFavicon iconUrl={URL_} title="Clubic" />);
    await waitFor(() => expect(img(container)).not.toBeNull());
    expect(localStorage.length).toBe(0);
  });

  // REG-298, REG-299 : redessinée dans le navigateur, l'icône sortait floue,
  // ou vide dans Safari. Elle s'affiche telle que FreshRSS la sert.
  it('n’est jamais redessinée dans le navigateur', async () => {
    const draw = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    fetchFeedIcon.mockResolvedValue(imageBlob());
    const { container } = render(<FeedFavicon iconUrl={URL_} title="Clubic" />);
    await waitFor(() => expect(img(container)).not.toBeNull());
    expect(draw).not.toHaveBeenCalled();
    draw.mockRestore();
  });
});

// La pastille d'un flux sans icône : même initiale que la carte sans image.
describe('LetterAvatar — initiale', () => {
  it('garde entier un emoji en tête de nom', () => {
    const c = render(<LetterAvatar title="🚀 Tech" />);
    expect(c.container.textContent).toBe('🚀');
  });

  it('ignore les espaces en tête au lieu de rendre une pastille vide', () => {
    const c = render(<LetterAvatar title=" tech" />);
    expect(c.container.textContent).toBe('T');
  });
});

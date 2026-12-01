// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor, act } from '@testing-library/react';
import { FAVICON_MAX_AGE_MS, resetFaviconSession, setFavicon } from '../lib/faviconCache';

const get = vi.hoisted(() => vi.fn());
vi.mock('../api/client', () => ({ default: { get } }));

import FeedFavicon, { LetterAvatar } from './FeedFavicon';

const URL_ = 'https://rss.example/f.php?h=abc';
const GLOBE = 'data:image/x-icon;base64,R0xPQkU=';
const imageBlob = (body: string, type = 'image/png') => ({ data: new Blob([body], { type }) });

beforeEach(() => {
  localStorage.clear();
  resetFaviconSession({ dropMemory: true });
  get.mockReset();
});
afterEach(cleanup);

// Le globe de FreshRSS restait pour toujours une fois gardé (capture de Fripix,
// 2026-11-24) : l'icône gardée s'affiche tout de suite, puis se répare.
describe('FeedFavicon — icône gardée', () => {
  it('affiche l’icône gardée tout de suite, puis celle que le serveur sert aujourd’hui', async () => {
    localStorage.setItem('frirss_favicon:' + URL_, GLOBE); // gardée avant 1.10.0, sans date
    get.mockResolvedValue(imageBlob('REAL'));
    const { container } = render(<FeedFavicon iconUrl={URL_} title="Clubic" />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(GLOBE);
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).not.toBe(GLOBE));
    expect(container.querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('ne redemande pas une icône vérifiée récemment', async () => {
    setFavicon(URL_, GLOBE, Date.now());
    const { container } = render(<FeedFavicon iconUrl={URL_} title="Clubic" />);
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('img')?.getAttribute('src')).toBe(GLOBE);
    expect(get).not.toHaveBeenCalled();
  });

  // Issue #37 : gardée par une version précédente, à une autre taille (en
  // entier avant 1.11.2). Elle n'attend pas la semaine : redemandée dès son
  // premier affichage, elle revient à la taille gardée.
  it('redemande tout de suite une icône gardée par une version précédente, même vérifiée récemment', async () => {
    localStorage.setItem('frirss_favicon:' + URL_, GLOBE);
    localStorage.setItem('frirss_faviconChecked', JSON.stringify({ [URL_]: Date.now() }));
    get.mockResolvedValue(imageBlob('REAL'));
    const { container } = render(<FeedFavicon iconUrl={URL_} title="Clubic" />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(GLOBE);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(localStorage.getItem('frirss_favicon:' + URL_)).not.toBe(GLOBE));
  });

  it('redemande une icône vérifiée il y a plus d’une semaine', async () => {
    setFavicon(URL_, GLOBE, Date.now() - FAVICON_MAX_AGE_MS - 1000);
    get.mockResolvedValue(imageBlob('REAL'));
    render(<FeedFavicon iconUrl={URL_} title="Clubic" />);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  });

  // Jamais gardée (premier chargement) : chaque endroit de l'écran la
  // demandait pour lui. À 400 flux, 450 requêtes au lieu de 400.
  it('une seule requête quand deux endroits montrent une icône jamais gardée', async () => {
    get.mockResolvedValue(imageBlob('REAL'));
    const { container } = render(<><FeedFavicon iconUrl={URL_} title="A" /><FeedFavicon iconUrl={URL_} title="A" size={16} /></>);
    await waitFor(() => expect(container.querySelectorAll('img')).toHaveLength(2));
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('une seule requête quand la barre latérale et la liste montrent la même icône', async () => {
    localStorage.setItem('frirss_favicon:' + URL_, GLOBE);
    get.mockResolvedValue(imageBlob('REAL'));
    render(<><FeedFavicon iconUrl={URL_} title="A" /><FeedFavicon iconUrl={URL_} title="A" size={16} /></>);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('garde l’icône gardée si le serveur répond autre chose qu’une image', async () => {
    localStorage.setItem('frirss_favicon:' + URL_, GLOBE);
    get.mockResolvedValue(imageBlob('<html>', 'text/html'));
    const { container } = render(<FeedFavicon iconUrl={URL_} title="Clubic" />);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('img')?.getAttribute('src')).toBe(GLOBE);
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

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

const failure = (status?: number) => Object.assign(new Error(String(status ?? 'network')), status ? { response: { status } } : {});

/* Campagne 1.11.2, m8 : après une panne passagère de `/api/favicon`, l'icône
 * n'était plus redemandée avant un rechargement. */
describe('FeedFavicon — panne passagère du serveur', () => {
  afterEach(() => vi.useRealTimers());

  it('une erreur du serveur : redemandée au prochain affichage, passé 30 s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    fetchFeedIcon.mockRejectedValueOnce(failure(503)).mockResolvedValue(imageBlob());
    const first = render(<FeedFavicon iconUrl={URL_} title="A" />);
    await waitFor(() => expect(img(first.container)?.getAttribute('src')).toBe(URL_));
    first.unmount();
    const soon = render(<FeedFavicon iconUrl={URL_} title="A" />);
    expect(img(soon.container)?.getAttribute('src')).toBe(URL_);
    expect(fetchFeedIcon).toHaveBeenCalledTimes(1);
    soon.unmount();
    vi.setSystemTime(Date.now() + 31_000);
    const later = render(<FeedFavicon iconUrl={URL_} title="A" />);
    await waitFor(() => expect(img(later.container)?.getAttribute('src')).toBe('blob:icon-1'));
    expect(fetchFeedIcon).toHaveBeenCalledTimes(2);
  });

  it('réseau coupé : redemandée aussi, passé 30 s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    fetchFeedIcon.mockRejectedValueOnce(failure()).mockResolvedValue(imageBlob());
    const first = render(<FeedFavicon iconUrl={URL_} title="A" />);
    await waitFor(() => expect(img(first.container)).not.toBeNull());
    first.unmount();
    vi.setSystemTime(Date.now() + 31_000);
    const later = render(<FeedFavicon iconUrl={URL_} title="A" />);
    await waitFor(() => expect(img(later.container)?.getAttribute('src')).toBe('blob:icon-1'));
  });

  it('le serveur n’a pas d’icône (404) : pas redemandée dans la session', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    fetchFeedIcon.mockRejectedValue(failure(404));
    const first = render(<FeedFavicon iconUrl={URL_} title="A" />);
    await waitFor(() => expect(img(first.container)?.getAttribute('src')).toBe(URL_));
    first.unmount();
    vi.setSystemTime(Date.now() + 10 * 60_000);
    const later = render(<FeedFavicon iconUrl={URL_} title="A" />);
    expect(img(later.container)?.getAttribute('src')).toBe(URL_);
    expect(fetchFeedIcon).toHaveBeenCalledTimes(1);
  });

  it('une icône reçue n’est jamais redemandée dans la session', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    fetchFeedIcon.mockResolvedValue(imageBlob());
    const first = render(<FeedFavicon iconUrl={URL_} title="A" />);
    await waitFor(() => expect(img(first.container)).not.toBeNull());
    first.unmount();
    vi.setSystemTime(Date.now() + 10 * 60_000);
    render(<FeedFavicon iconUrl={URL_} title="A" />);
    expect(fetchFeedIcon).toHaveBeenCalledTimes(1);
  });
});

/* Après plus de deux semaines hors ligne, le service worker n'a plus les icônes :
 * l'app montre des lettres, et elles restaient au retour du réseau, jusqu'au
 * rechargement. Une icône en panne est redemandée au retour du réseau, et au
 * retour dans l'app (certains navigateurs n'annoncent pas le réseau revenu
 * après un lancement hors ligne). */
describe('FeedFavicon — le réseau revient', () => {
  const online = () => act(async () => { window.dispatchEvent(new Event('online')); });
  const foreground = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  /** Ouverte hors ligne : ni le serveur ni FreshRSS ne répondent, la lettre s'affiche. */
  async function offline(url = URL_) {
    fetchFeedIcon.mockRejectedValue(failure());
    const r = render(<FeedFavicon iconUrl={url} title="Clubic" />);
    await waitFor(() => expect(img(r.container)).not.toBeNull());
    fireEvent.error(img(r.container)!);
    expect(r.container.textContent).toBe('C');
    return r;
  }
  // Une demande sans réponse occuperait une des quatre places des tests suivants.
  const waiting: Array<() => void> = [];
  const noAnswerYet = () => new Promise<Blob>((r) => { waiting.push(() => r(imageBlob())); });
  afterEach(async () => {
    fetchFeedIcon.mockReset().mockResolvedValue(imageBlob());
    await act(async () => { waiting.splice(0).forEach((end) => end()); });
    vi.useRealTimers();
  });

  it('la lettre laisse la place à l’icône, sans rechargement', async () => {
    const { container } = await offline();
    fetchFeedIcon.mockResolvedValue(imageBlob());
    await online();
    await waitFor(() => expect(img(container)?.getAttribute('src')).toBe('blob:icon-1'));
  });

  it('sans signal du navigateur : au retour dans l’app, passé 30 s, pas avant', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { container } = await offline();
    fetchFeedIcon.mockResolvedValue(imageBlob());
    await foreground();
    expect(fetchFeedIcon).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 31_000);
    await foreground();
    await waitFor(() => expect(img(container)?.getAttribute('src')).toBe('blob:icon-1'));
  });

  it('la lettre reste affichée pendant la demande : rien ne clignote', async () => {
    const { container } = await offline();
    fetchFeedIcon.mockImplementation(noAnswerYet);
    await online();
    expect(fetchFeedIcon).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe('C');
  });

  it('signal arrivé trop tôt, le réseau ne marche pas encore : la lettre reste, et le signal suivant la remplace', async () => {
    const { container } = await offline();
    await online();
    expect(fetchFeedIcon).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe('C');
    expect(img(container)).toBeNull();
    fetchFeedIcon.mockResolvedValue(imageBlob());
    await online();
    await waitFor(() => expect(img(container)).not.toBeNull());
  });

  it('réseau qui va et vient : une seule demande en route par icône', async () => {
    await offline();
    fetchFeedIcon.mockImplementation(noAnswerYet);
    for (let i = 0; i < 5; i++) await online();
    expect(fetchFeedIcon).toHaveBeenCalledTimes(2);
  });

  it('un flux sans icône (404), une icône déjà reçue, un flux sans adresse : rien n’est redemandé', async () => {
    fetchFeedIcon.mockRejectedValueOnce(failure(404)).mockResolvedValue(imageBlob());
    const none = render(<FeedFavicon iconUrl={URL_} title="A" />);
    await waitFor(() => expect(img(none.container)).not.toBeNull());
    fireEvent.error(img(none.container)!);
    const got = render(<FeedFavicon iconUrl={`${URL_}2`} title="B" />);
    await waitFor(() => expect(img(got.container)?.getAttribute('src')).toBe('blob:icon-1'));
    render(<FeedFavicon title="D" />);
    await online();
    await foreground();
    expect(fetchFeedIcon).toHaveBeenCalledTimes(2);
    expect(none.container.textContent).toBe('A');
    expect(img(got.container)?.getAttribute('src')).toBe('blob:icon-1');
  });

  it('des centaines d’icônes redemandées : toujours quatre à la fois', async () => {
    fetchFeedIcon.mockRejectedValue(failure());
    const { container } = render(<>{Array.from({ length: 200 }, (_, i) => <FeedFavicon key={i} iconUrl={`${URL_}${i}`} title="A" />)}</>);
    await waitFor(() => expect(container.querySelectorAll('img')).toHaveLength(200));
    // Affichées, mais pas encore toutes à l'écoute du réseau sur une machine lente.
    await act(async () => {});
    fetchFeedIcon.mockReset().mockImplementation(noAnswerYet);
    await online();
    expect(fetchFeedIcon).toHaveBeenCalledTimes(4);
  });

  it('changement de serveur pendant l’attente : l’icône est demandée sous le serveur affiché, et la ligne partie n’écrit rien', async () => {
    const first = await offline();
    let answer!: (b: Blob) => void;
    fetchFeedIcon.mockReset().mockReturnValueOnce(new Promise<Blob>((r) => { answer = r; })).mockResolvedValue(imageBlob());
    await online();
    first.unmount();
    act(() => useAuthStore.setState({ activeServerId: '8' }));
    const second = render(<FeedFavicon iconUrl={URL_} title="B" />);
    await waitFor(() => expect(img(second.container)?.getAttribute('src')).toBe('blob:icon-1'));
    expect(fetchFeedIcon.mock.calls.map((c) => c[0])).toEqual(['7', '8']);
    await act(async () => { answer(imageBlob()); });
    expect(img(second.container)?.getAttribute('src')).toBe('blob:icon-1');
  });
});

/* Campagne 1.11.2, m7 : sur un nouvel appareil avec des centaines de flux, en
 * HTTP/1.1 (six connexions), les demandes d'icônes passaient avant « marquer
 * lu ». Quatre à la fois au plus : il reste de la place pour le reste. */
describe('FeedFavicon — quatre demandes à la fois', () => {
  it('au-delà de quatre, les autres attendent leur tour, et toutes finissent', async () => {
    const answers: Array<() => void> = [];
    fetchFeedIcon.mockImplementation(() => new Promise<Blob>((r) => answers.push(() => r(imageBlob()))));
    const { container } = render(<>{Array.from({ length: 10 }, (_, i) => <FeedFavicon key={i} iconUrl={`${URL_}${i}`} title="A" />)}</>);
    await waitFor(() => expect(fetchFeedIcon).toHaveBeenCalledTimes(4));
    await act(async () => { answers.shift()!(); });
    await waitFor(() => expect(fetchFeedIcon).toHaveBeenCalledTimes(5));
    for (let round = 0; round < 10 && answers.length; round++) {
      await act(async () => { while (answers.length) answers.shift()!(); });
    }
    await waitFor(() => expect(container.querySelectorAll('img')).toHaveLength(10));
    expect(fetchFeedIcon).toHaveBeenCalledTimes(10);
  });
});

/* Campagne 1.11.2, m4 : le lecteur d'écran lisait la lettre avant le nom du
 * flux (« B Banc Limites »). Le nom est toujours écrit à côté. */
describe('LetterAvatar — lecteur d’écran', () => {
  it('la pastille est muette pour le lecteur d’écran', () => {
    const c = render(<LetterAvatar title="Banc Limites" />);
    expect(c.container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
  });

  it('la place vide de l’attente aussi', () => {
    fetchFeedIcon.mockReturnValue(new Promise<Blob>(() => {}));
    const { container } = render(<FeedFavicon iconUrl={URL_} title="A" />);
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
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

// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { Article } from '../../types';
import ArticleEnd from './ArticleEnd';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
afterEach(cleanup);

const a = (over: Partial<Article>) => ({ id: '1', title: 'Un', source: 'Next', url: 'https://a.example/1', content: '', ...over }) as Article;

describe('ArticleEnd', () => {
  it('propose l’article suivant, l’original et la liste', () => {
    const onNext = vi.fn(); const onBack = vi.fn(); const next = a({ id: '2', title: 'Deux', source: 'Clubic' });
    render(<ArticleEnd article={a({})} next={next} onNext={onNext} onBack={onBack} />);
    fireEvent.click(screen.getByRole('button', { name: /readingPane.upNext.*Clubic.*Deux/ }));
    expect(onNext).toHaveBeenCalledWith(next);
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://a.example/1');
    fireEvent.click(screen.getByRole('button', { name: 'readingPane.backToList' }));
    expect(onBack).toHaveBeenCalled();
  });

  it('dernier article, liste à côté, adresse dangereuse : rien', () => {
    const { container } = render(<ArticleEnd article={a({ url: 'javascript:alert(1)' })} next={null} onNext={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });

  it('une image absente laisse la place au titre', () => {
    const { container } = render(<ArticleEnd article={a({})} next={a({ id: '2', content: '<img src="https://a.example/x.jpg">' })} onNext={vi.fn()} />);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
  });
});

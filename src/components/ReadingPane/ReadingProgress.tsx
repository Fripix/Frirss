import { useEffect, useRef, useState, type RefObject } from 'react';
import { readProgressPercent } from '../../lib/readProgress';

interface ReadingProgressProps {
  container: RefObject<HTMLElement | null>;
  articleId: string | undefined;
  /** Où la barre se pose : le haut du volet, ou le bas de sa barre d'outils. */
  className: string;
}

/**
 * La barre de progression de lecture. Elle suit le défilement elle-même : tenue
 * par le volet, chaque image d'un défilement redessinait tout l'article ouvert.
 *
 * Une mesure par IMAGE, pas par événement de défilement. Le défilement par
 * inertie d'iOS émet ses événements plus vite que le rendu, et chacun lisait
 * `scrollHeight`/`clientHeight`, donc forçait un recalcul de mise en page.
 */
export default function ReadingProgress({ container, articleId, className }: ReadingProgressProps) {
  const [percent, setPercent] = useState(0);
  const mounted = useRef(false);

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      setPercent(readProgressPercent(el.scrollTop, el.scrollHeight, el.clientHeight));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    // Article suivant : zéro, sans mesurer. Au geste, le défilement est encore
    // celui du précédent. On ne mesure que montée en cours de lecture (barre
    // d'outils masquée).
    if (mounted.current) setPercent(0);
    else if (el.scrollTop > 0) onScroll();
    mounted.current = true;
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [container, articleId]);

  return percent > 0 ? <div className={`reading-progress absolute left-0 ${className}`} style={{ width: `${percent}%` }} /> : null;
}

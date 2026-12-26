import { useState, useEffect } from 'react';
import { sourceInitial } from '../lib/articleThumbnail';
import { knownFeedIcon, loadFeedIcon } from '../lib/feedIcons';
import { readableTextOn } from '../lib/readableText';

/**
 * Favicon d'un flux, avec repli sur une pastille-lettre colorée.
 *
 * Vivait dans `Sidebar.tsx` et n'y servait qu'elle. La liste d'articles
 * affichait la source en majuscules de 10 px : repérer « les articles du
 * Register » dans une vue Tous les flux demandait de lire au lieu de
 * reconnaître.
 *
 * L'icône vient du serveur FriRSS, qui la garde pour tous les appareils
 * (`src/lib/feedIcons.ts`, issue #37). Sans icône côté serveur, l'adresse de
 * FreshRSS est essayée directement ; si rien ne charge, la pastille-lettre.
 *
 * `size` est en pixels : 14 dans la barre latérale (densité d'origine), 16
 * dans la liste, où la ligne est plus haute.
 */
/**
 * Couleur stable tirée du titre. Rendue en hexadécimal et non en `hsl()` :
 * `readableTextOn()` ne lit que l'hexadécimal, et une couleur qu'elle ne sait
 * pas lire retombe sur le blanc — ce qui marchait par chance ici, la
 * luminosité étant fixée à 42 %. Autant que ce soit vrai plutôt que chanceux.
 */
function getLetterAvatarColor(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return hslToHex(hue, 0.5, 0.42);
}

function hslToHex(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const hex = (n: number) => Math.round(f(n) * 255).toString(16).padStart(2, '0');
  return `#${hex(0)}${hex(8)}${hex(4)}`;
}

/** Muette pour le lecteur d'écran : le nom du flux est toujours écrit à côté. */
export function LetterAvatar({ title, size = 14 }: { title?: string; size?: number }) {
  const letter = sourceInitial(title ?? '');
  const color = getLetterAvatarColor(title || '');
  return (
    <div
      aria-hidden="true"
      className="rounded flex-shrink-0 flex items-center justify-center font-bold leading-none"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(7, Math.round(size * 0.5)),
        background: color,
        color: readableTextOn(color),
      }}
    >
      {letter}
    </div>
  );
}

type Shown = 'pending' | 'server' | 'direct' | 'letter';

export default function FeedFavicon({ iconUrl, title, size = 14 }: { iconUrl?: string; title?: string; size?: number }) {
  // Déjà reçue dans la session : affichée au premier rendu.
  const initial = iconUrl ? knownFeedIcon(iconUrl) : null;
  const [src, setSrc] = useState<string | null>(initial ?? null);
  const [shown, setShown] = useState<Shown>(!iconUrl ? 'letter' : initial ? 'server' : initial === null ? 'direct' : 'pending');

  useEffect(() => {
    if (!iconUrl) { setShown('letter'); return; }
    const now = knownFeedIcon(iconUrl);
    if (now !== undefined) {
      setSrc(now);
      setShown(now ? 'server' : 'direct');
      return;
    }
    let cancelled = false;
    setShown('pending');
    void loadFeedIcon(iconUrl).then((got) => {
      if (cancelled) return;
      setSrc(got);
      setShown(got ? 'server' : 'direct');
    });
    return () => { cancelled = true; };
  }, [iconUrl]);

  // Après une panne (lettre, ou adresse de FreshRSS) : l'icône est redemandée au
  // retour du réseau, et au retour dans l'app — une icône restée à l'écran ne
  // l'était jamais. Ce qui est affiché reste en place jusqu'à la réponse.
  const lacking = !!iconUrl && (shown === 'letter' || shown === 'direct');
  useEffect(() => {
    if (!iconUrl || !lacking) return;
    let cancelled = false;
    const again = () => {
      if (document.visibilityState === 'hidden') return;
      // Sans icône côté serveur (404), ou en panne depuis moins de 30 s : rien.
      if (knownFeedIcon(iconUrl) !== undefined) return;
      void loadFeedIcon(iconUrl).then((got) => {
        if (cancelled || !got) return;
        setSrc(got);
        setShown('server');
      });
    };
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      cancelled = true;
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [iconUrl, lacking]);

  if (shown === 'letter' || !iconUrl) return <LetterAvatar title={title} size={size} />;
  // En attendant le serveur : la place de l'icône, vide. Une pastille-lettre
  // ici clignoterait à chaque rechargement, le temps de lire le cache.
  if (shown === 'pending') return <div aria-hidden="true" className="flex-shrink-0" style={{ width: size, height: size }} />;

  return (
    <img
      src={shown === 'server' && src ? src : iconUrl}
      alt=""
      className="rounded flex-shrink-0"
      style={{ width: size, height: size }}
      onError={() => setShown(shown === 'server' ? 'direct' : 'letter')}
    />
  );
}

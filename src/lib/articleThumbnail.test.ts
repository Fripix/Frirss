import { describe, it, expect } from 'vitest';
import { extractImageFromContent, sourceInitial } from './articleThumbnail';
import { expectLinearCpu } from '../../server/test/workMeasures';

describe('extractImageFromContent', () => {
  it('returns the first <img> src', () => {
    expect(extractImageFromContent('<p>hi</p><img src="https://x/a.jpg">')).toBe('https://x/a.jpg');
  });
  it('handles single quotes', () => {
    expect(extractImageFromContent("<img src='https://x/b.png' alt='x'>")).toBe('https://x/b.png');
  });
  it('returns null when there is no image', () => {
    expect(extractImageFromContent('<p>no image here</p>')).toBeNull();
  });
  it('returns null for empty input', () => {
    expect(extractImageFromContent('')).toBeNull();
  });
  // Lue dans le HTML brut, la valeur garde ses entités : `&amp;` partait tel
  // quel au serveur, et les vignettes de Reddit (URL signée) ne chargeaient pas.
  it('decodes the HTML entities of the src', () => {
    const html = '<img src="https://preview.redd.it/a.jpeg?width=140&amp;height=87&amp;s=b36">';
    expect(extractImageFromContent(html)).toBe('https://preview.redd.it/a.jpeg?width=140&height=87&s=b36');
  });
});

// Slashdot : le flux n'a que deux images, les boutons « Tweet » et Facebook, et
// chaque ligne de la liste prenait le premier pour vignette (campagne 1.12.0-r5).
describe('extractImageFromContent — les boutons de partage', () => {
  const button = (href: string, file = 'https://a.fsdn.com/sd/twitter_icon_large.png', attrs = '') => `<a class="slashpop" href="${href}"><img src="${file}"${attrs}></a>`;
  const tweet = button('http://twitter.com/home?status=Un+titre%3A+https%3A%2F%2Fexample.com%2F1');
  const facebook = button('http://www.facebook.com/sharer.php?u=https%3A%2F%2Fexample.com%2F1&amp;t=x', 'https://a.fsdn.com/sd/facebook_icon_large.png');
  const photo = '<img src="https://example.com/photo.jpg">';

  it('un flux qui n’a que des boutons de partage n’a pas de vignette', () => {
    expect(extractImageFromContent(`<p>Le texte.</p><p><div class="share_submission">\n${tweet}\n${facebook}\n</div></p>`)).toBeNull();
    for (const href of [
      'https://x.com/intent/post?text=a', 'https://twitter.com/intent/tweet?url=a', 'https://twitter.com/share?url=a', 'https://www.facebook.com/sharer/sharer.php?u=a',
      'https://www.linkedin.com/shareArticle?mini=true&amp;url=a', 'https://www.linkedin.com/sharing/share-offsite/?url=a', 'https://www.reddit.com/submit?url=a',
      'https://t.me/share/url?url=a', 'https://api.whatsapp.com/send?text=a', 'https://bsky.app/intent/compose?text=a', '//www.facebook.com/sharer.php?u=a',
    ]) expect(extractImageFromContent(button(href)), href).toBeNull();
    expect(extractImageFromContent("<a href='https://twitter.com/share?url=a'><span><img src='https://example.com/t.png'></span></a>")).toBeNull();
  });

  it('la photo reste la vignette, avant ou après les boutons', () => {
    for (const html of [`${photo}${tweet}`, `${tweet}${facebook}<p>Texte</p>${photo}`, `<a href="https://twitter.com/share?url=a">Tweeter</a> ${photo}`, `<a href="https://twitter.com/share?url=a"></a><article>${photo}</article>`]) {
      expect(extractImageFromContent(html), html).toBe('https://example.com/photo.jpg');
    }
  });

  it('une image liée ailleurs reste : l’article, un message, un profil, une adresse qui cite un partage', () => {
    for (const href of ['https://example.com/1', 'https://twitter.com/auteur/status/123', 'https://x.com/auteur', 'https://www.facebook.com/photo.php?fbid=1', 'https://www.reddit.com/r/pics/comments/1/submit/', 'https://example.com/?u=https://twitter.com/share', 'https://nottwitter.com/share', 'https://twitter.com/sharemarket']) {
      expect(extractImageFromContent(button(href, 'https://example.com/photo.jpg')), href).toBe('https://example.com/photo.jpg');
    }
  });

  it('une petite image, une image large, une icône sans lien restent', () => {
    for (const img of ['<img width="48" height="48" src="https://example.com/photo.jpg">', '<img src="https://example.com/photo.jpg" width="1200" height="90">', '<img alt="Tweet" src="https://example.com/photo.jpg">']) {
      expect(extractImageFromContent(img)).toBe('https://example.com/photo.jpg');
    }
  });

  it('une photo d’au moins 100 px dans un lien de partage reste : ce n’est pas un bouton', () => {
    expect(extractImageFromContent(button('https://twitter.com/share?url=a', 'https://example.com/photo.jpg', ' width="640" height="360"'))).toBe('https://example.com/photo.jpg');
    expect(extractImageFromContent(button('https://twitter.com/share?url=a', 'https://example.com/t.png', ' width="32"'))).toBeNull();
  });

  it('beaucoup de boutons ou de liens jamais fermés : le temps suit la longueur', () => {
    expectLinearCpu((text) => { extractImageFromContent(text); }, (size) => tweet.repeat(Math.ceil(size / tweet.length)), 1_000_000);
    expectLinearCpu((text) => { extractImageFromContent(text); }, (size) => '<a href="x" '.repeat(Math.ceil(size / 12)) + photo, 1_000_000);
  }, 60000);
});

describe('sourceInitial', () => {
  it('returns the uppercased first letter', () => {
    expect(sourceInitial('MacGeneration')).toBe('M');
  });
  it('trims leading whitespace', () => {
    expect(sourceInitial('  the verge')).toBe('T');
  });
  it('falls back to ? for empty', () => {
    expect(sourceInitial('')).toBe('?');
  });
});

// `nom[0]` ne prend que la moitié d'un emoji (paire de substitution) : un flux
// nommé « 🚀 Tech » affichait « \uFFFD » dans sa pastille.
describe('sourceInitial — noms qui ne commencent pas par une lettre simple', () => {
  it('garde entier un emoji en tête de nom', () => {
    expect(sourceInitial('🚀 Tech')).toBe('🚀');
  });

  it('ignore les espaces en tête', () => {
    expect(sourceInitial('  tech')).toBe('T');
  });
});

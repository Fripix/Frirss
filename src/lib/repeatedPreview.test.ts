import { describe, it, expect } from 'vitest';
import { previewBeyondTitle as p } from './repeatedPreview';
import { PREVIEW_LENGTH } from './articlePreview';

const cut = (s: string) => s.slice(0, PREVIEW_LENGTH);

describe('previewBeyondTitle', () => {
  it('titre long répété (Developpez.com) : rien, même quand le flux coupe son titre ou perd une virgule', () => {
    const title = 'Google affirme qu\'un pirate a dérobé les modèles d\'IA Gemini 4 Hydrogen et Carbon après s\'être introduit dans un environnement de test cloud, en exploitant une faille liée aux identifiants d\'un employ';
    expect(p(title, cut(`${title.replace('cloud,', 'cloud')}é Google a annoncé qu'un pirate informatique s'était introduit`))).toBe('');
    expect(p('« Ils pourraient débrancher la prise » : De plus en plus d\'entreprises et institutions de l\'UE abandonnent les solutions d\'IA américaines au profit d\'alternatives locales ou ouvertes',
      cut('« Ils pourraient débrancher la prise » : De plus en plus d\'entreprises et institutions de l\'UE abandonnent les solutions d\'IA américaines au profit d\'alternatives locales ou ouvertes Le mouvement est motivé'))).toBe('');
  });

  it('un titre court répété puis du texte : la suite, sans le titre', () => {
    expect(p('Rust 1.101 est disponible', 'RUST 1.101 est disponible — Le projet a publié une nouvelle version du langage ce matin.'))
      .toBe('Le projet a publié une nouvelle version du langage ce matin.');
    expect(p('Rust 1.101 est disponible', 'Rust 1.101 est disponible « Une version majeure », selon le projet et ses contributeurs.'))
      .toBe('« Une version majeure », selon le projet et ses contributeurs.');
  });

  it('une phrase qui commence par les mots du titre reste entière', () => {
    for (const [title, text] of [
      ['Rust 1.101 beta', 'Rust 1.101 beta est sorti ce matin avec des contrôles plus précis.'],
      ['新しいカメラが発売されました今日', '新しいカメラが発売されました今日から全国の店舗で販売されます。'],
      ['IA', 'IA : ce que change la loi pour les entreprises européennes cette année.'],
    ]) expect(p(title, text)).toBe(text);
  });

  it('un aperçu différent, ou qui ne partage que le début, n’est pas touché', () => {
    expect(p('Le site de l’Assemblée en maintenance', 'Pendant plusieurs heures cette nuit, le site affichait un message.')).toBe('Pendant plusieurs heures cette nuit, le site affichait un message.');
    const near = 'Les nouvelles règles du jeu vidéo en ligne expliquées aux parents et aux enfants';
    expect(p('Les nouvelles règles du jeu vidéo changent', near)).toBe(near);
  });

  it('un aperçu qui n’est qu’une adresse ou « Comments » disparaît, une phrase avec une adresse reste', () => {
    expect(p('Happy 17th Birthday', 'Article URL: https://a.example/x Comments URL: https://b.example/y Points: 3 # Comments: 0')).toBe('');
    expect(p('Troomi Wireless', 'Comments')).toBe('');
    expect(p('Un lien', 'https://a.example/x https://b.example/y')).toBe('');
    expect(p('Un lien', 'https://a.example/x est en panne')).toBe('https://a.example/x est en panne');
    expect(p('Un lien', '')).toBe('');
  });
});

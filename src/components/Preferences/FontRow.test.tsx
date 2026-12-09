// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { FontRow } from './AppearanceTab';

// Idée de la campagne 1.9.2 : à 320 px, les libellés longs des curseurs
// (« Larghezza della colonna », « Larghezza delle schede ») étaient coupés par
// `truncate`. Ils passent maintenant à la ligne, et la valeur ne se coupe pas.
describe('FontRow — un libellé long passe à la ligne', () => {
  afterEach(cleanup);

  it('le libellé n’est plus tronqué', () => {
    const { getByText } = render(
      <FontRow label="Larghezza della colonna" value="1200" min={480} max={1200} onChange={() => {}} />,
    );
    const label = getByText('Larghezza della colonna');
    expect(label.className).not.toMatch(/\btruncate\b/);
    expect(label.className).toMatch(/\bbreak-words\b/);
  });

  it('la valeur garde sa largeur, sur une seule ligne', () => {
    const { getByText } = render(
      <FontRow label="Largeur de la colonne" value="1200" min={480} max={1200} onChange={() => {}} />,
    );
    const value = getByText('1200px');
    expect(value.className).toMatch(/\bshrink-0\b/);
    expect(value.className).toMatch(/\bwhitespace-nowrap\b/);
  });
});

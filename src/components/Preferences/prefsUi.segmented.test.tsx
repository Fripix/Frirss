// @vitest-environment jsdom
//
// « Veröffentlichungsdatum » sortait de son bouton de 38 px à 320 px, et de 3 px
// à 390 px ; « Nieprzeczytane » et « Непрочитані » aussi. jsdom ne mesure rien :
// on tient les deux règles qui l'empêchent, mesurées dans un vrai navigateur.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import { Segmented } from './prefsUi';

afterEach(cleanup);

describe('Segmented', () => {
  it('un mot long élargit son bouton, et les boutons passent à la ligne', () => {
    const onChange = vi.fn();
    render(
      <Segmented
        label="Sortieren nach" value="received" onChange={onChange}
        options={[{ value: 'received', label: 'Empfangsdatum' }, { value: 'published', label: 'Veröffentlichungsdatum' }]}
      />,
    );
    expect(screen.getByRole('radiogroup').classList.contains('flex-wrap')).toBe(true);
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio.classList.contains('flex-1')).toBe(true);
      expect(radio.classList.contains('min-w-0')).toBe(false);
    }
    fireEvent.click(screen.getByRole('radio', { name: 'Veröffentlichungsdatum' }));
    expect(onChange).toHaveBeenCalledWith('published');
  });
});

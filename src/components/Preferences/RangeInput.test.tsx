// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { RangeInput } from './prefsUi';
import { useThemeStore, SHIPPED_THEMES } from '../../stores/themeStore';

const root = path.join(process.cwd(), 'src');
const fill = (el: Element) => Number((el as HTMLElement).style.getPropertyValue('--fill'));

describe('RangeInput — la partie remplie suit la valeur', () => {
  afterEach(cleanup);

  it.each([
    [160, 160, 480, 0], [480, 160, 480, 1], [320, 160, 480, 0.5],
    // Une valeur synchronisée hors bornes, ou illisible, ne fait pas déborder la piste.
    [900, 160, 480, 1], [10, 160, 480, 0], ['', 10, 20, 0], ['abc', 10, 20, 0], [5, 5, 5, 0],
  ])('%s entre %s et %s → %s', (value, min, max, expected) => {
    const { getByRole } = render(<RangeInput value={value} min={min} max={max} aria-label="x" onChange={() => {}} />);
    expect(fill(getByRole('slider'))).toBeCloseTo(expected);
  });

  it('reste un curseur natif : bornes, pas, nom, clavier et désactivation du navigateur', () => {
    const onChange = vi.fn();
    const { getByRole } = render(<RangeInput value={20} min={5} max={50} step={5} disabled aria-label="Longueur" className="w-24" onChange={onChange} />);
    const el = getByRole('slider', { name: 'Longueur' }) as HTMLInputElement;
    expect([el.type, el.min, el.max, el.step, el.disabled]).toEqual(['range', '5', '50', '5', true]);
    expect(el.className).toMatch(/\bprefs-range\b.*\bw-24\b/);
    fireEvent.change(el, { target: { value: '30' } });
    expect(onChange).toHaveBeenCalled();
  });
});

describe('RangeInput — des bordures foncées', () => {
  const before = useThemeStore.getState().theme;
  afterEach(() => { cleanup(); useThemeStore.setState({ theme: before }); });

  it('la partie vide reste claire dans le seul thème livré à bordures foncées', () => {
    const hollow = SHIPPED_THEMES.filter((theme) => {
      useThemeStore.setState({ theme });
      const { getByRole, unmount } = render(<RangeInput value={1} min={0} max={2} aria-label="x" onChange={() => {}} />);
      const is = getByRole('slider').hasAttribute('data-hollow');
      unmount();
      return is;
    });
    expect(hollow.map((t) => t.name)).toEqual(['FriRSS High Contrast']);
  });
});

describe('RangeInput — la piste', () => {
  const css = fs.readFileSync(path.join(root, 'styles/index.css'), 'utf8');

  it('la partie vide a la couleur des bordures, dans les deux moteurs', () => {
    expect(css).toContain('--range-empty: var(--panel-border);');
    for (const track of ['-webkit-slider-runnable-track', '-moz-range-track']) {
      const at = css.indexOf(`.prefs-range::${track}`);
      expect(css.slice(at, css.indexOf('\n  }', at))).toContain('var(--range-empty)');
    }
  });

  it('couleurs forcées : les couleurs du système', () => {
    expect(css.slice(css.indexOf('@media (forced-colors: active)'))).toMatch(/\.prefs-range, \.prefs-range\[data-hollow\] \{\s*forced-color-adjust: none;\s*--range-empty: Canvas;/);
  });

  // Un curseur posé à la main retrouverait la piste noire de Chromium.
  it('aucun curseur ne se passe de ce composant', () => {
    const files = fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx') && !f.includes('.test.'));
    expect(files.filter((f) => fs.readFileSync(path.join(root, f), 'utf8').includes('type="range"'))).toEqual([path.join('components', 'Preferences', 'prefsUi.tsx')]);
  });
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import Popover from '../components/ReadingPane/Popover';

/**
 * Un double-clic sur la flèche de « Traduire » : le menu s'ouvre au premier clic,
 * le second tombe dessus, et le `dblclick` qui suit remontait (par React, à
 * travers le portail) jusqu'au volet, qui allumait le mode Focus.
 */
function Bench({ onDouble }: { onDouble: () => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <div onDoubleClick={onDouble}>
      <button type="button" onClick={(e) => setAnchor(e.currentTarget)}>ouvrir</button>
      {anchor && createPortal(<Popover anchor={anchor} onClose={() => setAnchor(null)} label="menu"><button type="button" role="menuitem">Oui</button></Popover>, document.body)}
    </div>
  );
}
const at = { clientX: 40, clientY: 40 };

afterEach(cleanup);

describe('useOpeningClick — le double-clic qui ouvre', () => {
  it('ne sort pas du menu qu’il vient d’ouvrir', () => {
    const onDouble = vi.fn();
    render(<Bench onDouble={onDouble} />);
    fireEvent.click(screen.getByText('ouvrir'), { detail: 1, ...at });
    const item = screen.getByRole('menuitem');
    fireEvent.click(item, { detail: 2, ...at });
    fireEvent.doubleClick(item, { detail: 2, ...at });
    expect(onDouble).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).not.toBeNull();
  });

  it('ailleurs ou plus tard, un double-clic garde son effet', () => {
    const onDouble = vi.fn();
    render(<Bench onDouble={onDouble} />);
    fireEvent.click(screen.getByText('ouvrir'), { detail: 1, ...at });
    fireEvent.doubleClick(screen.getByRole('menuitem'), { detail: 2, clientX: 300, clientY: 300 });
    expect(onDouble).toHaveBeenCalledTimes(1);
  });
});

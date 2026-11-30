import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import fr from '../../locales/fr.json';

// Le réglage de tri des étiquettes s'appelait « A→Z », écrit en dur : ni
// traduit, ni clair sur ce qu'il fait une fois activé.
describe('Préférences › Étiquettes — tri alphabétique', () => {
  it('porte un libellé traduit', () => {
    const src = fs.readFileSync(path.resolve(__dirname, 'LabelsTab.tsx'), 'utf8');
    expect(src).not.toContain('"A→Z"');
    expect(src).toContain("t('preferences.labels.sortAlpha')");
    expect((fr.preferences.labels as Record<string, string>).sortAlpha).toBeTruthy();
  });
});

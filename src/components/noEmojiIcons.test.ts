import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/*
 * Un émoji en guise d'icône se dessine autrement sur chaque appareil (couleur,
 * taille, style) et ne suit ni le thème ni la couleur du texte. L'interface
 * dessine ses icônes au trait ; l'Administration faisait exception (✏️ 🔑 🔗).
 * Les drapeaux du choix de la langue ne sont pas visés (ce sont des drapeaux).
 */
const ROOT = path.resolve(__dirname);

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name) ? [p] : [];
  });
}

describe('icônes dessinées, pas d’émoji', () => {
  it('aucun émoji dans le rendu des composants', () => {
    const hits: string[] = [];
    for (const file of sources(ROOT)) {
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)) return; // commentaire
        if (/\p{Extended_Pictographic}/u.test(line)) hits.push(`${path.relative(ROOT, file)}:${i + 1}`);
      });
    }
    expect(hits).toEqual([]);
  });
});

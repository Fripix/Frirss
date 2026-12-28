import { describe, it, expect } from 'vitest';
import { READ_LATER_LABEL } from './viewLists';
import { nameOf, takenBy, nameOwners, categoryNameIssue, userLabels } from './labelNames';

const L = (n: string) => `user/-/label/${n}`;

describe('labelNames — collisions entre étiquettes et catégories', () => {
  const owners = { labels: [L('Veille'), L('Tech/IA')], categories: [L('Tech'), L('Sans catégorie')] };

  it('nameOf lit le nom après /label/', () => {
    expect(nameOf(L('Tech/IA'))).toBe('Tech/IA');
  });

  it('un nom de catégorie est pris par la catégorie, sans casse ni espaces autour', () => {
    expect(takenBy('  tech ', owners)).toBe('category');
    expect(takenBy('sans CATÉGORIE', owners)).toBe('category');
  });

  it('un nom d’étiquette est pris par l’étiquette, imbrication comprise', () => {
    expect(takenBy('veille', owners)).toBe('label');
    expect(takenBy('tech/ia', owners)).toBe('label');
  });

  it('un nom libre ou vide n’est pris par personne', () => {
    expect(takenBy('Homelab', owners)).toBeNull();
    expect(takenBy('   ', owners)).toBeNull();
  });

  it('l’élément renommé ne se bloque pas lui-même (changer la casse reste permis)', () => {
    expect(takenBy('VEILLE', owners, L('Veille'))).toBeNull();
    expect(takenBy('TECH', owners, L('Tech'))).toBeNull();
    // …mais une autre étiquette au même nom bloque toujours.
    expect(takenBy('Veille', owners, L('Tech'))).toBe('label');
  });

  it('nameOwners réunit les catégories portées par les flux et les dossiers vides', () => {
    expect(nameOwners({
      labels: [{ id: L('Veille') }],
      categoryIds: [L('Tech')],
      folderIds: [L('Tech'), L('Sans catégorie')],
    })).toEqual({ labels: [L('Veille'), READ_LATER_LABEL], categories: [L('Tech'), L('Sans catégorie')] });
  });

  // Absente de la liste des étiquettes, elle n'en existe pas moins chez FreshRSS :
  // une catégorie de ce nom prendrait sa place dans l'API.
  it('« À lire plus tard » est pris, même sans être dans la liste', () => {
    const none = nameOwners({ labels: [], categoryIds: [], folderIds: [] });
    expect(categoryNameIssue('À lire plus tard', none)).toBe('label');
    expect(categoryNameIssue(' à LIRE plus tard ', none)).toBe('label');
    for (const free of ['Lire plus tard', 'Read later', 'Plus tard']) expect(categoryNameIssue(free, none)).toBeNull();
    // Ses groupes sont des étiquettes ordinaires.
    expect(takenBy('À lire plus tard/Perso', none)).toBeNull();
  });

  it('une catégorie déjà nommée ainsi dans FreshRSS reste une catégorie : on peut y ranger et la renommer', () => {
    const owners = nameOwners({ labels: [], categoryIds: [READ_LATER_LABEL], folderIds: [] });
    expect(takenBy('À lire plus tard', owners)).toBe('category');
    expect(takenBy('Lectures', owners, READ_LATER_LABEL)).toBeNull();
  });

  it('categoryNameIssue : la barre oblique d’abord, puis les collisions', () => {
    expect(categoryNameIssue('A/B', owners)).toBe('slash');
    expect(categoryNameIssue('Veille', owners)).toBe('label');
    expect(categoryNameIssue('tech', owners)).toBe('category');
    expect(categoryNameIssue('tech', owners, L('Tech'))).toBeNull();
    expect(categoryNameIssue('', owners)).toBeNull();
    expect(categoryNameIssue('Homelab', owners)).toBeNull();
  });
});

describe('userLabels — ce que la liste des étiquettes retient de tag/list', () => {
  it('écarte un dossier (catégorie) même vide, que les flux ne portent pas', () => {
    const tags = [
      { id: L('Sans catégorie'), type: 'folder' },
      { id: L('Sans catégorie'), type: 'tag' },
      { id: L('Veille'), type: 'tag' },
      { id: 'user/-/state/com.google/starred' },
    ];
    // Un nom porté à la fois par une catégorie et une étiquette désigne le
    // même flux pour l’API : il reste écarté, comme avant.
    expect(userLabels(tags, [], 'user/-/label/À lire plus tard').map((t) => t.id)).toEqual([L('Veille')]);
  });

  it('écarte les catégories portées par les flux et « À lire plus tard » (serveur sans type)', () => {
    const tags = [{ id: L('Tech') }, { id: L('À lire plus tard') }, { id: L('Veille') }];
    expect(userLabels(tags, [L('Tech')], L('À lire plus tard')).map((t) => t.id)).toEqual([L('Veille')]);
  });
});

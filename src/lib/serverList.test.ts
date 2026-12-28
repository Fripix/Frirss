import { describe, it, expect } from 'vitest';
import {
  hostnameOf,
  displayServers,
  nextServerAfterDelete,
  canDeleteServer,
  canSwitchTo,
  type DisplayServer,
  shouldShowServerList,
  serverBarMode,
  serverBarShown,
} from './serverList';
import type { ServerConnection } from '../types';

const srv = (over: Partial<ServerConnection> & { id: number }): ServerConnection => ({
  name: `server-${over.id}`,
  url: `https://rss${over.id}.example.com`,
  freshrss_user: 'alice',
  has_token: true,
  ...over,
});

describe('hostnameOf', () => {
  it('rend l\'hôte d\'une URL valide', () => {
    expect(hostnameOf('https://rss.example.com/api/')).toBe('rss.example.com');
  });

  it('retire le préfixe www.', () => {
    expect(hostnameOf('https://www.example.com')).toBe('example.com');
  });

  it('rend l\'entrée telle quelle si l\'URL est malformée', () => {
    expect(hostnameOf('pas une url')).toBe('pas une url');
  });
});

describe('displayServers', () => {
  it('rend la liste inchangée quand l\'actif a un enregistrement', () => {
    const servers = [srv({ id: 1 }), srv({ id: 2 })];
    const out = displayServers(servers, 1, 'https://rss1.example.com');
    expect(out).toHaveLength(2);
    expect(out.some((s) => s.synthetic)).toBe(false);
  });

  it('préfixe une entrée synthétique quand l\'actif n\'a pas d\'enregistrement', () => {
    const out = displayServers([srv({ id: 2 })], 99, 'https://www.legacy.example.com');
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      id: 99,
      name: 'legacy.example.com',
      url: 'https://www.legacy.example.com',
      synthetic: true,
    });
  });

  it('compare les identifiants sans tenir compte du type', () => {
    const out = displayServers([srv({ id: 1 })], '1', 'https://rss1.example.com');
    expect(out).toHaveLength(1);
  });

  it('n\'ajoute rien quand aucune URL de connexion n\'est active', () => {
    expect(displayServers([srv({ id: 1 })], null, '')).toHaveLength(1);
  });

  it('nomme l\'entrée synthétique __current__ quand l\'identifiant actif est absent', () => {
    const out = displayServers([], null, 'https://rss.example.com');
    expect(out[0].id).toBe('__current__');
  });
});

describe('nextServerAfterDelete', () => {
  it('ne bascule pas quand le serveur supprimé n\'était pas l\'actif', () => {
    expect(nextServerAfterDelete([srv({ id: 2 })], 1, 2)).toBeNull();
  });

  it('choisit le serveur par défaut quand l\'actif est supprimé', () => {
    const remaining = [srv({ id: 2 }), srv({ id: 3, is_default: 1 })];
    expect(nextServerAfterDelete(remaining, 1, 1)?.id).toBe(3);
  });

  it('choisit le premier restant faute de serveur par défaut', () => {
    const remaining = [srv({ id: 2 }), srv({ id: 3 })];
    expect(nextServerAfterDelete(remaining, 1, 1)?.id).toBe(2);
  });

  it('ne bascule pas vers un serveur sans jeton', () => {
    const remaining = [srv({ id: 2, has_token: false })];
    expect(nextServerAfterDelete(remaining, 1, 1)).toBeNull();
  });

  it('ne bascule pas quand il ne reste rien', () => {
    expect(nextServerAfterDelete([], 1, 1)).toBeNull();
  });
});

describe('canDeleteServer', () => {
  it('refuse la suppression du dernier serveur', () => {
    expect(canDeleteServer([srv({ id: 1 })])).toBe(false);
  });

  it('autorise la suppression dès qu\'il y en a deux', () => {
    expect(canDeleteServer([srv({ id: 1 }), srv({ id: 2 })])).toBe(true);
  });
});

describe('shouldShowServerList', () => {
  it('cache la liste tant qu’aucun chargement n’a abouti et qu’il n’y a rien en mémoire', () => {
    // Le cas dangereux : displayServers() fabriquerait une ligne synthétique à
    // partir de serverUrl, indiscernable d’un compte hérité.
    expect(shouldShowServerList(0, false)).toBe(false);
  });

  it('affiche la liste dès qu’un serveur est déjà en mémoire, sans attendre', () => {
    expect(shouldShowServerList(2, false)).toBe(true);
  });

  it('affiche la liste une fois le chargement abouti, même vide', () => {
    expect(shouldShowServerList(0, true)).toBe(true);
  });

  it('affiche la liste quand les deux conditions tiennent', () => {
    expect(shouldShowServerList(3, true)).toBe(true);
  });
});

describe('canSwitchTo', () => {
  const srv = (over: Partial<DisplayServer> = {}): DisplayServer =>
    ({ id: 2, name: 'B', url: 'https://b.example.com', ...over } as DisplayServer);

  it('allows switching to another server', () => {
    expect(canSwitchTo(srv(), 1)).toBe(true);
  });

  it('refuses the server already active', () => {
    expect(canSwitchTo(srv({ id: 1 }), 1)).toBe(false);
  });

  it('compares ids as text, since one side is a number and the other a string', () => {
    expect(canSwitchTo(srv({ id: 1 }), '1')).toBe(false);
    expect(canSwitchTo(srv({ id: '1' }), 1)).toBe(false);
  });

  it('refuses a synthetic entry', () => {
    // La connexion active sans enregistrement en base : elle se voit, elle ne
    // se gère pas, et « basculer » vers elle n'aurait aucun sens.
    expect(canSwitchTo(srv({ synthetic: true }), 1)).toBe(false);
  });

  it('allows switching when nothing is active yet', () => {
    expect(canSwitchTo(srv(), null)).toBe(true);
  });
});

describe('barre des serveurs — montrée d’office dès deux serveurs', () => {
  const auto = { topbarVisible: true, topbarChosen: false };
  const auth = (servers: ServerConnection[], over = {}) => ({
    servers, serverCount: servers.length, activeServerId: servers[0]?.id ?? null, serverUrl: servers[0]?.url ?? '', ...over,
  });

  it('sans choix : masquée avec un serveur, montrée avec deux', () => {
    expect(serverBarShown(auto, auth([srv({ id: 1 })]))).toBe(false);
    expect(serverBarShown(auto, auth([srv({ id: 1 }), srv({ id: 2 })]))).toBe(true);
  });

  it('un choix l’emporte dans les deux sens', () => {
    expect(serverBarShown({ topbarVisible: true, topbarChosen: true }, auth([srv({ id: 1 })]))).toBe(true);
    expect(serverBarShown({ topbarVisible: false, topbarChosen: true }, auth([srv({ id: 1 }), srv({ id: 2 })]))).toBe(false);
  });

  it('réglage venu de la 1.12.0 : « vrai » n’est pas un choix, « faux » en est un', () => {
    expect(serverBarMode(true, false)).toBe('auto');
    expect(serverBarMode(false, false)).toBe('hide');
  });

  it('avant la première réponse, le nombre retenu du dernier lancement', () => {
    expect(serverBarShown(auto, auth([], { serverCount: 2, activeServerId: 1, serverUrl: 'https://a.example' }))).toBe(true);
    expect(serverBarShown(auto, auth([], { activeServerId: 1, serverUrl: 'https://a.example' }))).toBe(false);
  });

  it('une connexion sans enregistrement compte : on peut vouloir en partir', () => {
    expect(serverBarShown(auto, auth([srv({ id: 1 })], { activeServerId: 'ancien', serverUrl: 'https://ancien.example' }))).toBe(true);
  });
});

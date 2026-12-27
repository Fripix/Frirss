import { describe, it, expect, beforeEach } from 'vitest';
import { androidBackGesture, fixedBackLayers, HistoryLayers, isAndroid, type Layer } from './historyLayers';

// Discussion #19, point 3 : sur Android, le geste retour natif fermait l'app
// au lieu de revenir de l'article à la liste, parce qu'ouvrir un article
// n'inscrivait rien dans l'historique. Chaque surface qui recouvre l'écran
// pousse une entrée ; un retour (geste ou navigateur) ferme la couche du
// dessus. Fermer depuis l'app retire l'entrée sans fermer autre chose.
//
// M-08 (1.9.0) : seules les trois couches fixes (article, tiroir,
// Préférences) poussaient une entrée. Feuilles du bas, confirmations et menus
// contextuels n'en poussaient pas : le retour fermait l'app (menu d'article,
// Options, « Tout lu ? »), l'article sous la feuille « More », ou le tiroir en
// laissant le menu d'un flux à l'écran.

describe('isAndroid', () => {
  it('reconnaît Chrome Android et rien d’autre', () => {
    expect(isAndroid('Mozilla/5.0 (Linux; Android 17; sdk_gphone64_x86_64) AppleWebKit/537.36 Chrome/145.0 Mobile Safari/537.36')).toBe(true);
    expect(isAndroid('Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Version/27.0 Mobile/15E148 Safari/604.1')).toBe(false);
    expect(isAndroid('Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 Safari/605.1.15')).toBe(false);
  });
});

// Issue #48 : sur une Galaxy Tab S9, le geste retour depuis un article fermait
// l'app. Chrome demande la version bureau des sites sur les grandes tablettes
// (10 pouces et 8 Go) : son agent ne dit plus « Android » mais « X11; Linux
// x86_64 », et le retour n'était plus pris en charge. Et sur tablette l'article,
// posé à côté de la liste, n'était pas une couche : le retour quittait l'app.
describe('androidBackGesture — Chrome Android, même en version bureau (issue #48)', () => {
  const PIXEL = 'Mozilla/5.0 (Linux; Android 17; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36';
  const TABLET_DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';

  it('reconnaît un téléphone Android, comme avant', () => {
    expect(androidBackGesture(PIXEL, 5)).toBe(true);
  });

  it('reconnaît une tablette Android dont Chrome demande la version bureau (agent Linux, écran tactile) — Galaxy Tab S9', () => {
    expect(androidBackGesture(TABLET_DESKTOP, 10)).toBe(true);
  });

  // Formes qui pourraient casser : rien ne change hors d’Android.
  it('un PC Linux sans écran tactile garde le retour du navigateur', () => {
    expect(androidBackGesture(TABLET_DESKTOP, 0)).toBe(false);
    expect(androidBackGesture('Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0', 0)).toBe(false);
  });

  it('un iPad (qui se dit Macintosh, écran tactile) ne change pas : le propriétaire veut iOS intact', () => {
    expect(androidBackGesture('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15', 5)).toBe(false);
    expect(androidBackGesture('Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Version/27.0 Mobile/15E148 Safari/604.1', 5)).toBe(false);
  });

  it('un Chromebook tactile et un PC Windows tactile ne changent pas', () => {
    expect(androidBackGesture('Mozilla/5.0 (X11; CrOS x86_64 16000.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36', 10)).toBe(false);
    expect(androidBackGesture('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36', 10)).toBe(false);
  });
});

describe('fixedBackLayers — l’article est une couche à toute taille d’écran (issue #48)', () => {
  const open = { searching: false, article: true, readingFocus: false, sidebarVisible: true, preferencesOpen: true };

  it('sur tablette, l’article ouvert à côté de la liste est une couche : le retour revient à la liste', () => {
    expect(fixedBackLayers('tablet', { ...open, sidebarVisible: false, preferencesOpen: false })).toEqual({ search: false, article: true, focus: false, drawer: false, prefs: false });
  });

  it('en grand affichage (tablette à l’horizontale), l’article et les Préférences sont des couches', () => {
    expect(fixedBackLayers('desktop', open)).toEqual({ search: false, article: true, focus: false, drawer: false, prefs: true });
  });

  // Formes qui pourraient casser.
  it('en grand affichage, la barre latérale n’est jamais une couche : elle n’est pas un tiroir', () => {
    expect(fixedBackLayers('desktop', { searching: false, article: false, readingFocus: false, sidebarVisible: true, preferencesOpen: false })).toEqual({ search: false, article: false, focus: false, drawer: false, prefs: false });
  });

  it('sur téléphone, rien ne change : article, tiroir et Préférences', () => {
    expect(fixedBackLayers('mobile', open)).toEqual({ search: false, article: true, focus: false, drawer: true, prefs: true });
    expect(fixedBackLayers('mobile', { searching: false, article: false, readingFocus: false, sidebarVisible: false, preferencesOpen: false })).toEqual({ search: false, article: false, focus: false, drawer: false, prefs: false });
  });

  it('sur tablette, le tiroir ouvert reste une couche, comme avant', () => {
    expect(fixedBackLayers('tablet', { searching: false, article: false, readingFocus: false, sidebarVisible: true, preferencesOpen: false }).drawer).toBe(true);
  });
});

// Campagne 1.12.0-r5, A6 : le retour avec la recherche ouverte quittait l’app.
describe('la recherche est une couche, sous l’article', () => {
  const state = { searching: true, article: true, readingFocus: false, sidebarVisible: false, preferencesOpen: false };

  it('à toute taille d’écran', () => {
    for (const size of ['mobile', 'tablet', 'desktop'] as const) expect(fixedBackLayers(size, state)).toMatchObject({ search: true, article: true });
  });

  it('même ouverte après lui, l’article se ferme d’abord, puis la recherche', () => {
    const closed: string[] = [];
    const queue: (() => void)[] = [];
    const h = new HistoryLayers({ push: () => {}, go: () => {}, close: (layer) => { closed.push(layer); }, schedule: (fn) => queue.push(fn) });
    const tick = () => { while (queue.length) queue.shift()!(); };
    h.sync({ article: true }); tick();
    h.sync({ article: true, search: true }); tick();
    h.onPop(1); tick();
    h.onPop(0); tick();
    expect(closed).toEqual(['article', 'search']);
  });
});

// Relecture du correctif #48 : en mode Focus sur tablette, le retour fermait
// l’article et laissait le Focus : un volet vide, sans liste ni barre
// d’outils, dont on ne sortait qu’au clavier (Échap). Le Focus est une couche
// au-dessus de l’article : le retour le quitte d’abord, comme Échap, puis
// ferme l’article. Une couche refusée qui reprend son entrée ne convient pas :
// Chrome saute au retour une entrée poussée sans geste (mesuré sur
// l’émulateur : le second retour quittait l’app).
describe('fixedBackLayers — le mode Focus est une couche au-dessus de l’article (issue #48)', () => {
  const state = { searching: false, article: true, readingFocus: true, sidebarVisible: false, preferencesOpen: false };

  it('sur tablette et en grand affichage, le Focus actif est une couche', () => {
    expect(fixedBackLayers('tablet', state).focus).toBe(true);
    expect(fixedBackLayers('desktop', state).focus).toBe(true);
  });

  it('sur téléphone, où le Focus ne change rien à l’écran, il n’en est pas une', () => {
    expect(fixedBackLayers('mobile', state).focus).toBe(false);
  });

  it('le premier retour quitte le Focus, l’article reste ; le second ferme l’article', () => {
    const closed: string[] = [];
    const queue: (() => void)[] = [];
    const h = new HistoryLayers({ push: () => {}, go: () => {}, close: (layer) => { closed.push(layer); }, schedule: (fn) => queue.push(fn) });
    const tick = () => { while (queue.length) queue.shift()!(); };
    h.sync(fixedBackLayers('desktop', { ...state, readingFocus: false })); tick();
    h.sync(fixedBackLayers('desktop', state)); tick();
    h.onPop(1); tick();
    expect(closed).toEqual(['focus']);
    h.sync(fixedBackLayers('desktop', { ...state, readingFocus: false })); tick();
    h.onPop(0); tick();
    expect(closed).toEqual(['focus', 'article']);
  });

  // Changer de vue en Focus (touche n, palette) vide l'article puis ouvre le
  // premier de la vue (`openFirstUnreadInFocus`) : le Focus reste, sa couche
  // aussi. Liée à l'article, elle partirait et reviendrait avec lui, poussée
  // sans geste après le chargement — l'entrée que Chrome saute.
  it('changer de vue en Focus : la couche Focus reste ; liste en mémoire, aucune écriture', () => {
    const log: string[] = [];
    const queue: (() => void)[] = [];
    const h = new HistoryLayers({ push: (d) => log.push(`push:${d}`), go: (d) => log.push(`go:${d}`), close: () => {}, schedule: (fn) => queue.push(fn) });
    const tick = () => { while (queue.length) queue.shift()!(); };
    h.sync(fixedBackLayers('desktop', state)); tick();
    expect(log).toEqual(['push:1', 'push:2']);
    // Même rendu : l'article vidé puis le premier de la vue ouvert.
    h.sync(fixedBackLayers('desktop', { ...state, article: false }));
    h.sync(fixedBackLayers('desktop', state)); tick();
    expect(log).toEqual(['push:1', 'push:2']);
    // Liste à charger : l'article revient plus tard, le Focus garde son entrée.
    expect(fixedBackLayers('desktop', { ...state, article: false }).focus).toBe(true);
  });
});

/**
 * Un historique de navigateur simulé : une pile d’entrées (chacune porte la
 * profondeur que l'app y a écrite), un index courant, des traversées
 * asynchrones (`go` ne livre son `popstate` qu'à `deliver()`), et un retour
 * de l'utilisateur (`userBack()`) qui recule d'une entrée.
 */
function harness(base = 0) {
  const log: string[] = [];
  const closed: string[] = [];
  const queue: (() => void)[] = [];
  // Les entrées d'avant (un rechargement sur une entrée poussée) existent aussi.
  const entries: number[] = Array.from({ length: base + 1 }, (_, i) => i);
  let index = base;
  let pending: number | null = null;
  // Le délai de secours d'une traversée sans `popstate` : armé, annulé, déclenché à la main.
  let timer: (() => void) | null = null;
  const h = new HistoryLayers({
    push: (depth) => {
      log.push(`push:${depth}`);
      entries.splice(index + 1, entries.length, depth);
      index++;
    },
    go: (delta) => {
      log.push(`go:${delta}`);
      pending = Math.max(0, index + delta);
    },
    close: (layer) => { closed.push(layer); },
    schedule: (fn) => { queue.push(fn); },
    wait: (fn) => { timer = fn; return () => { if (timer === fn) timer = null; }; },
    depthNow: () => entries[index],
  }, base);
  const tick = () => { while (queue.length) queue.shift()!(); };
  return {
    h, log, closed,
    tick,
    /** Le navigateur ignore la traversée demandée : aucun `popstate` ne viendra. */
    drop: () => { pending = null; },
    /** Le délai de secours s'écoule. */
    timeout: () => { const fn = timer; timer = null; fn?.(); tick(); },
    get armed() { return timer !== null; },
    /** Livre le `popstate` d'une traversée demandée par l'app. */
    deliver: () => {
      if (pending === null) throw new Error('aucune traversée en cours');
      index = pending; pending = null;
      h.onPop(entries[index]); tick();
    },
    /** Livre la traversée en cours, s'il y en a une. */
    settle: () => { if (pending !== null) { index = pending; pending = null; h.onPop(entries[index]); tick(); } },
    /** Le geste retour d'Android. */
    userBack: () => {
      if (index === 0) { log.push('quitte'); return; }
      index--;
      h.onPop(entries[index]); tick();
    },
    /** Une surface flottante, telle que la branche `useBackLayer`. */
    overlay: (name: string, refuse = false) => h.openOverlay(() => {
      closed.push(name);
      return refuse ? false : undefined;
    }),
    get index() { return index; },
  };
}

const none: Record<Layer, boolean> = { search: false, article: false, focus: false, drawer: false, prefs: false };

describe('HistoryLayers', () => {
  let t: ReturnType<typeof harness>;
  beforeEach(() => { t = harness(); });

  it('pousse une entrée quand une couche s’ouvre, pas quand elle change de contenu', () => {
    t.h.sync({ ...none, article: true }); t.tick();
    t.h.sync({ ...none, article: true }); t.tick(); // article suivant : même couche
    expect(t.log).toEqual(['push:1']);
  });

  it('un retour ferme la couche du dessus — les préférences avant le tiroir, le tiroir avant l’article', () => {
    t.h.sync({ ...none, article: true }); t.tick();
    t.h.sync({ article: true, drawer: true, prefs: false }); t.tick();
    t.h.sync({ article: true, drawer: true, prefs: true }); t.tick();
    expect(t.log).toEqual(['push:1', 'push:2', 'push:3']);
    t.userBack(); expect(t.closed).toEqual(['prefs']);
    t.h.sync({ article: true, drawer: true, prefs: false }); t.tick();
    t.userBack(); expect(t.closed).toEqual(['prefs', 'drawer']);
    t.h.sync({ ...none, article: true }); t.tick();
    t.userBack(); expect(t.closed).toEqual(['prefs', 'drawer', 'article']);
    t.h.sync(none); t.tick();
    expect(t.log).toEqual(['push:1', 'push:2', 'push:3']); // aucun retour synthétique
  });

  it('un retour sans couche ouverte ne ferme rien (le navigateur quitte, comme toute app)', () => {
    t.userBack();
    expect(t.closed).toEqual([]);
    expect(t.log).toEqual(['quitte']);
  });

  it('fermer depuis l’app retire l’entrée (back synthétique) et ce pop-là ne ferme pas la couche suivante', () => {
    t.h.sync({ ...none, article: true }); t.tick();
    t.h.sync({ ...none, article: true, prefs: true }); t.tick();
    // la croix des préférences
    t.h.sync({ ...none, article: true }); t.tick();
    expect(t.log).toEqual(['push:1', 'push:2', 'go:-1']);
    t.deliver(); // le popstate provoqué par ce retour
    expect(t.closed).toEqual([]); // l'article reste ouvert
    t.userBack(); // un vrai geste retour, maintenant
    expect(t.closed).toEqual(['article']);
  });

  it('ne fait jamais plus de back qu’il n’a poussé', () => {
    t.h.sync(none); t.tick();
    expect(t.log).toEqual([]);
    t.h.sync({ ...none, article: true }); t.tick();
    t.userBack(); // retour natif : l'app ferme l'article en réponse…
    t.h.sync(none); t.tick(); // …ce qui ne doit pas déclencher un back de plus
    expect(t.log).toEqual(['push:1']);
  });
});

describe('HistoryLayers — surfaces flottantes (M-08)', () => {
  let t: ReturnType<typeof harness>;
  beforeEach(() => { t = harness(); });

  it('la feuille « More » d’un article : le retour ferme la feuille seule, l’article reste ouvert', () => {
    t.h.sync({ ...none, article: true }); t.tick();
    t.overlay('more'); t.tick();
    expect(t.log).toEqual(['push:1', 'push:2']);
    t.userBack();
    expect(t.closed).toEqual(['more']);
    t.userBack();
    expect(t.closed).toEqual(['more', 'article']);
  });

  it('le menu d’un flux dans le tiroir : le retour ferme le menu, pas le tiroir', () => {
    t.h.sync({ ...none, drawer: true }); t.tick();
    t.overlay('feedMenu'); t.tick();
    t.userBack();
    expect(t.closed).toEqual(['feedMenu']);
  });

  it('une feuille ouverte sur la liste : le retour la ferme au lieu de quitter l’app', () => {
    t.overlay('options'); t.tick();
    t.userBack();
    expect(t.closed).toEqual(['options']);
    expect(t.log).not.toContain('quitte');
  });

  it('une surface au-dessus des Préférences se ferme avant elles', () => {
    t.h.sync({ ...none, prefs: true }); t.tick();
    t.overlay('confirm'); t.tick();
    t.userBack();
    expect(t.closed).toEqual(['confirm']);
  });

  it('deux surfaces empilées se ferment une par une, la dernière ouverte d’abord', () => {
    t.overlay('sheet'); t.tick();
    t.overlay('confirm'); t.tick();
    t.userBack(); expect(t.closed).toEqual(['confirm']);
    t.userBack(); expect(t.closed).toEqual(['confirm', 'sheet']);
  });

  it('fermée au doigt ou par Échap : un seul retour synthétique, dont le popstate ne ferme rien', () => {
    t.h.sync({ ...none, article: true }); t.tick();
    const sheet = t.overlay('more'); t.tick();
    t.h.closeOverlay(sheet); t.tick();
    expect(t.log).toEqual(['push:1', 'push:2', 'go:-1']);
    t.deliver();
    expect(t.closed).toEqual([]);
    t.userBack();
    expect(t.closed).toEqual(['article']);
  });

  it('une surface fermée après un vrai retour ne déclenche pas de retour en plus', () => {
    const sheet = t.overlay('sheet'); t.tick();
    t.userBack();
    t.h.closeOverlay(sheet); t.tick(); // le composant se démonte en réponse
    expect(t.log).toEqual(['push:1']);
  });

  it('une entrée de feuille qui ouvre une confirmation : aucune écriture d’historique, et le retour ferme la confirmation', () => {
    const sheet = t.overlay('sheet'); t.tick();
    t.h.closeOverlay(sheet);
    t.overlay('confirm'); t.tick(); // même rendu
    expect(t.log).toEqual(['push:1']);
    t.userBack();
    expect(t.closed).toEqual(['confirm']);
  });

  it('une surface fermée par navigation avec l’article : un seul retour de deux entrées', () => {
    t.h.sync({ ...none, article: true }); t.tick();
    const sheet = t.overlay('more'); t.tick();
    t.h.closeOverlay(sheet);
    t.h.sync(none); t.tick();
    expect(t.log).toEqual(['push:1', 'push:2', 'go:-2']);
    t.deliver();
    expect(t.closed).toEqual([]);
    expect(t.index).toBe(0);
  });

  it('ouvrir, fermer et rouvrir dans le même rendu (StrictMode) ne pousse qu’une entrée', () => {
    const a = t.overlay('sheet');
    t.h.closeOverlay(a);
    t.overlay('sheet');
    t.tick();
    expect(t.log).toEqual(['push:1']);
  });

  // « Tout lu ? » au travail refuse le retour. Avant, la boîte reprenait son
  // entrée par une nouvelle entrée poussée sans geste : Chrome saute au
  // retour l'entrée qui est dessous, et le second retour quittait l'app
  // (mesuré sur l'émulateur). Elle revient maintenant à son entrée d'origine,
  // restée devant, poussée sous le geste qui l'a ouverte.
  it('une surface qui refuse de se fermer (confirmation au travail) revient à son entrée, sans en pousser une', () => {
    t.overlay('confirm', true); t.tick();
    t.userBack();
    expect(t.closed).toEqual(['confirm']);
    expect(t.log).toEqual(['push:1', 'go:1']);
    t.deliver();
    expect(t.index).toBe(1);
    t.userBack(); // elle refuse encore, l'app ne quitte toujours pas
    t.deliver();
    expect(t.log).toEqual(['push:1', 'go:1', 'go:1']);
    expect(t.log).not.toContain('quitte');
    expect(t.closed).toEqual(['confirm', 'confirm']);
  });

  it('la confirmation refusée au-dessus d’un article : l’article reste ouvert, son entrée aussi', () => {
    t.h.sync({ ...none, article: true });
    t.overlay('confirm', true); t.tick();
    t.userBack(); t.settle();
    expect(t.closed).toEqual(['confirm']);
    expect(t.index).toBe(2);
  });

  it('le travail fini, la boîte fermée reprend son entrée une fois, sans orpheline', () => {
    const c = t.overlay('confirm', true); t.tick();
    t.userBack(); t.settle();
    t.h.closeOverlay(c); t.tick();
    expect(t.log.filter((l) => l === 'go:-1')).toHaveLength(1);
    t.settle();
    expect(t.index).toBe(0);
    t.userBack();
    expect(t.log).toContain('quitte');
  });

  it('pendant le retour vers son entrée, rien n’est poussé ; une surface ouverte entre-temps attend', () => {
    t.overlay('confirm', true); t.tick();
    t.userBack();
    t.overlay('sheet'); t.tick();
    t.settle();
    expect(t.index).toBe(2);
    t.userBack();
    expect(t.closed).toEqual(['confirm', 'sheet']);
  });

  // Si le navigateur ignorait ce `history.go(1)` (non vérifié sur Chrome), le
  // registre attendait pour toujours un `popstate` : plus rien n'était écrit.
  it('le `go(1)` ignoré : passé le délai, le registre se recale sur l’entrée réelle, sans pousser', () => {
    const c = t.overlay('confirm', true); t.tick();
    t.userBack();
    expect(t.log).toEqual(['push:1', 'go:1']);
    t.drop();
    expect(t.armed).toBe(true);
    t.timeout();
    expect(t.log).toEqual(['push:1', 'go:1']); // rien poussé sans geste
    // Le travail fini, la boîte fermée : aucune entrée à reprendre.
    t.h.closeOverlay(c); t.tick();
    expect(t.log).toEqual(['push:1', 'go:1']);
    // La surface suivante, ouverte par un geste, pousse de nouveau.
    t.overlay('sheet'); t.tick();
    expect(t.log).toEqual(['push:1', 'go:1', 'push:1']);
    t.userBack();
    expect(t.closed).toEqual(['confirm', 'sheet']);
  });

  it('le `popstate` arrivé à temps désarme le délai', () => {
    t.overlay('confirm', true); t.tick();
    t.userBack();
    expect(t.armed).toBe(true);
    t.deliver();
    expect(t.armed).toBe(false);
  });

  it('un retour synthétique ordinaire arme aussi le délai, et son popstate le désarme', () => {
    const sheet = t.overlay('sheet'); t.tick();
    t.h.closeOverlay(sheet); t.tick();
    expect(t.armed).toBe(true);
    t.deliver();
    expect(t.armed).toBe(false);
    t.overlay('sheet'); t.tick();
    expect(t.log).toEqual(['push:1', 'go:-1', 'push:1']);
  });

  it('après un rechargement sur une entrée poussée, la boîte refusée revient à la sienne', () => {
    t = harness(2);
    t.overlay('confirm', true); t.tick();
    t.userBack(); t.settle();
    expect(t.index).toBe(3);
    expect(t.log.filter((l) => l.startsWith('push'))).toEqual(['push:3']);
  });

  it('une ouverture pendant un retour synthétique attend son popstate avant de pousser', () => {
    const sheet = t.overlay('sheet'); t.tick();
    t.h.closeOverlay(sheet); t.tick();
    t.overlay('confirm'); t.tick();
    expect(t.log).toEqual(['push:1', 'go:-1']); // rien poussé sous la traversée en cours
    t.deliver();
    expect(t.log).toEqual(['push:1', 'go:-1', 'push:1']);
    t.userBack();
    expect(t.closed).toEqual(['confirm']);
  });

  it('après un rechargement sur une entrée poussée, les profondeurs repartent de cette entrée', () => {
    t = harness(2);
    t.overlay('sheet'); t.tick();
    expect(t.log).toEqual(['push:3']);
    t.userBack();
    expect(t.closed).toEqual(['sheet']);
    t.userBack(); // une entrée d'avant le rechargement : rien à fermer
    expect(t.closed).toEqual(['sheet']);
  });
});

/*
 * Page reconstruite avec des couches ouvertes (Android : passage en sombre,
 * « Actualiser », mise à jour). Les entrées trouvées sont reprises ; en
 * pousser une nouvelle au démarrage, sans geste, faisait quitter l'app au
 * premier retour (Chrome saute une telle entrée).
 */
describe('HistoryLayers — entrées trouvées au démarrage', () => {
  function restarted(stored: number) {
    const log: string[] = [];
    const queue: (() => void)[] = [];
    const h = new HistoryLayers({ push: (d) => log.push(`push:${d}`), go: (d) => log.push(`go:${d}`), close: (l) => { log.push(`ferme:${l}`); }, schedule: (fn) => queue.push(fn) }, 0, stored);
    return { h, log, tick: () => { while (queue.length) queue.shift()!(); } };
  }

  it('l’article rouvert reprend la sienne : rien n’est écrit', () => {
    const t = restarted(1);
    t.h.sync(none); t.tick();
    t.h.sync({ ...none, article: true }); t.tick();
    t.h.release(); t.tick();
    expect(t.log).toEqual([]);
    expect(t.h.onPop(undefined)).toBe(true);
    expect(t.log).toEqual(['ferme:article']);
  });

  it('rien n’est rendu tant que le démarrage n’est pas réglé, puis tout l’est d’un coup', () => {
    const t = restarted(3);
    t.h.sync(none); t.tick();
    expect(t.log).toEqual([]);
    t.h.sync({ ...none, article: true });
    t.h.release(); t.tick();
    expect(t.log).toEqual(['go:-2']);
    expect(t.h.onPop(1)).toBe(false);
    expect(t.log).toEqual(['go:-2']);
  });

  it('plus de couches ouvertes que d’entrées trouvées : la différence seule est poussée', () => {
    const t = restarted(1);
    t.h.sync({ ...none, article: true, prefs: true }); t.tick();
    expect(t.log).toEqual(['push:2']);
  });

  it('sans entrée trouvée, `release` ne fait rien et une surface fermée est rendue aussitôt', () => {
    const t = restarted(0);
    t.h.release(); t.tick();
    const sheet = t.h.openOverlay(() => {}); t.tick();
    t.h.closeOverlay(sheet); t.tick();
    expect(t.log).toEqual(['push:1', 'go:-1']);
  });

  it('retour avant la fin du démarrage : rien à fermer, et `release` ne recule pas une seconde fois', () => {
    const t = restarted(1);
    t.h.sync(none); t.tick();
    expect(t.h.onPop(undefined)).toBe(false);
    t.h.release(); t.tick();
    expect(t.log).toEqual([]);
  });

  it('gardées pour l’article qui va revenir : le fermer puis le rouvrir n’écrit rien', () => {
    const t = restarted(0);
    t.h.sync({ ...none, article: true }); t.tick();
    t.log.length = 0;
    t.h.hold();
    t.h.sync(none); t.tick();
    t.h.sync({ ...none, article: true }); t.tick();
    t.h.release(); t.tick();
    expect(t.log).toEqual([]);
  });

  it('`hold` sans entrée ne retient rien : une surface fermée ensuite rend la sienne', () => {
    const t = restarted(0);
    t.h.hold();
    const sheet = t.h.openOverlay(() => {}); t.tick();
    t.h.closeOverlay(sheet); t.tick();
    expect(t.log).toEqual(['push:1', 'go:-1']);
  });

  it('`lastPop` distingue le retour de l’app, celui qui ferme une couche et celui qui quitte la dernière entrée', () => {
    const t = restarted(1);
    t.h.sync({ ...none, article: true }); t.tick();
    const sheet = t.h.openOverlay(() => {}); t.tick();
    t.h.release();
    t.h.closeOverlay(sheet); t.tick();
    t.h.onPop(1);
    expect(t.h.lastPop).toBe('app');
    t.h.onPop(undefined);
    expect(t.h.lastPop).toBe('layer');

    const waiting = restarted(2);
    waiting.h.onPop(1);
    expect(waiting.h.lastPop).toBe('none');
    waiting.h.onPop(undefined);
    expect(waiting.h.lastPop).toBe('out');
  });
});

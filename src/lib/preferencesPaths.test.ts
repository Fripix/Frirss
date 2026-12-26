import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const LOCALES = ['fr', 'en', 'de', 'es', 'it', 'nl', 'pl', 'pt', 'uk', 'zh'];

type Strings = {
  articleList: { randomEmptyHint: string; displayMode: string };
  emptyState: { serverRefusedHint: string };
  login: { errorSsoLinkRequired: string };
  servers: { label: string };
  sidebar: { feedLayoutThisFeed: string; layoutDesktop: string; layoutMobile: string };
  preferences: {
    title: string;
    sections: Record<string, string>;
    navShort: Record<string, string>;
    reading: { random: string };
    layout: { title: string };
    toolbars: { items: { layout: string } };
  };
};

const load = (locale: string): Strings =>
  JSON.parse(readFileSync(resolve(__dirname, `../locales/${locale}.json`), 'utf8')) as Strings;

/** Toutes les chaînes d'une langue, avec leur clé. */
function strings(tree: unknown, prefix = ''): Array<[string, string]> {
  return Object.entries(tree as Record<string, unknown>).flatMap(([k, v]): Array<[string, string]> =>
    typeof v === 'string' ? [[prefix + k, v]] : v && typeof v === 'object' ? strings(v, `${prefix}${k}.`) : []);
}

/** Ce qui suit « Préférences › » (ou « → ») : le chemin cité, tel qu'écrit.
 *  Pas « FreshRSS › Einstellungen › Profil » : les réglages de FreshRSS. */
function citedPath(text: string, title: string): string | null {
  const m = new RegExp(`(?<!›\\s)${title}\\s*[›→]\\s*(.+)$`, 's').exec(text);
  return m ? m[1] : null;
}

/** Le niveau `name` ouvre ce qui reste du chemin, et rien ne le prolonge. */
const startsWithLevel = (rest: string, name: string) =>
  rest.startsWith(name) && !/^[\p{L}\p{N}]/u.test(rest.slice(name.length));

/**
 * Trois messages envoyaient vers des onglets qui n'existent pas ou plus :
 * « Préférences › Général » (tirage aléatoire vide, adresse déjà prise au
 * premier SSO) et « Préférences › Serveurs », qui est un sous-titre de Flux.
 */
describe('chemins « Préférences › … » cités par les messages', () => {
  it.each(LOCALES)('%s : le premier niveau cité est une section des Préférences', (locale) => {
    const s = load(locale);
    const cited = strings(s).flatMap(([key, text]) => {
      const rest = citedPath(text, s.preferences.title);
      return rest === null ? [] : [[key, rest] as const];
    });
    // Sans quoi un titre renommé rendrait le test muet.
    expect(cited.length).toBeGreaterThanOrEqual(7);
    const wrong = cited.filter(([, rest]) => !Object.values(s.preferences.sections).some((name) => startsWithLevel(rest, name)));
    expect(wrong).toEqual([]);
  });

  it.each(LOCALES)('%s : chaque message mène au bon endroit, sous son nom exact', (locale) => {
    const s = load(locale);
    const { title, sections, reading } = s.preferences;
    expect(s.articleList.randomEmptyHint).toContain(`${title} › ${sections.reading} › ${reading.random}`);
    expect(s.login.errorSsoLinkRequired).toContain(`${title} › ${sections.account}`);
    expect(s.emptyState.serverRefusedHint).toContain(`${title} › ${sections.feeds} › ${s.servers.label}`);
  });
});

/**
 * En chinois, la section « Mise en page » et sa sous-partie « Icônes d'action »
 * portaient le même nom, alors que la section contient aussi les barres et la
 * colonne de lecture.
 */
describe('nom de la section « Mise en page »', () => {
  it.each(LOCALES)('%s : ne reprend le nom d’aucune de ses sous-parties, ni celui d’une autre section', (locale) => {
    const { sections, navShort, layout } = load(locale).preferences;
    expect([...Object.values(navShort), layout.title]).not.toContain(sections.layout);
    expect(Object.values(sections).filter((name) => name === sections.layout)).toHaveLength(1);
  });

  it('zh : ni celui de la disposition de la liste, seule ou par flux, ni de la vue d’ordinateur ou de téléphone', () => {
    const s = load('zh');
    const taken = [s.preferences.toolbars.items.layout.split(' (')[0], s.sidebar.feedLayoutThisFeed, s.sidebar.layoutDesktop, s.sidebar.layoutMobile, s.articleList.displayMode];
    expect(taken).not.toContain(s.preferences.sections.layout);
  });
});

/**
 * L'allemand vouvoie partout. `ai.instructions.fixedBody` cite une phrase
 * adressée à l'IA, pas au lecteur : elle tutoie, et c'est voulu.
 */
describe('allemand : vouvoiement', () => {
  it('aucun texte ne tutoie le lecteur', () => {
    const familiar = strings(load('de'))
      .filter(([key]) => key !== 'ai.instructions.fixedBody')
      .filter(([, text]) => /\b(du|dich|dir|dein(e[mnrs]?)?)\b/i.test(text) || /\b(Wende|Melde|Gib|Öffne|Wähle|Prüfe|Klicke) /.test(text));
    expect(familiar).toEqual([]);
  });
});

import { create } from 'zustand';
import { useUiStore } from './uiStore';
import { useAuthStore } from './authStore';
import { contrastRatio, readableTextOn, readableOn, badgeInkOn, veiledInkOn, inactiveIconOn, isHighContrast, LIGHT_INK } from '../lib/readableText';
import type { Theme, LabelColor } from '../types';
import { writeLocal } from '../lib/localStore';

export const DEFAULT_THEME_NAME = 'FriRSS Default';
export const NIGHT_THEME_NAME = 'FriRSS Night';
export const PAPER_THEME_NAME = 'FriRSS Paper';
export const CONTRAST_THEME_NAME = 'FriRSS High Contrast';
export const DESK_THEME_NAME = 'FriRSS Desk';
export const RISO_THEME_NAME = 'FriRSS Riso';

const defaultTheme: Theme = {
  name: DEFAULT_THEME_NAME,
  colors: {
    'sidebar-bg': '#201f1b',
    'sidebar-header-from': '#4cd4a1',
    'sidebar-header-to': '#38b888',
    'sidebar-text': '#6d6f6c',
    'sidebar-text-active': '#e0e0dc',
    'sidebar-category-text': '#555753',
    'sidebar-divider': 'rgba(255, 255, 255, 0.06)',
    'topbar-bg': '#201f1b',
    'topbar-text': '#6d6f6c',
    'topbar-text-active': '#4cd4a1',
    'topbar-track': '#2d2c29',
    'topbar-seg-active': '#363532',
    'accent': '#4cd4a1',
    'accent-dark': '#38b888',
    'panel-bg': '#ffffff',
    'panel-border': '#e8e8ec',
    'panel-header-bg': '#fafafa',
    'list-hover': '#e9f8f2',
    'list-active': '#f0f0f0',
    'list-selected': '#def7ee',
    'list-source': '#4cd4a1',
    'list-title': '#2c2d35',
    'list-title-read': '#8b8d9a',
    'list-summary': '#8b8d9a',
    'list-time': '#b0b2c0',
    'reading-title': '#2c2d35',
    'reading-text': '#4a4b58',
    'reading-meta': '#8b8d9a',
    'reading-link': '#4cd4a1',
    'star-color': '#f5c542',
    'readlater-color': '#8b5cf6',
    'danger': '#ef4444',
    'danger-light': '#fef2f2',
    'code-bg': '#f5f5f8',
    'scrollbar': '#d0d1da',
    'scrollbar-hover': '#b0b2c0',
    'ai-bg': '#e6f7ef',
    'ai-border': '#a9e0cb',
  },
  fontSizes: {
    'sidebar-feed': '14',
    'sidebar-category': '11',
    'list-title': '14',
    'list-summary': '12',
    'list-source': '10',
    'reading-title': '24',
    'reading-body': '14',
  },
};

// Colors whose shipped default changed: a value still equal to the old
// default is bumped to the new one. Idempotent and applied on every load
// (localStorage + backend hydration), so a persisted theme picks up the
// new default while genuine user customizations (any other value) are kept.
/**
 * Anciennes valeurs par défaut d'une couleur → sa valeur actuelle.
 *
 * Le premier terme est une LISTE : une couleur peut avoir eu plusieurs
 * défauts successifs, et toutes doivent mener à la valeur du jour, sinon la
 * moitié des installations reste sur une teinte abandonnée selon la version
 * d'où elle vient. Une valeur que l'utilisateur a réellement choisie ne
 * correspond à aucune et n'est jamais touchée.
 */
const COLOR_DEFAULT_MIGRATIONS: Record<string, [string[], string]> = {
  'list-hover': [['#f5f5f8'], '#e9f8f2'],
  'readlater-color': [['#a78bfa'], '#8b5cf6'],
  // Parenthèse des panneaux tièdes, ouverte puis refermée : le blanc cassé
  // avait été choisi pour s'accorder au noir chaud de la barre latérale, mais
  // à l'usage il se lit comme un voile de couleur sur les articles. La surface
  // de lecture redevient blanche ; la chaleur reste où elle a un sens, dans
  // « Paper ».
  'panel-bg': [['#faf9f6'], '#ffffff'],
  'panel-header-bg': [['#f2f0e9'], '#fafafa'],
  'panel-border': [['#e6e3da'], '#e8e8ec'],
  // `--list-active` peint les pistes qui groupent les icônes de l'en-tête.
  // #f0f0f5 tirait au lilas, #eeebe2 au beige : les deux se voyaient. Gris
  // franc, qui ne penche d'aucun côté.
  'list-active': [['#f0f0f5', '#eeebe2'], '#f0f0f0'],
  // Première teinte du panneau « Résumé IA » (15-22 octobre 2026), trop pâle
  // pour distinguer le résumé de l'article : un cran plus marquée.
  'ai-bg': [['#eefaf5'], '#e6f7ef'],
  'ai-border': [['#bfe9d8'], '#a9e0cb'],
};

/** « FriRSS Night » pour lui-même et pour ses variantes (« FriRSS Night 2 », voir `freeVariantName`). */
function shippedOrigin(name: string | undefined): Theme | undefined {
  return SHIPPED_THEMES.find((t) => t.name === name || t.name === name?.replace(/ \d+$/, ''));
}

/** Le thème de `list` qui partage le plus de couleurs et de tailles ; à égalité, le premier. */
function closestTheme(theme: Pick<Theme, 'colors'> & Partial<Theme>, list: readonly Theme[]): Theme | undefined {
  const shared = (t: Theme) => Object.keys(t.colors).filter((k) => t.colors[k] === theme.colors[k]).length
    + Object.keys(t.fontSizes ?? {}).filter((k) => String(t.fontSizes[k]) === String(theme.fontSizes?.[k])).length;
  let best: { theme: Theme; score: number } | undefined;
  for (const t of list) {
    const score = shared(t);
    if (!best || score > best.score) best = { theme: t, score };
  }
  return best?.theme;
}

/**
 * La couleur actuelle du thème livré dont celui-ci vient n'est pas un ancien
 * défaut, même si elle en a la valeur. Le violet « À lire plus tard » de
 * « Night » est l'ancien violet du thème par défaut : il s'assombrissait à
 * chaque ouverture. Ce thème se reconnaît à son nom (`name`), sinon à ses couleurs.
 */
function migrateColors(colors: Record<string, string>, name?: string): Record<string, string> {
  const own = (shippedOrigin(name) ?? closestTheme({ colors }, SHIPPED_THEMES))?.colors;
  const out = { ...colors };
  for (const key in COLOR_DEFAULT_MIGRATIONS) {
    const [oldValues, newVal] = COLOR_DEFAULT_MIGRATIONS[key];
    if (oldValues.includes(out[key]) && out[key] !== own?.[key]) out[key] = newVal;
  }
  return out;
}

/**
 * Les deux couleurs du panneau « Résumé IA » sont arrivées après coup. Un
 * thème enregistré avant elles ne les porte pas, et la fusion avec le thème
 * par défaut lui donnerait sa teinte CLAIRE — une plaque pâle au milieu d'un
 * thème sombre.
 *
 * - Thème LIVRÉ (nom d'un préréglage) : les valeurs du préréglage, choisies à
 *   la main. Les dériver donnerait deux aspects pour un même thème, et
 *   « modifié » affiché sur des couleurs que personne n'a touchées (la
 *   référence de réinitialisation, elle, porte les valeurs du préréglage).
 * - Thème PERSONNEL : dérivées du thème lui-même, un voile de son accent sur
 *   son fond de panneau (14 % pour le fond, 38 % pour la bordure).
 *
 * Une valeur présente, choisie ou non, n'est jamais remplacée.
 */
export function withAiColors(colors: Record<string, string> | undefined, name?: string): Record<string, string> {
  const c = { ...(colors ?? {}) };
  if (c['ai-bg'] && c['ai-border']) return c;
  const shipped = name ? SHIPPED_THEMES.find((t) => t.name === name) : undefined;
  if (shipped) {
    if (!c['ai-bg']) c['ai-bg'] = shipped.colors['ai-bg'];
    if (!c['ai-border']) c['ai-border'] = shipped.colors['ai-border'];
    return c;
  }
  const hex = (v: string | undefined, fallback: string) => (v && /^#[0-9a-f]{6}$/i.test(v) ? v : fallback);
  const accent = hex(c['accent'], defaultTheme.colors['accent']);
  const panel = hex(c['panel-bg'], defaultTheme.colors['panel-bg']);
  const mix = (t: number) => '#' + [1, 3, 5].map((i) => {
    const a = parseInt(accent.slice(i, i + 2), 16);
    const p = parseInt(panel.slice(i, i + 2), 16);
    return Math.round(p + (a - p) * t).toString(16).padStart(2, '0');
  }).join('');
  if (!c['ai-bg']) c['ai-bg'] = mix(0.14);
  if (!c['ai-border']) c['ai-border'] = mix(0.38);
  return c;
}

/* ── Thèmes livrés ──────────────────────────────────────────────────────
 * Le moteur de thèmes était complet — 36 couleurs (38 depuis le panneau
 * « Résumé IA »), enregistrement, export CSS,
 * import, partage par lien — mais ne livrait qu'un seul thème. Quelqu'un qui
 * voulait lire au lit devait régler 36 valeurs à la main.
 *
 * Les préréglages sont de simples thèmes enregistrés : `ensureShippedThemes()`
 * garantit leur présence dans la liste, exactement comme le thème par défaut
 * l'était déjà, et « Charger » les applique sans machinerie nouvelle.
 *
 * Chacun définit toutes les couleurs (38). Un test (`themePresets.test.ts`) échoue si
 * l'un en oublie une : une clé manquante laisserait sur `:root` la valeur du
 * thème précédent, ce qui donne une interface à moitié sombre.
 */
function preset(name: string, colors: Record<string, string>): Theme {
  return { name, colors, fontSizes: { ...defaultTheme.fontSizes } };
}

const nightTheme = preset(NIGHT_THEME_NAME, {
  // La barre latérale descend SOUS les panneaux. En thème clair la hiérarchie
  // va du sombre vers le clair ; en thème sombre elle doit rester du sombre
  // vers le moins sombre, sinon la barre latérale a l'air de flotter.
  'sidebar-bg': '#151410',
  'sidebar-header-from': '#38b888',
  'sidebar-header-to': '#2a8f6c',
  'sidebar-text': '#8a887e',
  'sidebar-text-active': '#ecebe4',
  'sidebar-category-text': '#6d6b61',
  'sidebar-divider': 'rgba(255, 255, 255, 0.07)',
  'topbar-bg': '#151410',
  'topbar-text': '#8a887e',
  'topbar-text-active': '#4cd4a1',
  'topbar-track': '#23221d',
  'topbar-seg-active': '#2e2d26',
  'accent': '#4cd4a1',
  'accent-dark': '#38b888',
  'panel-bg': '#201f1b',
  'panel-border': '#34322b',
  'panel-header-bg': '#26251f',
  'list-hover': '#26332d',
  'list-active': '#2b2a24',
  'list-selected': '#1e3830',
  'list-source': '#4cd4a1',
  'list-title': '#e8e6df',
  'list-title-read': '#86847b',
  'list-summary': '#9a988e',
  'list-time': '#74726a',
  'reading-title': '#f0eee7',
  'reading-text': '#cbc8bd',
  'reading-meta': '#97948a',
  'reading-link': '#4cd4a1',
  'star-color': '#f5c542',
  'readlater-color': '#a78bfa',
  'danger': '#f87171',
  'danger-light': '#3a1f1f',
  'code-bg': '#1a1915',
  'scrollbar': '#3d3b33',
  'scrollbar-hover': '#555248',
  'ai-bg': '#243128',
  'ai-border': '#2f5444',
});

const paperTheme = preset(PAPER_THEME_NAME, {
  // Papier tiède pour la lecture longue — et sépia JUSQU'AU BOUT. La première
  // version gardait la barre latérale neutre, le dégradé d'en-tête menthe et
  // des survols verdis : une page de livre surmontée d'un bandeau vert vif, ce
  // qui ne voulait rien dire. Le vert de la marque appartient au thème par
  // défaut et à « Night » ; ici l'accent est une encre sienna, la barre
  // latérale un cuir sombre, et le bandeau va du tan au brun.
  'sidebar-bg': '#383024',
  'sidebar-header-from': '#a8763f',
  'sidebar-header-to': '#7d5427',
  'sidebar-text': '#97897a',
  'sidebar-text-active': '#f2ece0',
  'sidebar-category-text': '#7a6d5c',
  'sidebar-divider': 'rgba(255, 255, 255, 0.09)',
  'topbar-bg': '#383024',
  'topbar-text': '#97897a',
  'topbar-text-active': '#d2a061',
  'topbar-track': '#453c2e',
  'topbar-seg-active': '#524738',
  'accent': '#8a5a2b',
  'accent-dark': '#6d4520',
  'panel-bg': '#f6f1e4',
  'panel-border': '#e0d7c0',
  'panel-header-bg': '#efe8d6',
  'list-hover': '#efe6d2',
  'list-active': '#eae2ce',
  'list-selected': '#e8dcc0',
  'list-source': '#8a5a2b',
  'list-title': '#2e2a20',
  'list-title-read': '#8d8674',
  'list-summary': '#7d7663',
  'list-time': '#a39b86',
  'reading-title': '#2e2a20',
  'reading-text': '#4a4437',
  'reading-meta': '#857d69',
  'reading-link': '#6d4520',
  'star-color': '#b8860b',
  // Indigo éteint : il faut qu'il se distingue de l'ambre des favoris et du
  // sienna de l'accent, et c'est la seule note froide que la page supporte.
  'readlater-color': '#5f5b9c',
  'danger': '#b3382c',
  'danger-light': '#f7e6e3',
  'code-bg': '#ece5d3',
  'scrollbar': '#cfc6ae',
  'scrollbar-hover': '#b3a98e',
  'ai-bg': '#ede4d2',
  'ai-border': '#d6c3a6',
});

const contrastTheme = preset(CONTRAST_THEME_NAME, {
  // Noir et blanc francs, accent assombri jusqu'à porter du texte blanc.
  'sidebar-bg': '#000000',
  'sidebar-header-from': '#067a52',
  'sidebar-header-to': '#04593c',
  'sidebar-text': '#c9c9c9',
  'sidebar-text-active': '#ffffff',
  'sidebar-category-text': '#a8a8a8',
  'sidebar-divider': 'rgba(255, 255, 255, 0.25)',
  'topbar-bg': '#000000',
  'topbar-text': '#c9c9c9',
  'topbar-text-active': '#4cd4a1',
  'topbar-track': '#1a1a1a',
  'topbar-seg-active': '#2e2e2e',
  'accent': '#067a52',
  'accent-dark': '#04593c',
  'panel-bg': '#ffffff',
  'panel-border': '#767676',
  'panel-header-bg': '#f0f0f0',
  'list-hover': '#dff0e8',
  'list-active': '#e6e6e6',
  'list-selected': '#c9e8da',
  'list-source': '#067a52',
  'list-title': '#000000',
  'list-title-read': '#3d3d3d',
  'list-summary': '#333333',
  'list-time': '#4a4a4a',
  'reading-title': '#000000',
  'reading-text': '#1a1a1a',
  'reading-meta': '#3d3d3d',
  'reading-link': '#045c3d',
  'star-color': '#8a6100',
  'readlater-color': '#5b21b6',
  'danger': '#b91c1c',
  'danger-light': '#fee2e2',
  'code-bg': '#f0f0f0',
  'scrollbar': '#767676',
  'scrollbar-hover': '#4a4a4a',
  'ai-bg': '#e6f2ee',
  'ai-border': '#067a52',
});

/* ── Thème commandé ─────────────────────────────────────────────────────
 * Parti d'une image de référence donnée par l'utilisateur, pas d'une idée.
 *
 * Recette, pour la prochaine fois : la première couleur devient l'accent et
 * ouvre le dégradé d'en-tête, la seconde ferme ce dégradé **et** prend les
 * liens, pour qu'elle ait un rôle et pas seulement une présence. Demander
 * aussi la variante voulue, claire ou sombre.
 *
 * Ce qui a été essayé et écarté (Lagoon, Neon, Circuit, en sombre puis en
 * clair) : une palette bâtie autour de deux couleurs vives donne un écran qui
 * fatigue vite, et sur fond clair la couleur doit être tellement assombrie
 * pour rester lisible qu'il n'en reste plus grand-chose. Ce qui marche ici est
 * un fond franc — blanc ou noir — et une seule couleur qui ponctue.
 */

const deskTheme = preset(DESK_THEME_NAME, {
  // D'après la photo de bureau : noir profond, halo vert lime au sol, et la
  // lampe qui pose une chaleur ambrée. C'est cette chaleur qui distingue ce
  // thème du suivant — elle va aux favoris, le seul endroit où une seconde
  // couleur chaude a un sens.
  'sidebar-bg': '#0a0d08',
  'sidebar-header-from': '#a6e22e',
  'sidebar-header-to': '#6b9e18',
  'sidebar-text': '#7c8472',
  'sidebar-text-active': '#e7ecdf',
  'sidebar-category-text': '#616858',
  'sidebar-divider': 'rgba(255, 255, 255, 0.07)',
  'topbar-bg': '#0a0d08',
  'topbar-text': '#7c8472',
  'topbar-text-active': '#a6e22e',
  'topbar-track': '#141810',
  'topbar-seg-active': '#1d2317',
  'accent': '#a6e22e',
  'accent-dark': '#7fb418',
  'panel-bg': '#11150d',
  'panel-border': '#232a1c',
  'panel-header-bg': '#161b11',
  'list-hover': '#1c2513',
  'list-active': '#1e2418',
  'list-selected': '#253312',
  'list-source': '#a6e22e',
  'list-title': '#e4e9dc',
  'list-title-read': '#7c8472',
  'list-summary': '#929a86',
  'list-time': '#6a7261',
  'reading-title': '#eff3e8',
  'reading-text': '#c6ccb9',
  'reading-meta': '#8d9581',
  'reading-link': '#a6e22e',
  'star-color': '#e8a33d',
  'readlater-color': '#b08cf0',
  'danger': '#ef6b5e',
  'danger-light': '#331a17',
  'code-bg': '#0d1109',
  'scrollbar': '#2c3423',
  'scrollbar-hover': '#414c33',
  'ai-bg': '#1e2710',
  'ai-border': '#3d5218',
});


/* ── Riso ───────────────────────────────────────────────────────────────
 * Un matériau, comme « Paper » : l'impression risographe. Du papier blanc et
 * UNE encre fluo — le rose vif est la couleur signature du procédé.
 *
 * C'est ce qui résout la contrainte des thèmes clairs : le fond doit rester
 * blanc (le teinter a été essayé deux fois et rejeté), donc le blanc doit
 * être le sujet plutôt qu'un pis-aller. Ici c'est le papier.
 *
 * Le rose descend en trois profondeurs — l'encre pleine dans le bandeau, une
 * version assombrie pour l'accent qui porte du texte sur le blanc, et le même
 * rose poussé au presque-noir pour l'encre des titres. Toute la page
 * appartient donc à une famille sans qu'aucune surface soit teintée : le rose
 * ne touche que des états transitoires, survol et sélection.
 *
 * Ce qui le sépare de « Neon », retiré : là il y avait deux couleurs saturées
 * sur fond sombre, qui se disputaient l'écran. Ici, un fond franc et une seule
 * encre.
 */
const risoTheme = preset(RISO_THEME_NAME, {
  'sidebar-bg': '#25101d',
  'sidebar-header-from': '#ff48b0',
  'sidebar-header-to': '#c2186f',
  'sidebar-text': '#95848d',
  'sidebar-text-active': '#f4e9f0',
  'sidebar-category-text': '#75656e',
  'sidebar-divider': 'rgba(255, 255, 255, 0.09)',
  'topbar-bg': '#25101d',
  'topbar-text': '#95848d',
  'topbar-text-active': '#ff77c2',
  'topbar-track': '#331825',
  'topbar-seg-active': '#40202f',
  'accent': '#c2186f',
  'accent-dark': '#961255',
  // Surfaces neutres : le blanc est le papier, pas un pis-aller.
  'panel-bg': '#ffffff',
  'panel-border': '#e8e8ec',
  'panel-header-bg': '#fafafa',
  'list-active': '#f0f0f0',
  'code-bg': '#f5f5f7',
  // L'encre ne touche que des états transitoires.
  'list-hover': '#fdeaf4',
  'list-selected': '#fbd9ec',
  'list-source': '#c2186f',
  'list-title': '#26101d',
  'list-title-read': '#8f8288',
  'list-summary': '#6e626a',
  'list-time': '#a1959c',
  'reading-title': '#26101d',
  'reading-text': '#443a41',
  'reading-meta': '#7d717a',
  'reading-link': '#961255',
  'star-color': '#c08a1e',
  'readlater-color': '#5b52b8',
  'danger': '#b3382c',
  'danger-light': '#fbeae8',
  'scrollbar': '#d8ccd3',
  'scrollbar-hover': '#b6a6af',
  'ai-bg': '#f9e8f1',
  'ai-border': '#ebb5d1',
});

export const SHIPPED_THEMES: Theme[] = [
  defaultTheme, risoTheme, paperTheme, contrastTheme, nightTheme, deskTheme,
];

/**
 * Préréglages livrés puis retirés.
 *
 * `ensureShippedThemes()` les ajoutait tout seul : personne ne les a choisis,
 * et les laisser dans la liste encombrerait la galerie de thèmes que
 * l'utilisateur n'a pas demandés et ne peut pas distinguer des siens. Ils sont
 * donc retirés au chargement, pas seulement absents des nouvelles listes.
 */
const RETIRED_THEME_NAMES = [
  // Inventés sans être demandés.
  'FriRSS Midnight', 'FriRSS Ember', 'FriRSS Nordic',
  // Son idée était une baisse de contraste — un concept qu'on ne VOIT pas. À
  // l'écran il ne restait que charbon + ambre, la combinaison la plus banale
  // qui soit. Un thème se juge en le regardant.
  'FriRSS Lowlight',
  // Le principe — un matériau — était bon, la couleur non, et il était sombre
  // là où un thème clair est préféré. Repris en « Porcelain ».
  'FriRSS Velvet',
  // Bon principe, mauvaise couleur — repris en « Riso ».
  'FriRSS Porcelain',
  // Commandés, essayés en sombre puis en clair, et écartés à l'usage. Les deux
  // variantes partent : ce qui ne convainc pas encombre la galerie.
  'FriRSS Lagoon', 'FriRSS Lagoon Light',
  'FriRSS Neon', 'FriRSS Neon Light',
  'FriRSS Circuit', 'FriRSS Circuit Light',
];

/**
 * Garantit la présence des thèmes livrés, en tête, sans doublon et **à jour**.
 *
 * Un préréglage suit le CODE, il n'est pas figé à la première version reçue.
 * L'inverse était le comportement d'origine et s'est retourné contre nous :
 * les quatre thèmes commandés ont été repassés en clair, et personne ne l'a
 * jamais vu — la copie enregistrée l'emportait, sans aucun moyen de s'en
 * sortir depuis l'interface. Un correctif de préréglage doit atteindre tout le
 * monde.
 *
 * Sans risque pour les personnalisations : régler une couleur modifie le thème
 * **actif** (`frirss_theme`), pas l'entrée enregistrée, et « Enregistrer » sous
 * un nom livré garde les réglages sous un nom libre (`saveCurrentTheme`).
 *
 * Un préréglage supprimé revient au chargement suivant — c'était déjà le
 * comportement du thème par défaut, et une liste amputée casserait le choix
 * « suivre le système ».
 */
export function ensureShippedThemes(list: Theme[] | null | undefined): Theme[] {
  const existing = Array.isArray(list)
    ? list
        .filter((t): t is Theme => !!t && typeof t.name === 'string' && !!t.colors)
        // Les thèmes ENREGISTRÉS passent par les mêmes migrations de défauts
        // que le thème actif. Sans cela, démarrer donnait les panneaux tièdes
        // (le thème actif est migré au chargement) alors que recharger
        // « FriRSS Default » depuis la liste ramenait le blanc froid : la même
        // interface changeait d'aspect selon le chemin emprunté. Une valeur
        // que l'utilisateur a réellement choisie n'est jamais touchée — les
        // migrations ne remplacent qu'un ancien défaut exact.
        .filter((t) => !RETIRED_THEME_NAMES.includes(t.name))
        // Sans couleurs mises de côté : la 1.12.0 les enregistrait avec le thème, et
        // « suivre le système » ramenait une couleur abandonnée depuis longtemps.
        .map((t) => ({ ...withoutAside(t), colors: migrateColors(withAiColors(t.colors, t.name), t.name) }))
    : [];
  const shipped = SHIPPED_THEMES.map(
    (s) => ({ ...s, colors: { ...s.colors }, fontSizes: { ...s.fontSizes } })
  );
  const rest = existing.filter((t) => !SHIPPED_THEMES.some((s) => s.name === t.name));
  return [...shipped, ...rest];
}

const shippedTheme = (name: string | undefined): Theme | undefined => SHIPPED_THEMES.find((t) => t.name === name);

/** Mêmes couleurs et mêmes tailles, quel que soit le nom. */
export function sameLook(a: Theme, b: Theme): boolean {
  return Object.keys(defaultTheme.colors).every((k) => a.colors[k] === b.colors[k])
    && Object.keys(defaultTheme.fontSizes).every((k) => String(a.fontSizes?.[k]) === String(b.fontSizes?.[k]));
}

/** Sans les couleurs mises de côté pour l'autre mode : elles ne sont pas de ce thème. */
export function withoutAside({ aside: _aside, ...theme }: Theme): Theme {
  return theme;
}

/** Un thème chargé à la main garde celles du thème affiché, sauf si c'est lui qu'elles concernent. */
function keepAside(next: Theme, { aside }: Theme): Theme {
  return aside && aside.name !== next.name ? { ...next, aside } : next;
}

/** « FriRSS Night » → « FriRSS Night 2 », ou le premier numéro libre. */
function freeVariantName(name: string, list: Theme[], same?: Theme): string {
  let n = 2;
  // `same` : ce thème porte peut-être déjà ce numéro (fichier importé deux fois).
  while (list.some((t) => t.name === `${name} ${n}` && !(same && sameLook(t, same)))) n++;
  return `${name} ${n}`;
}

/** Les thèmes d'un état : ce qui est affiché, la liste, et les deux choix du système. */
type ThemeChoice = Pick<ThemeState, 'theme' | 'savedThemes' | 'followSystem' | 'lightThemeName' | 'darkThemeName'>;

/**
 * Le thème affiché prend le nom de sa variante. « Suivre le système » le suit
 * s'il visait l'ancien nom : il remettrait sinon le thème livré à la première
 * bascule, ou au simple retour au premier plan.
 */
function renameActive(s: ThemeChoice, to: string): Partial<ThemeChoice> {
  const from = s.theme.name;
  const target = (name: string) => (s.followSystem && name === from ? to : name);
  return { theme: { ...s.theme, name: to }, lightThemeName: target(s.lightThemeName), darkThemeName: target(s.darkThemeName) };
}

/**
 * « Suivre le système » allumé, le thème chargé ou enregistré à la main devient
 * celui du mode en cours, clair ou sombre. Le choix restait sur l'ancien, et le
 * premier retour sur l'onglet défaisait le geste sans un mot.
 */
function chooseForMode(followSystem: boolean, name: string): Partial<ThemeChoice> {
  if (!followSystem) return {};
  return systemPrefersDark() ? { darkThemeName: name } : { lightThemeName: name };
}

/**
 * Enregistrer remplacerait-il un AUTRE thème que celui qu'on a chargé ? Le nom
 * d'un thème livré n'est jamais remplacé (`saveCurrentTheme`).
 */
export function replacesAnother({ theme, baseTheme, savedThemes }: Pick<ThemeState, 'theme' | 'baseTheme' | 'savedThemes'>): boolean {
  const name = theme.name.trim();
  const there = savedThemes.find((t) => t.name === name);
  if (!there || shippedTheme(name) || sameLook(there, theme)) return false;
  // Un import peut porter le nom d'un thème enregistré sans en venir.
  return baseTheme.name !== name || !sameLook(baseTheme, there);
}

/**
 * Quel thème le système réclame-t-il ? `null` = ne rien changer.
 *
 * Le thème visé n'existe plus dans la liste (supprimé sur un autre appareil,
 * ou par une version qui ne ramenait pas le choix) : même repli que
 * `deleteSavedTheme`, le thème livré dont il vient, sinon celui du mode.
 * Renvoyer `null` laissait le thème de nuit affiché le jour, sans fin.
 */
export function pickAutoTheme(
  followSystem: boolean,
  prefersDark: boolean,
  lightThemeName: string,
  darkThemeName: string,
  savedThemes: Theme[]
): Theme | null {
  if (!followSystem) return null;
  const wanted = prefersDark ? darkThemeName : lightThemeName;
  return savedThemes.find((t) => t.name === wanted)
    ?? shippedOrigin(wanted)
    ?? shippedTheme(prefersDark ? NIGHT_THEME_NAME : DEFAULT_THEME_NAME)
    ?? null;
}

function resolveSchemeName(stored: string | null, fallback: string): string {
  if (!stored || RETIRED_THEME_NAMES.includes(stored)) return fallback;
  return stored;
}

export function systemPrefersDark(): boolean {
  try {
    if (typeof matchMedia !== 'function') return false;
    return matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

function loadTheme(): Theme {
  try {
    const saved = localStorage.getItem('frirss_theme');
    if (saved) {
      const parsed = JSON.parse(saved) as Partial<Theme>;
      return {
        ...defaultTheme,
        ...parsed,
        colors: migrateColors({ ...defaultTheme.colors, ...withAiColors(parsed.colors, parsed.name) }, parsed.name),
        fontSizes: { ...defaultTheme.fontSizes, ...parsed.fontSizes },
      };
    }
  } catch { /* ignore */ }
  return { ...defaultTheme };
}

function loadSavedThemes(): Theme[] {
  try {
    const saved = localStorage.getItem('frirss_savedThemes');
    return ensureShippedThemes(saved ? JSON.parse(saved) : []);
  } catch {
    return ensureShippedThemes([]);
  }
}

function writeThemeChoice(s: Partial<ThemeChoice>): void {
  if (s.theme) writeLocal('frirss_theme', JSON.stringify(s.theme));
  if (s.savedThemes) writeLocal('frirss_savedThemes', JSON.stringify(s.savedThemes));
  if (s.lightThemeName) writeLocal('frirss_lightThemeName', s.lightThemeName);
  if (s.darkThemeName) writeLocal('frirss_darkThemeName', s.darkThemeName);
}

/**
 * Resolve the "base" theme — the saved snapshot that the current theme derives from.
 * Used as the reference for reset operations (reset = revert to base, not to hardcoded default).
 */
function resolveBaseTheme(theme: Theme, savedThemes: Theme[]): Theme {
  const match = savedThemes.find((t) => t.name === theme.name);
  // Un nom tapé, pas encore enregistré : le plus proche est celui dont il vient.
  return JSON.parse(JSON.stringify(match ?? closestTheme(theme, savedThemes) ?? defaultTheme)); // deep clone
}

/**
 * Label colors — stored separately from the theme (label-specific, not theme-specific).
 * Structure: { [labelId]: { color: '#hex', inherit: true } }
 * `inherit` means children of this label inherit the parent color unless overridden.
 */
function loadLabelColors(): Record<string, LabelColor> {
  try {
    const saved = localStorage.getItem('frirss_labelColors');
    return saved ? JSON.parse(saved) : {};
  } catch {
    return {};
  }
}

function saveLabelColors(labelColors: Record<string, LabelColor>): void {
  writeLocal('frirss_labelColors', JSON.stringify(labelColors));
}

function applyThemeToDOM(theme: Theme): void {
  const root = document.documentElement;

  // Apply colors
  const semiTransparentKeys: Record<string, number> = { 'badge-dot': 0.5, 'badge-count': 0.5 };
  Object.entries(theme.colors).forEach(([key, value]) => {
    if (key === 'sidebar-header-from' || key === 'sidebar-header-to') return;
    if (semiTransparentKeys[key] && value.startsWith('#')) {
      root.style.setProperty(`--${key}`, hexToRgba(value, semiTransparentKeys[key]));
    } else {
      root.style.setProperty(`--${key}`, value);
    }
  });

  // Special: header gradient
  root.style.setProperty(
    '--sidebar-header-bg',
    `linear-gradient(135deg, ${theme.colors['sidebar-header-from']} 0%, ${theme.colors['sidebar-header-to']} 100%)`
  );

  // Derived values
  root.style.setProperty('--accent-glow', hexToGlow(theme.colors['accent']));
  root.style.setProperty('--list-unread-bar', theme.colors['accent']);
  root.style.setProperty('--badge-bg', hexToGlow(theme.colors['accent']));

  // Badges de la BARRE LATÉRALE. Ils ne peuvent pas reprendre `--badge-*` :
  // ceux-là sont dérivés de l'accent, lequel est réglé pour le panneau. Dans
  // un thème clair l'accent est assombri pour tenir sur le blanc, et devient
  // alors illisible sur la barre latérale, qui reste sombre — le compteur de
  // non-lus y disparaissait dans tous les thèmes clairs sauf celui par défaut,
  // dont l'accent est clair par chance. `readableOn` éclaircit juste assez, en
  // gardant la teinte.
  const strong = isHighContrast(theme.colors['panel-bg'], theme.colors['list-title-read']);
  const sidebarInk = (key: string, veil: number) => {
    const ink = readableOn(theme.colors['sidebar-bg'], theme.colors[key]);
    return strong ? badgeInkOn(theme.colors['sidebar-bg'], ink, veil) : ink;
  };
  const sidebarAccent = sidebarInk('accent', 0.12);
  root.style.setProperty('--sidebar-badge-text', sidebarAccent);
  root.style.setProperty('--sidebar-badge-bg', hexToGlow(sidebarAccent));
  // « Annuler », dans un bandeau : l'accent sur son propre voile (26 %, survolé).
  root.style.setProperty('--toast-action', veiledInkOn(theme.colors['accent'], [{ under: theme.colors['sidebar-bg'], veil: 0.26 }]));
  // Favoris et « à lire plus tard » comptent aussi dans la barre latérale.
  root.style.setProperty('--sidebar-star', sidebarInk('star-color', 0.15));
  root.style.setProperty('--sidebar-readlater', sidebarInk('readlater-color', 0.15));
  // Les petits textes estompés de la barre latérale (version, totaux, serveur) :
  // pleins dans un thème à fort contraste. Ailleurs les deux variables n'existent
  // pas, et chaque texte garde l'estompage écrit à côté de lui.
  if (strong) {
    root.style.setProperty('--sidebar-dim', '1');
    root.style.setProperty('--sidebar-accent-text', sidebarAccent);
  } else {
    root.style.removeProperty('--sidebar-dim');
    root.style.removeProperty('--sidebar-accent-text');
  }
  // Le même manque dans le panneau : l'accent écrit sur son propre voile (pastille
  // des non lus à côté du titre, « Actif ») et le nom du flux sur l'article ouvert.
  // L'accent reste celui du thème, seules ces encres foncent, d'un rien.
  if (strong) {
    const { accent, 'panel-header-bg': header, 'list-hover': hover, 'list-selected': selected, 'list-source': source } = theme.colors;
    // 18 % : la pastille « Aléatoire » survolée ; `hover` : la ligne active de la palette.
    root.style.setProperty('--badge-ink', veiledInkOn(accent, [{ under: header, veil: 0.18 }, { under: hover, veil: 0.12 }]));
    // Jamais au prix des autres lignes : une ligne choisie d'un ton moyen ferait pâlir le nom.
    const onSelected = readableOn(selected, source);
    if (contrastRatio(onSelected, theme.colors['panel-bg']) > contrastRatio(source, theme.colors['panel-bg'])) root.style.setProperty('--list-source', onSelected);
  } else {
    root.style.removeProperty('--badge-ink');
  }
  // Commandes éteintes d'une ligne, et cartes lues de la grille : le gris fixe
  // et l'estompage de 0,62 effaçaient l'un et l'autre dans « Contraste élevé ».
  root.style.setProperty('--star-inactive', inactiveIconOn(theme.colors['panel-bg'], theme.colors['list-title-read']));
  root.style.setProperty('--card-read-opacity', strong ? '0.85' : '0.62');
  root.style.setProperty('--resize-handle-hover', theme.colors['accent']);

  // Ce que le système dessine lui-même (listes déroulantes, cases, remplissage
  // automatique) suit `color-scheme`, pas nos variables.
  root.style.colorScheme = readableTextOn(theme.colors['panel-bg']) === LIGHT_INK ? 'dark' : 'light';

  // Ink that stays readable on the two colours the interface fills buttons and
  // pills with. Both are user-settable, so `#fff` written in a className was a
  // guess: white on the default mint accent is about 1.9:1, and any pale
  // accent or danger colour made its own button label vanish. Derived, not a
  // theme key — there is nothing here for the user to decide.
  root.style.setProperty('--on-accent', readableTextOn(theme.colors['accent']));
  root.style.setProperty('--on-danger', readableTextOn(theme.colors['danger']));
  // Le libellé révélé par le balayage « À lire plus tard », écrit dessus.
  root.style.setProperty('--on-readlater', readableTextOn(theme.colors['readlater-color']));
  root.style.setProperty('--on-star', readableTextOn(theme.colors['star-color']));

  // Apply font sizes as CSS custom properties
  Object.entries(theme.fontSizes).forEach(([key, value]) => {
    root.style.setProperty(`--fs-${key}`, `${value}px`);
  });
}

function hexToRgba(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function hexToGlow(hex: string): string {
  return hexToRgba(hex, 0.12);
}

type BilingualComment = [string, string];

/* ── CSS color comments / Commentaires des couleurs CSS ─────────────── */
const COLOR_COMMENTS: Record<string, BilingualComment> = {
  'sidebar-bg':           ['Sidebar background',              'Fond de la barre latérale'],
  'sidebar-header-from':  ['Header gradient start',           'Début du dégradé du header'],
  'sidebar-header-to':    ['Header gradient end',             'Fin du dégradé du header'],
  'sidebar-text':         ['Sidebar text',                    'Texte de la barre latérale'],
  'sidebar-text-active':  ['Sidebar active text',             'Texte actif de la barre latérale'],
  'sidebar-category-text':['Category headers',                'En-têtes de catégories'],
  'sidebar-divider':      ['Sidebar dividers',                'Séparateurs de la barre latérale'],
  'topbar-bg':            ['Server topbar background',        'Fond de la barre serveurs'],
  'topbar-text':          ['Server name (inactive)',          'Nom de serveur (inactif)'],
  'topbar-text-active':   ['Server name (active)',            'Nom de serveur (actif)'],
  'topbar-track':         ['Server switcher track',           'Fond du sélecteur de serveurs'],
  'topbar-seg-active':    ['Active server background',        'Fond du serveur actif'],
  'accent':               ['Primary accent color',            'Couleur d\'accentuation principale'],
  'accent-dark':          ['Dark accent',                     'Accentuation foncée'],
  'panel-bg':             ['Panel background',                'Fond des panneaux'],
  'panel-border':         ['Panel borders',                   'Bordures des panneaux'],
  'panel-header-bg':      ['Panel header background',         'Fond de l\'en-tête des panneaux'],
  'list-hover':           ['Article list hover',              'Survol dans la liste d\'articles'],
  'list-active':          ['Chip / switcher background',       'Fond des pastilles / sélecteurs'],
  'list-selected':        ['Selected article overlay',         'Surbrillance de l\'article sélectionné'],
  'list-source':          ['Feed source name',                'Nom de la source du flux'],
  'list-title':           ['Article title (unread)',          'Titre d\'article (non lu)'],
  'list-title-read':      ['Article title (read)',            'Titre d\'article (lu)'],
  'list-summary':         ['Article summary text',            'Résumé de l\'article'],
  'list-time':            ['Article timestamp',               'Date de l\'article'],
  'reading-title':        ['Reading pane title',              'Titre du panneau de lecture'],
  'reading-text':         ['Reading pane body text',          'Texte du panneau de lecture'],
  'reading-meta':         ['Reading pane metadata',           'Métadonnées du panneau de lecture'],
  'reading-link':         ['Links in articles',               'Liens dans les articles'],
  'star-color':           ['Favorite star color',             'Couleur de l\'étoile favori'],
  'readlater-color':      ['Read-later highlight color',       'Couleur À lire plus tard'],
  'danger':               ['Danger/destructive actions',      'Actions dangereuses/destructives'],
  'danger-light':         ['Danger background',               'Fond des alertes de danger'],
  'code-bg':              ['Code block background',           'Fond des blocs de code'],
  'scrollbar':            ['Scrollbar track',                 'Barre de défilement'],
  'scrollbar-hover':      ['Scrollbar hover',                 'Barre de défilement (survol)'],
  'ai-bg':                ['AI summary background',           'Fond du résumé IA'],
  'ai-border':            ['AI summary border',               'Bordure du résumé IA'],
};

const FONT_COMMENTS: Record<string, BilingualComment> = {
  'sidebar-feed':    ['Sidebar feed name',       'Nom du flux dans la barre latérale'],
  'sidebar-category':['Sidebar category header', 'En-tête de catégorie'],
  'list-title':      ['Article list title',       'Titre dans la liste d\'articles'],
  'list-summary':    ['Article list summary',     'Résumé dans la liste d\'articles'],
  'list-source':     ['Article list source',      'Source dans la liste d\'articles'],
  'reading-title':   ['Reading pane title',       'Titre du panneau de lecture'],
  'reading-body':    ['Reading pane body',        'Corps du panneau de lecture'],
};

/* ── CSS section grouping / Regroupement par section CSS ────────────── */
interface ColorSection {
  comment: BilingualComment;
  keys: string[];
}
const COLOR_SECTIONS_CSS: ColorSection[] = [
  { comment: ['Sidebar', 'Barre latérale'],
    keys: ['sidebar-bg', 'sidebar-header-from', 'sidebar-header-to', 'sidebar-text', 'sidebar-text-active', 'sidebar-category-text', 'sidebar-divider'] },
  { comment: ['Server topbar (multi-server)', 'Barre serveurs (multi-serveur)'],
    keys: ['topbar-bg', 'topbar-text', 'topbar-text-active', 'topbar-track', 'topbar-seg-active'] },
  { comment: ['Accent', 'Accentuation'],
    keys: ['accent', 'accent-dark'] },
  { comment: ['Article list', 'Liste d\'articles'],
    keys: ['panel-bg', 'panel-border', 'panel-header-bg', 'list-hover', 'list-active', 'list-selected', 'list-source', 'list-title', 'list-title-read', 'list-summary', 'list-time'] },
  { comment: ['Reading pane', 'Panneau de lecture'],
    keys: ['reading-title', 'reading-text', 'reading-meta', 'reading-link', 'ai-bg', 'ai-border'] },
  { comment: ['Misc', 'Divers'],
    keys: ['star-color', 'readlater-color', 'danger', 'danger-light', 'code-bg', 'scrollbar', 'scrollbar-hover'] },
];

/**
 * Convert a theme object to a CSS string with bilingual comments.
 */
function themeToCss(theme: Theme, logo?: string | null): string {
  const lines: string[] = [];
  lines.push(`/*`);
  lines.push(` * FriRSS Theme / Thème FriRSS`);
  lines.push(` * Name / Nom : ${theme.name}`);
  lines.push(` * Exported / Exporté : ${new Date().toISOString().split('T')[0]}`);
  lines.push(` *`);
  lines.push(` * Import this file into FriRSS Preferences > Themes > Import`);
  lines.push(` * Importez ce fichier dans Préférences FriRSS > Thèmes > Importer`);
  lines.push(` */`);
  lines.push('');
  lines.push(`:root {`);
  lines.push(`  /* Theme name / Nom du thème */`);
  lines.push(`  --frirss-theme-name: "${theme.name.replace(/["\\]/g, '\\$&')}";`);
  if (logo) {
    lines.push('');
    lines.push(`  /* App logo (URL or data URI) / Logo de l'app (URL ou data URI) */`);
    lines.push(`  --frirss-logo: url("${logo}");`);
  }
  lines.push('');

  // Colors grouped by section
  lines.push(`  /* ── Colors / Couleurs ──────────────────────────────── */`);
  lines.push('');

  for (const section of COLOR_SECTIONS_CSS) {
    lines.push(`  /* ${section.comment[0]} / ${section.comment[1]} */`);
    for (const key of section.keys) {
      const value: string | undefined = theme.colors[key];
      if (value === undefined) continue;
      const c = COLOR_COMMENTS[key];
      if (c) {
        lines.push(`  --${key}: ${value}; /* ${c[0]} / ${c[1]} */`);
      } else {
        lines.push(`  --${key}: ${value};`);
      }
    }
    lines.push('');
  }

  // Font sizes
  lines.push(`  /* ── Font sizes (px) / Tailles de police (px) ──────── */`);
  lines.push('');
  for (const [key, value] of Object.entries(theme.fontSizes)) {
    const c = FONT_COMMENTS[key];
    if (c) {
      lines.push(`  --fs-${key}: ${value}px; /* ${c[0]} / ${c[1]} */`);
    } else {
      lines.push(`  --fs-${key}: ${value}px;`);
    }
  }

  lines.push(`}`);
  lines.push('');
  return lines.join('\n');
}

interface ImportedTheme {
  name: string;
  colors: Record<string, string>;
  fontSizes: Record<string, string>;
  logo?: string;
}

/**
 * Parse a CSS theme file back into a theme object.
 * Extracts --key: value pairs and the theme name.
 */
function cssToTheme(cssString: string, unnamed = 'Imported Theme'): ImportedTheme | null {
  if (!cssString || typeof cssString !== 'string') return null;

  const theme: ImportedTheme = { name: unnamed, colors: {}, fontSizes: {} };

  // Extract theme name: --frirss-theme-name: "My Theme";
  // Un guillemet du nom y est précédé d'une barre oblique inverse. Un fichier d'avant
  // n'en met pas : toute autre barre fait partie du nom.
  const nameMatch = cssString.match(/--frirss-theme-name:\s*"((?:\\["\\]|[^"\n])+)"/);
  if (nameMatch) theme.name = nameMatch[1].replace(/\\(["\\])/g, '$1');

  // Extract logo: --frirss-logo: url("..."); (handled separately — data URIs contain ';')
  const logoMatch = cssString.match(/--frirss-logo:\s*url\(\s*["']?([^)]*?)["']?\s*\)/i);
  if (logoMatch && logoMatch[1].trim()) {
    theme.logo = logoMatch[1].trim();
  }

  // Extract all custom properties: --key: value;
  const propRegex = /--([a-z][a-z0-9-]*)\s*:\s*([^;]+);/gi;
  let match: RegExpExecArray | null;
  while ((match = propRegex.exec(cssString)) !== null) {
    const key = match[1].trim();
    const value = match[2].trim().replace(/\/\*.*?\*\//g, '').trim(); // strip inline comments

    // Skip internal properties
    if (key === 'frirss-theme-name') continue;

    // Font sizes: --fs-xxx: 14px → fontSizes['xxx'] = '14'
    if (key.startsWith('fs-')) {
      const fsKey = key.slice(3); // remove 'fs-' prefix
      const numVal = value.replace(/px$/, '').trim();
      if (fsKey in defaultTheme.fontSizes) {
        theme.fontSizes[fsKey] = numVal;
      }
      continue;
    }

    // Colors: only accept keys that exist in defaultTheme.colors
    if (key in defaultTheme.colors) {
      theme.colors[key] = value;
    }
  }

  // Must have found at least some valid properties (or a logo)
  if (Object.keys(theme.colors).length === 0 && Object.keys(theme.fontSizes).length === 0 && !theme.logo) {
    return null;
  }

  return theme;
}

export interface ThemeState {
  theme: Theme;
  baseTheme: Theme;
  savedThemes: Theme[];
  labelColors: Record<string, LabelColor>;
  preferencesOpen: boolean;
  preferencesTab: string | null;
  // Intention ponctuelle portée par l'ouverture : la section seule ne dit pas
  // ce qu'on vient y faire. Consommée puis vidée au montage, sinon rouvrir le
  // panneau relancerait l'action.
  preferencesIntent: string | null;
  preferencesOpenId: number;

  openPreferences: (tab?: string | null, intent?: string | null) => void;
  clearPreferencesIntent: () => void;
  closePreferences: () => void;
  setColor: (key: string, value: string) => void;
  setFontSize: (key: string, value: string) => void;
  setThemeName: (name: string) => void;
  /**
   * Rend le nom sous lequel le thème a été gardé — celui d'une variante quand le
   * nom tapé est celui d'un thème livré —, ou `null` sans nom.
   */
  saveCurrentTheme: () => string | null;
  loadSavedTheme: (name: string) => void;
  /** Remet le thème d'avant un chargement, retouches comprises (« Annuler »). */
  restoreTheme: (before: Pick<ThemeState, 'theme' | 'baseTheme' | 'lightThemeName' | 'darkThemeName'>) => void;
  deleteSavedTheme: (name: string) => void;
  exportTheme: () => void;
  /** `unnamed` : le nom donné à un fichier qui n'en porte pas. */
  importTheme: (fileContent: string, unnamed?: string) => boolean;
  setLabelColor: (labelId: string, color: string) => void;
  toggleLabelInherit: (labelId: string) => void;
  removeLabelColor: (labelId: string) => void;
  renameLabelColor: (oldLabelId: string, newLabelId: string) => void;
  getLabelColor: (labelId: string) => string | null;
  resetToDefault: () => void;
  resetColors: () => void;
  resetColor: (key: string) => void;
  isColorModified: (key: string) => boolean;
  resetFontSizes: () => void;
  resetLabelColors: () => void;
  /**
   * Même signature que `uiStore.applyServerPrefs`. `onlyPresent` n'y change
   * rien : ce store ne force aucun défaut pour une clé absente, il n'applique
   * déjà que les clés présentes.
   */
  applyServerPrefs: (prefs: Record<string, unknown> | null | undefined, opts?: { onlyPresent?: boolean }) => void;

  /** Suivre le thème clair/sombre du système. */
  followSystem: boolean;
  lightThemeName: string;
  darkThemeName: string;
  setFollowSystem: (on: boolean) => void;
  setSchemeTheme: (scheme: 'light' | 'dark', name: string) => void;
  /** Applique le thème réclamé par le système, si le réglage est actif. */
  syncSystemTheme: () => void;
}

export const useThemeStore = create<ThemeState>()((set, get) => {
  const initialSaved = loadSavedThemes();
  const initial = loadTheme();
  const initialBase = resolveBaseTheme(initial, initialSaved);
  // Apply on load
  setTimeout(() => applyThemeToDOM(initial), 0);

  return {
    theme: initial,
    baseTheme: initialBase, // snapshot of the current theme as saved — reset target
    savedThemes: initialSaved,
    labelColors: loadLabelColors(),
    preferencesOpen: false,
    preferencesTab: null, // null = default ('reading'), or force a specific tab on open
    preferencesIntent: null, // null = just open the section
    preferencesOpenId: 0,  // increments each open — forces useEffect to re-fire

    followSystem: localStorage.getItem('frirss_followSystem') === 'true',
    // Un thème visé qui a été RETIRÉ laisserait « suivre le système » sans
    // son choix, et les deux listes d'Apparence sur un nom absent. Comme
    // c'est notre retrait qui l'aurait cassé, on ramène le choix sur le
    // préréglage correspondant.
    lightThemeName: resolveSchemeName(localStorage.getItem('frirss_lightThemeName'), DEFAULT_THEME_NAME),
    darkThemeName: resolveSchemeName(localStorage.getItem('frirss_darkThemeName'), NIGHT_THEME_NAME),

    openPreferences: (tab = null, intent = null) => set((s) => ({ preferencesOpen: true, preferencesTab: tab, preferencesIntent: intent, preferencesOpenId: s.preferencesOpenId + 1 })),
    clearPreferencesIntent: () => set({ preferencesIntent: null }),
    closePreferences: () => set({ preferencesOpen: false, preferencesTab: null, preferencesIntent: null }),

    setColor: (key, value) => {
      set((state) => {
        const next: Theme = {
          ...state.theme,
          colors: { ...state.theme.colors, [key]: value },
        };
        writeLocal('frirss_theme', JSON.stringify(next));
        applyThemeToDOM(next);
        return { theme: next };
      });
    },

    setFontSize: (key, value) => {
      set((state) => {
        const next: Theme = {
          ...state.theme,
          fontSizes: { ...state.theme.fontSizes, [key]: value },
        };
        writeLocal('frirss_theme', JSON.stringify(next));
        applyThemeToDOM(next);
        return { theme: next };
      });
    },

    setThemeName: (name) => {
      set((state) => {
        const next: Theme = { ...state.theme, name };
        writeLocal('frirss_theme', JSON.stringify(next));
        return { theme: next };
      });
    },

    saveCurrentTheme: () => {
      const s = get();
      const { baseTheme, savedThemes } = s;
      const typed = s.theme.name.trim();
      if (!typed) return null;
      // Les thèmes livrés sont remis à neuf à chaque chargement : des réglages
      // rangés sous leur nom seraient perdus. Ils prennent un nom libre.
      const shipped = shippedTheme(typed);
      const name = shipped && !sameLook(s.theme, shipped) ? freeVariantName(typed, savedThemes) : typed;
      if (name !== typed && baseTheme.name === typed) {
        const renamed = renameActive({ ...s, theme: { ...s.theme, name: typed } }, name);
        writeThemeChoice(renamed);
        set(renamed);
      } else if (name !== s.theme.name) {
        get().setThemeName(name);
      }
      // Remplacé par ce qui s'enregistre : une retouche d'avant sous ce nom est périmée.
      if (get().theme.aside?.name === name) {
        const theme = withoutAside(get().theme);
        writeLocal('frirss_theme', JSON.stringify(theme));
        set({ theme });
      }
      const snapshot: Theme = JSON.parse(JSON.stringify(withoutAside(get().theme)));
      const exists = savedThemes.findIndex((t) => t.name === name);
      let next: Theme[];
      if (exists >= 0) {
        next = [...savedThemes];
        next[exists] = snapshot;
      } else {
        next = [...savedThemes, snapshot];
      }
      const kept = { savedThemes: next, ...chooseForMode(s.followSystem, name) };
      writeThemeChoice(kept);
      // After saving, the base theme becomes the saved snapshot
      set({ ...kept, baseTheme: JSON.parse(JSON.stringify(snapshot)) });
      return name;
    },

    loadSavedTheme: (name) => {
      const { savedThemes, followSystem, theme } = get();
      const found = savedThemes.find((t) => t.name === name);
      if (found) {
        const loaded = keepAside(JSON.parse(JSON.stringify(found)) as Theme, theme); // deep clone
        const chosen = { theme: loaded, ...chooseForMode(followSystem, name) };
        writeThemeChoice(chosen);
        applyThemeToDOM(loaded);
        set({ ...chosen, baseTheme: JSON.parse(JSON.stringify(found)) });
      }
    },

    restoreTheme: ({ theme, baseTheme, lightThemeName, darkThemeName }) => {
      const back = { theme, lightThemeName, darkThemeName };
      writeThemeChoice(back);
      applyThemeToDOM(theme);
      set({ ...back, baseTheme });
    },

    deleteSavedTheme: (name) => {
      // Cannot delete the built-in default theme
      if (name === defaultTheme.name) return;
      const s = get();
      // Un thème que « suivre le système » visait : le choix revient au thème
      // livré dont il vient, sinon à celui du mode. Sur un nom absent, plus rien
      // ne basculait.
      const target = (n: string, fallback: string) => (n === name ? shippedOrigin(name)?.name ?? fallback : n);
      const next = {
        savedThemes: s.savedThemes.filter((t) => t.name !== name),
        lightThemeName: target(s.lightThemeName, DEFAULT_THEME_NAME),
        darkThemeName: target(s.darkThemeName, NIGHT_THEME_NAME),
      };
      writeThemeChoice(next);
      set(next);
      if (next.lightThemeName !== s.lightThemeName || next.darkThemeName !== s.darkThemeName) get().syncSystemTheme();
    },

    exportTheme: () => {
      const { theme } = get();
      const logo = useUiStore.getState().appLogo;
      const css = themeToCss(theme, logo);
      const blob = new Blob([css], { type: 'text/css' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${theme.name.replace(/\s+/g, '-').toLowerCase()}.frirss-theme.css`;
      a.click();
      URL.revokeObjectURL(url);
    },

    importTheme: (fileContent, unnamed) => {
      try {
        const imported = cssToTheme(fileContent, unnamed);
        if (!imported) return false;
        const merged: Theme & { logo?: string } = {
          ...defaultTheme,
          ...imported,
          // Migrées comme au chargement, sinon la copie gardée différait du fichier
          // au démarrage suivant, et le réimporter en faisait un second thème.
          colors: migrateColors({ ...defaultTheme.colors, ...withAiColors(imported.colors, imported.name) }, imported.name),
          fontSizes: { ...defaultTheme.fontSizes, ...imported.fontSizes },
        };
        // Logo travels with the theme but lives in uiStore — not part of the theme object
        delete merged.logo;
        // Gardé dans la liste, sinon le premier autre thème l'emportait. Sous un
        // nom libre si le sien y désigne un autre thème (rien n'est remplacé), ou
        // un thème que FriRSS a retiré (effacé au prochain chargement).
        const { savedThemes, followSystem, theme } = get();
        const there = savedThemes.find((t) => t.name === merged.name);
        if (there ? !sameLook(there, merged) : RETIRED_THEME_NAMES.includes(merged.name)) merged.name = freeVariantName(merged.name, savedThemes, merged);
        const known = savedThemes.some((t) => t.name === merged.name);
        const chosen = {
          theme: keepAside(merged, theme),
          savedThemes: known ? savedThemes : [...savedThemes, JSON.parse(JSON.stringify(merged)) as Theme],
          ...chooseForMode(followSystem, merged.name),
        };
        writeThemeChoice(chosen);
        applyThemeToDOM(merged);
        set({ ...chosen, baseTheme: JSON.parse(JSON.stringify(merged)) });
        if (imported.logo) {
          useUiStore.getState().setAppLogo(imported.logo);
        }
        return true;
      } catch {
        return false;
      }
    },

    // ── Label colors ──────────────────────────────────────────
    setLabelColor: (labelId, color) => {
      set((state) => {
        const next = {
          ...state.labelColors,
          [labelId]: { ...state.labelColors[labelId], color },
        };
        // Default inherit to true if not set
        if (next[labelId].inherit === undefined) next[labelId].inherit = true;
        saveLabelColors(next);
        return { labelColors: next };
      });
    },

    toggleLabelInherit: (labelId) => {
      set((state) => {
        const entry = state.labelColors[labelId];
        if (!entry) return state;
        const next = {
          ...state.labelColors,
          [labelId]: { ...entry, inherit: !entry.inherit },
        };
        saveLabelColors(next);
        return { labelColors: next };
      });
    },

    removeLabelColor: (labelId) => {
      set((state) => {
        const next = { ...state.labelColors };
        delete next[labelId];
        saveLabelColors(next);
        return { labelColors: next };
      });
    },

    // Migrate color entry when a label is renamed/moved
    renameLabelColor: (oldLabelId, newLabelId) => {
      set((state) => {
        if (!state.labelColors[oldLabelId]) return state;
        const next = { ...state.labelColors };
        next[newLabelId] = next[oldLabelId];
        delete next[oldLabelId];
        saveLabelColors(next);
        return { labelColors: next };
      });
    },

    /**
     * Resolve the effective color for a label.
     * Priority: own color > inherited parent color > null (= use accent)
     */
    getLabelColor: (labelId) => {
      const { labelColors } = get();
      // Own color?
      const own = labelColors[labelId]?.color;
      if (own) return own;
      // Check parent: extract "user/-/label/Parent" from "user/-/label/Parent/Child"
      const labelName = labelId.split('/label/').pop();
      if (!labelName) return null;
      const slashIdx = labelName.indexOf('/');
      if (slashIdx > 0) {
        const parentName = labelName.substring(0, slashIdx);
        // Find parent label ID
        const parentId = labelId.split('/label/')[0] + '/label/' + parentName;
        const parentEntry = labelColors[parentId];
        if (parentEntry?.color && parentEntry.inherit !== false) {
          return parentEntry.color;
        }
      }
      return null; // use accent as default
    },

    // Reset everything to the base theme (the saved snapshot of the current theme)
    resetToDefault: () => {
      const { baseTheme, theme } = get();
      const reset = keepAside(JSON.parse(JSON.stringify(baseTheme)) as Theme, theme);
      writeLocal('frirss_theme', JSON.stringify(reset));
      applyThemeToDOM(reset);
      set({ theme: reset });
    },

    // Reset only colors to the base theme's colors (keep fontSizes, name, etc.)
    resetColors: () => {
      const { baseTheme } = get();
      set((state) => {
        const next: Theme = { ...state.theme, colors: { ...baseTheme.colors } };
        writeLocal('frirss_theme', JSON.stringify(next));
        applyThemeToDOM(next);
        return { theme: next };
      });
    },

    // Reset a single color to the base theme's value
    resetColor: (key) => {
      const { baseTheme } = get();
      if (!baseTheme.colors[key]) return;
      set((state) => {
        const next: Theme = {
          ...state.theme,
          colors: { ...state.theme.colors, [key]: baseTheme.colors[key] },
        };
        writeLocal('frirss_theme', JSON.stringify(next));
        applyThemeToDOM(next);
        return { theme: next };
      });
    },

    // Check if a color differs from the base theme
    isColorModified: (key) => {
      const { theme, baseTheme } = get();
      return theme.colors[key] !== baseTheme.colors[key];
    },

    // Reset only font sizes to the base theme's values (keep colors, name, etc.)
    resetFontSizes: () => {
      const { baseTheme } = get();
      set((state) => {
        const next: Theme = { ...state.theme, fontSizes: { ...baseTheme.fontSizes } };
        writeLocal('frirss_theme', JSON.stringify(next));
        applyThemeToDOM(next);
        return { theme: next };
      });
    },

    // Reset all label colors
    resetLabelColors: () => {
      localStorage.removeItem('frirss_labelColors');
      set({ labelColors: {} });
    },

    setFollowSystem: (on) => {
      writeLocal('frirss_followSystem', String(on));
      set({ followSystem: on });
      get().syncSystemTheme();
    },

    setSchemeTheme: (scheme, name) => {
      const key = scheme === 'dark' ? 'darkThemeName' : 'lightThemeName';
      writeLocal(`frirss_${key}`, name);
      set({ [key]: name } as Partial<ThemeState>);
      get().syncSystemTheme();
    },

    syncSystemTheme: () => {
      const { followSystem, lightThemeName, darkThemeName, savedThemes, theme, baseTheme } = get();
      const target = pickAutoTheme(followSystem, systemPrefersDark(), lightThemeName, darkThemeName, savedThemes);
      if (!target || target.name === theme.name) return;
      // Les tailles de police courantes sont conservées : une bascule
      // automatique au coucher du soleil qui remettrait aussi la taille du
      // corps de texte à sa valeur d'usine serait une mauvaise surprise.
      // « Charger » à la main garde, lui, son remplacement complet.
      const next: Theme = {
        ...target,
        // Des couleurs retouchées ici, pas enregistrées, reviennent avec leur mode :
        // la bascule se fait souvent sans personne, aucun message n'y suffirait.
        colors: { ...target.colors, ...(theme.aside?.name === target.name ? theme.aside.colors : {}) },
        fontSizes: { ...theme.fontSizes },
      };
      const retouched = baseTheme.name === theme.name && Object.keys(defaultTheme.colors).some((k) => theme.colors[k] !== baseTheme.colors[k]);
      // Le mode n'a pas changé, seulement son thème (liste, suppression) : la retouche
      // rangée est celle de l'autre mode, elle y reste.
      const autre = systemPrefersDark() ? lightThemeName : darkThemeName;
      if (theme.aside?.name === autre && target.name !== autre) next.aside = theme.aside;
      else if (retouched) next.aside = { name: theme.name, colors: { ...theme.colors } };
      writeLocal('frirss_theme', JSON.stringify(next));
      applyThemeToDOM(next);
      set({ theme: next, baseTheme: resolveBaseTheme(next, savedThemes) });
    },

    // ── Server-side sync ──────────────────────────────────────────
    // Apply theme-related preferences hydrated from the backend.
    // Recognised keys: theme, savedThemes, labelColors.
    applyServerPrefs: (prefs) => {
      if (!prefs || typeof prefs !== 'object') return;
      const patch: Record<string, unknown> = {};

      if (prefs.theme && typeof prefs.theme === 'object') {
        const pt = prefs.theme as Partial<Theme>;
        const merged: Theme = {
          ...defaultTheme,
          ...pt,
          colors: migrateColors({ ...defaultTheme.colors, ...withAiColors(pt.colors, pt.name) }, pt.name),
          fontSizes: { ...defaultTheme.fontSizes, ...pt.fontSizes },
        };
        if (!merged.aside || typeof merged.aside !== 'object' || !merged.aside.colors || typeof merged.aside.colors !== 'object') delete merged.aside;
        writeLocal('frirss_theme', JSON.stringify(merged));
        applyThemeToDOM(merged);
        patch.theme = merged;
      }

      if (Array.isArray(prefs.savedThemes)) {
        const list = ensureShippedThemes(prefs.savedThemes as Theme[]);
        writeLocal('frirss_savedThemes', JSON.stringify(list));
        patch.savedThemes = list;
      }

      if (prefs.labelColors && typeof prefs.labelColors === 'object') {
        writeLocal('frirss_labelColors', JSON.stringify(prefs.labelColors));
        patch.labelColors = prefs.labelColors;
      }

      if (typeof prefs.followSystem === 'boolean') {
        writeLocal('frirss_followSystem', String(prefs.followSystem));
        patch.followSystem = prefs.followSystem;
      }
      for (const key of ['lightThemeName', 'darkThemeName'] as const) {
        if (typeof prefs[key] === 'string') {
          writeLocal(`frirss_${key}`, prefs[key] as string);
          patch[key] = prefs[key];
        }
      }

      // Recompute the reset target from the freshly applied theme/savedThemes
      if (patch.theme || patch.savedThemes) {
        const theme = (patch.theme as Theme) || get().theme;
        const savedThemes = (patch.savedThemes as Theme[]) || get().savedThemes;
        patch.baseTheme = resolveBaseTheme(theme, savedThemes);
      }

      if (Object.keys(patch).length) set(patch as Partial<ThemeState>);
      // Les préférences arrivent après le démarrage : le réglage « suivre le
      // système » peut n'être connu qu'ici, donc on rejoue la décision.
      get().syncSystemTheme();
    },
  };
});

/* La session se ferme (déconnexion, remplacement par une sauvegarde, session
 * expirée) : les Préférences aussi. `preferencesOpen` vit en mémoire, et la
 * reconnexion rouvrait les Préférences, en tête, au lieu du lecteur. Un jeton
 * renouvelé ou un changement de serveur ne ferment rien. Ici plutôt que dans
 * `authStore`, qui n'importe aucun autre magasin. */
useAuthStore.subscribe((state, prev) => {
  if (prev.isAuthenticated && !state.isAuthenticated && useThemeStore.getState().preferencesOpen) {
    useThemeStore.getState().closePreferences();
  }
});

// Theme-related keys synced to the server (logical prefs).
export const THEME_SYNC_KEYS = [
  'theme', 'savedThemes', 'labelColors',
  'followSystem', 'lightThemeName', 'darkThemeName',
];

/** Le pendant de `resetSyncedUiPrefs` (uiStore) pour le thème et les couleurs d'étiquettes. */
export function resetSyncedThemePrefs(): void {
  for (const k of THEME_SYNC_KEYS) localStorage.removeItem(`frirss_${k}`);
  const theme = loadTheme();
  const savedThemes = loadSavedThemes();
  applyThemeToDOM(theme);
  useThemeStore.setState({
    theme, savedThemes, baseTheme: resolveBaseTheme(theme, savedThemes), labelColors: loadLabelColors(),
    followSystem: false, lightThemeName: DEFAULT_THEME_NAME, darkThemeName: NIGHT_THEME_NAME,
  });
}

/* Le système change d'avis (coucher du soleil, bascule manuelle de macOS) :
 * on rejoue la décision. Un seul écouteur pour toute l'application, posé au
 * chargement du module — `matchMedia` peut ne pas exister (jsdom), auquel cas
 * le réglage reste simplement sans effet. */
if (typeof matchMedia === 'function') {
  try {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const sync = () => useThemeStore.getState().syncSystemTheme();
    mq.addEventListener?.('change', sync);
    // Deuxième filet : le système peut basculer pendant que l'onglet est
    // masqué — c'est même le cas courant, une PWA laissée ouverte au coucher
    // du soleil. Le retour au premier plan rejoue la décision.
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') sync();
      });
    }
    setTimeout(sync, 0);
  } catch { /* pas de matchMedia utilisable : réglage inopérant, jamais fatal */ }
}

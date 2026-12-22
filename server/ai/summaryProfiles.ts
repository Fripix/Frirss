// server/ai/summaryProfiles.ts
import { createHash, randomBytes } from 'node:crypto';
import db, { getSetting, setSetting } from '../db.js';
import { cleanSummaryStyle } from './prompts.js';

/**
 * Consignes de résumé écrites par l'admin et attribuées par compte (issue #41).
 *
 * Tout tient dans UNE ligne de `settings` : pas de table, pas de colonne, donc
 * la sauvegarde l'emporte déjà et reste lisible par une version plus ancienne
 * (la restauration refuse une colonne qu'elle ne connaît pas).
 *
 * - Seul l'admin écrit (routes de `adminAi.ts`). Le serveur choisit la consigne
 *   d'après le compte connecté : aucune demande de résumé ne la porte.
 * - La lecture ne lève jamais : une valeur illisible, une attribution vers une
 *   consigne ou un compte disparus valent « consigne d'origine ». Un résumé ne
 *   doit pas échouer à cause d'un réglage abîmé.
 * - Les écritures valident tout, puis écrivent une fois.
 */
export const SUMMARY_PROFILES_KEY = 'ai_summary_profiles';
export const SUMMARY_PROFILE_LIMITS = { maxProfiles: 20, maxNameChars: 40, maxTextChars: 2000 } as const;

export interface SummaryProfile { id: string; name: string; text: string }
/** `assignments` : identifiant de compte → identifiant de consigne. Un compte absent a la consigne d'origine. */
export interface SummaryProfilesState { profiles: SummaryProfile[]; assignments: Record<string, string> }
export type SummaryProfileErrorCode =
  'invalid_name' | 'invalid_name_chars' | 'duplicate_name' | 'invalid_text' | 'too_many_profiles' | 'unknown_user' | 'unknown_profile' | 'not_found';
export class SummaryProfileError extends Error {
  constructor(public code: SummaryProfileErrorCode) { super(code); }
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const userExists = (id: number): boolean => !!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id);

/** Ce que la ligne contient d'exploitable, sans regarder les comptes. */
function parse(raw: string | null): SummaryProfilesState {
  const empty: SummaryProfilesState = { profiles: [], assignments: {} };
  if (!raw) return empty;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return empty; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return empty;
  const o = v as { profiles?: unknown; assignments?: unknown };
  if (!Array.isArray(o.profiles)) return empty;
  const profiles: SummaryProfile[] = [];
  for (const p of o.profiles as unknown[]) {
    if (!p || typeof p !== 'object') continue;
    const { id, name, text } = p as Record<string, unknown>;
    // Un texte enregistré passe toujours par `validText` : plus long que la borne,
    // il vient d'une sauvegarde retouchée, et le nettoyer à chaque lecture de la
    // config IA coûterait d'autant.
    if (isText(id) && isText(name) && isText(text) && text.length <= SUMMARY_PROFILE_LIMITS.maxTextChars && !profiles.some((x) => x.id === id)) profiles.push({ id, name, text });
  }
  const assignments: Record<string, string> = {};
  if (o.assignments && typeof o.assignments === 'object' && !Array.isArray(o.assignments)) {
    for (const [userId, profileId] of Object.entries(o.assignments as Record<string, unknown>)) {
      if (/^[1-9]\d*$/.test(userId) && typeof profileId === 'string' && profiles.some((p) => p.id === profileId)) assignments[userId] = profileId;
    }
  }
  return { profiles, assignments };
}

/** L'état rendu à l'admin : sans attribution vers une consigne inconnue ni vers un compte disparu. */
export function readSummaryProfiles(): SummaryProfilesState {
  const state = parse(getSetting(SUMMARY_PROFILES_KEY));
  const ids = Object.keys(state.assignments);
  if (ids.length === 0) return state;
  const known = new Set((db.prepare('SELECT id FROM users').all() as { id: number }[]).map((u) => String(u.id)));
  for (const id of ids) if (!known.has(id)) delete state.assignments[id];
  return state;
}

const write = (state: SummaryProfilesState): void => setSetting(SUMMARY_PROFILES_KEY, JSON.stringify(state));

/**
 * Ce qu'un nom ne peut pas porter : caractères de contrôle (`\n`, échappements
 * ANSI…), séparateurs de ligne, caractères de format — espace de largeur
 * nulle, contrôles bidi (`abc\u202Egnp.exe` s'affiche « abcexe.png »), trait
 * d'union conditionnel. Restent permis les liants ZWJ/ZWNJ (émojis composés,
 * persan) et les étiquettes Unicode d'un drapeau, derrière 🏴 seulement.
 */
const FORBIDDEN_IN_NAME = /[\p{Cc}\p{Zl}\p{Zp}]|(?!\u200C|\u200D|[\u{E0020}-\u{E007F}])\p{Cf}|(?<!\u{1F3F4}[\u{E0020}-\u{E007F}]*)[\u{E0020}-\u{E007F}]/u;
/** Ignorables à l'affichage (liants, sélecteurs de variante, étiquettes, remplissages hangul). */
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;

/**
 * La forme sous laquelle deux noms se ressemblent à l'écran : NFC, casse,
 * invisibles retirés, blancs réduits à une espace (le rendu HTML les fond).
 */
const nameKey = (name: string): string =>
  name.normalize('NFC').replace(IGNORABLE, '').replace(/\s+/g, ' ').trim().toLowerCase();

function validName(raw: unknown, state: SummaryProfilesState, selfId: string | null): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > SUMMARY_PROFILE_LIMITS.maxNameChars) throw new SummaryProfileError('invalid_name');
  const key = nameKey(name);
  if (FORBIDDEN_IN_NAME.test(name) || !key) throw new SummaryProfileError('invalid_name_chars');
  if (state.profiles.some((p) => p.id !== selfId && nameKey(p.name) === key)) throw new SummaryProfileError('duplicate_name');
  return name;
}
/**
 * Le texte tel qu'il part au modèle : la borne et l'empreinte du cache portent
 * sur lui. Le texte reçu est borné aussi, avant tout nettoyage, comme le
 * compteur de l'éditeur qui compte ce qui est tapé ; le nettoyage ne rallonge
 * jamais un texte.
 */
function validText(raw: unknown): string {
  const text = typeof raw === 'string' && raw.length <= SUMMARY_PROFILE_LIMITS.maxTextChars ? cleanSummaryStyle(raw) : '';
  if (!text || text.length > SUMMARY_PROFILE_LIMITS.maxTextChars) throw new SummaryProfileError('invalid_text');
  return text;
}

export function createSummaryProfile(input: { name: unknown; text: unknown }): SummaryProfile {
  const state = readSummaryProfiles();
  if (state.profiles.length >= SUMMARY_PROFILE_LIMITS.maxProfiles) throw new SummaryProfileError('too_many_profiles');
  const name = validName(input.name, state, null);
  const text = validText(input.text);
  let id = randomBytes(4).toString('hex');
  while (state.profiles.some((p) => p.id === id)) id = randomBytes(4).toString('hex');
  const profile = { id, name, text };
  write({ ...state, profiles: [...state.profiles, profile] });
  return profile;
}

/**
 * Un champ absent garde sa valeur ; l'identifiant ne change jamais. L'éditeur
 * renvoie toujours le nom : inchangé (une fois rogné), il n'est pas revalidé,
 * sinon un nom enregistré avant une règle plus stricte forcerait à renommer
 * pour modifier le texte.
 */
export function updateSummaryProfile(id: string, input: { name?: unknown; text?: unknown }): SummaryProfile {
  const state = readSummaryProfiles();
  const current = state.profiles.find((p) => p.id === id);
  if (!current) throw new SummaryProfileError('not_found');
  const profile = {
    id,
    name: input.name === undefined || (typeof input.name === 'string' && input.name.trim() === current.name)
      ? current.name : validName(input.name, state, id),
    text: input.text === undefined ? current.text : validText(input.text),
  };
  write({ ...state, profiles: state.profiles.map((p) => (p.id === id ? profile : p)) });
  return profile;
}

/** Les comptes qui l'utilisaient reviennent à la consigne d'origine. */
export function deleteSummaryProfile(id: string): void {
  const state = readSummaryProfiles();
  if (!state.profiles.some((p) => p.id === id)) throw new SummaryProfileError('not_found');
  write({
    profiles: state.profiles.filter((p) => p.id !== id),
    assignments: Object.fromEntries(Object.entries(state.assignments).filter(([, profileId]) => profileId !== id)),
  });
}

/** `profileId` `null` rend la consigne d'origine au compte. */
export function assignSummaryProfile(userId: unknown, profileId: unknown): void {
  if (typeof userId !== 'number' || !Number.isInteger(userId) || userId <= 0 || !userExists(userId)) throw new SummaryProfileError('unknown_user');
  const state = readSummaryProfiles();
  if (profileId !== null && (typeof profileId !== 'string' || !state.profiles.some((p) => p.id === profileId))) throw new SummaryProfileError('unknown_profile');
  const assignments = { ...state.assignments };
  if (profileId === null) delete assignments[String(userId)];
  else assignments[String(userId)] = profileId;
  write({ ...state, assignments });
}

/** À la suppression d'un compte. Les identifiants ne sont jamais réutilisés ; on ne laisse pas pour autant une ligne morte. */
export function forgetSummaryProfileOf(userId: number): void {
  const state = parse(getSetting(SUMMARY_PROFILES_KEY));
  if (!(String(userId) in state.assignments)) return;
  delete state.assignments[String(userId)];
  write(state);
}

/**
 * La consigne du compte, ou `null` (consigne d'origine). `hash` entre dans la
 * clé de cache : même texte, mêmes résumés, quel que soit le nom de la consigne.
 */
export function summaryStyleFor(userId: number): { text: string; hash: string } | null {
  const state = parse(getSetting(SUMMARY_PROFILES_KEY));
  const profileId = state.assignments[String(userId)];
  const profile = profileId ? state.profiles.find((p) => p.id === profileId) : undefined;
  if (!profile) return null;
  // Renettoyé ici aussi : un texte écrit à la main dans `settings`, ou venu
  // d'une sauvegarde retouchée, ne porte jamais de balise jusqu'au modèle.
  const text = cleanSummaryStyle(profile.text);
  if (!text) return null;
  return { text, hash: createHash('sha1').update(text).digest('hex').slice(0, 12) };
}

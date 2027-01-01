// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../api/backend', () => ({ getPreferences: vi.fn(), savePreferences: vi.fn() }));

import { getPreferences, savePreferences } from '../api/backend';
import { hydratePrefs, refreshPrefs, stopSync } from './prefsSync';
import { useUiStore } from '../stores/uiStore';
import { useAuthStore } from '../stores/authStore';

/* `mutedUpTo` dit jusqu'où les mots masqués ont été examinés. Ce n'est pas un
   choix : un vieux repère qui repart ferait marquer lus des articles déjà vus. */
const get = vi.mocked(getPreferences);
const save = vi.mocked(savePreferences);
const b64 = (v: string) => btoa(v).replace(/=+$/, '');
const signIn = (userId: number) => useAuthStore.setState({ backendToken: `${b64('{"alg":"HS256"}')}.${b64(JSON.stringify({ userId }))}.s`, backendUser: null });
let server: Record<string, unknown>;
const marks = () => useUiStore.getState().mutedUpTo;
const setMark = (id: string, upTo: string) => useUiStore.getState().setMutedUpTo(id, upTo);

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  server = { mutedWords: ['foot'], mutedWhere: 'title', mutedUpTo: { 1: '100', 2: '100' } };
  get.mockReset().mockImplementation(async () => structuredClone(server));
  save.mockReset().mockImplementation(async (p) => { Object.assign(server, structuredClone(p)); });
  signIn(1);
  await hydratePrefs();
});
afterEach(() => { stopSync(); vi.useRealTimers(); });

/** Un repère posé ici n'est pas parti, et le temps passe. */
async function unsentMark(upTo: string) {
  save.mockRejectedValue(new Error('coupé'));
  setMark('1', upTo);
  await vi.advanceTimersByTimeAsync(60_000);
  save.mockReset().mockImplementation(async (p) => { Object.assign(server, structuredClone(p)); });
}

describe('le repère des mots masqués', () => {
  it('en temps normal : il part sans relire le serveur', async () => {
    get.mockClear();
    setMark('1', '200');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(server.mutedUpTo).toEqual({ 1: '200', 2: '100' });
    expect(get).not.toHaveBeenCalled();
  });

  it.each([
    ['le serveur a plus récent : il gagne', { 1: '900', 2: '100' }, { 1: '900', 2: '100' }],
    ['le serveur a plus ancien : celui d’ici gagne', { 1: '150', 2: '300' }, { 1: '200', 2: '300' }],
    ['des numéros de longueurs différentes se comparent en nombres', { 1: '1000', 2: '99' }, { 1: '1000', 2: '100' }],
    ['oublié ailleurs (un mot ajouté) : il reste oublié', { 2: '100' }, { 2: '100' }],
    ['tous les mots retirés ailleurs : la table reste vide', {}, {}],
  ])('resté à envoyer, %s', async (_n, theirs, expected) => {
    await unsentMark('200');
    server.mutedUpTo = theirs;
    await refreshPrefs();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(server.mutedUpTo).toEqual(expected);
    expect(marks()).toEqual(expected);
  });

  it.each([
    ['plus ancien (un autre appareil l’a envoyé en retard) : il ne recule pas', { 1: '150', 2: '300' }, { 1: '200', 2: '300' }],
    ['plus récent : il avance', { 1: '900', 2: '100' }, { 1: '900', 2: '100' }],
    ['un serveur encore inconnu d’ici : son repère arrive', { 1: '200', 2: '100', 3: '50' }, { 1: '200', 2: '100', 3: '50' }],
    ['oublié ailleurs (un mot ajouté) : il l’est ici', { 2: '100' }, { 2: '100' }],
    ['vidé par une sauvegarde restaurée : il l’est ici', {}, {}],
  ])('rien à envoyer, le serveur en rend un %s', async (_n, theirs, expected) => {
    setMark('1', '200');
    await vi.advanceTimersByTimeAsync(1_000);
    server.mutedUpTo = theirs;
    await refreshPrefs();
    expect(marks()).toEqual(expected);
  });

  it('resté à envoyer, sauvegarde restaurée entre-temps : à la réouverture, l’ancien ne revient pas', async () => {
    await unsentMark('200');
    stopSync();
    server.mutedUpTo = {};
    await hydratePrefs();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(marks()).toEqual({});
    expect(server.mutedUpTo).toEqual({});
  });

  it('le nouvel essai d’un envoi, sans relecture entre-temps, ne recule pas non plus', async () => {
    save.mockRejectedValueOnce(new Error('coupé')).mockRejectedValueOnce(new Error('coupé')).mockRejectedValueOnce(new Error('coupé'));
    setMark('1', '200');
    await vi.advanceTimersByTimeAsync(1_000);
    server.mutedUpTo = { 1: '900' };
    await vi.advanceTimersByTimeAsync(300_000);
    expect(server.mutedUpTo).toEqual({ 1: '900' });
  });

  it('serveur illisible au nouvel essai : rien ne part, et l’envoi aboutit plus tard', async () => {
    await unsentMark('200');
    get.mockRejectedValueOnce(new Error('coupé')).mockRejectedValueOnce(new Error('coupé'));
    await vi.advanceTimersByTimeAsync(300_000);
    expect(server.mutedUpTo).toEqual({ 1: '200', 2: '100' });
  });

  it('un mot ajouté ici pendant la coupure : le repère oublié ne revient pas', async () => {
    save.mockRejectedValue(new Error('coupé'));
    useAuthStore.setState({ activeServerId: '1' });
    useUiStore.getState().setMutedWords(['golf', 'foot']);
    await vi.advanceTimersByTimeAsync(60_000);
    save.mockReset().mockImplementation(async (p) => { Object.assign(server, structuredClone(p)); });
    server.mutedUpTo = { 1: '150', 2: '300' };
    await refreshPrefs();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(server).toMatchObject({ mutedWords: ['golf', 'foot'], mutedUpTo: { 1: '150' } });
  });

  it('compte quitté puis retrouvé : ni recul, ni repère de l’autre compte', async () => {
    await unsentMark('200');
    stopSync();
    const first = server;
    server = { mutedWords: ['foot'], mutedUpTo: { 1: '700', 9: '700' } };
    signIn(2);
    await hydratePrefs();
    expect(marks()).toEqual({ 1: '700', 9: '700' });
    stopSync();
    server = { ...first, mutedUpTo: { 1: '150', 2: '400' } };
    signIn(1);
    await hydratePrefs();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(server.mutedUpTo).toEqual({ 1: '200', 2: '400' });
  });
});

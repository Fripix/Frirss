import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import db from '../db.js';
import { INSTAPAPER_API, codeForStatus, stripTracking } from '../instapaper.js';
import { isWebUrl } from '../routes/instapaper.js';

let adminToken: string;
let userToken: string;
let userId: number;

beforeAll(async () => {
  const reg = await request(app).post('/api/auth/register')
    .send({ username: 'root', password: 'secret123', email: 'root@example.com', displayName: 'Root' });
  adminToken = reg.body.token;
  const created = await request(app).post('/api/admin/users').set('Authorization', `Bearer ${adminToken}`)
    .send({ username: 'alice', password: 'secret123', email: 'alice@example.com', role: 'user' });
  userId = created.body.user?.id ?? created.body.id;
  const login = await request(app).post('/api/auth/login').send({ username: 'alice', password: 'secret123' });
  userToken = login.body.token;
});

afterEach(() => vi.unstubAllGlobals());

/** Réponse factice d'Instapaper ; `fetch` est le seul chemin vers l'extérieur. */
function stubInstapaper(status = 200, body: unknown = { id: 42, username: 'alice@example.com', premium: false }) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300, status, headers: new Headers(),
    json: async () => body,
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const auth = () => ({ Authorization: `Bearer ${userToken}` });
const SECRET = 'jeton-instapaper-secret';

describe('instapaper routes', () => {
  it('refuse sans session FriRSS', async () => {
    const res = await request(app).get('/api/instapaper');
    expect(res.status).toBe(401);
  });

  it("n'est pas connecté au départ, et l'enregistrement le dit", async () => {
    const st = await request(app).get('/api/instapaper').set(auth());
    expect(st.body).toEqual({ connected: false, username: null });
    const fetchMock = stubInstapaper();
    const save = await request(app).post('/api/instapaper/save').set(auth()).send({ url: 'https://example.com/a', title: 'A' });
    expect(save.status).toBe(409);
    expect(save.body.error).toBe('not_connected');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuse un jeton vide ou trop long sans appeler Instapaper', async () => {
    const fetchMock = stubInstapaper();
    for (const token of ['', '   ', 'x'.repeat(1025), 42]) {
      const res = await request(app).put('/api/instapaper').set(auth()).send({ token });
      expect(res.status).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('un jeton refusé par Instapaper rend 422 (jamais 401, qui déconnecterait de FriRSS) et ne se garde pas', async () => {
    stubInstapaper(401, { error: { code: 401, message: 'Authentication failed' } });
    const res = await request(app).put('/api/instapaper').set(auth()).send({ token: 'mauvais' });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('token_invalid');
    expect(db.prepare('SELECT COUNT(*) c FROM instapaper_accounts').get()).toMatchObject({ c: 0 });
  });

  it('connecte un jeton vérifié, le chiffre, et ne le renvoie jamais', async () => {
    const fetchMock = stubInstapaper();
    const res = await request(app).put('/api/instapaper').set(auth()).send({ token: `  ${SECRET}  ` });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ connected: true, username: 'alice@example.com' });
    expect(fetchMock).toHaveBeenCalledWith(`${INSTAPAPER_API}/me`, expect.objectContaining({ method: 'GET', redirect: 'error' }));
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${SECRET}`);

    const raw = db.prepare('SELECT token FROM instapaper_accounts').get() as { token: string };
    expect(raw.token.startsWith('enc:v1:')).toBe(true);
    expect(raw.token).not.toContain(SECRET);

    const st = await request(app).get('/api/instapaper').set(auth());
    expect(st.body).toEqual({ connected: true, username: 'alice@example.com' });
    expect(JSON.stringify(st.body)).not.toContain(SECRET);
  });

  it("enregistre l'adresse et le titre, rien d'autre", async () => {
    const fetchMock = stubInstapaper(201, { id: 1 });
    const res = await request(app).post('/api/instapaper/save').set(auth())
      .send({ url: 'https://example.com/article', title: '  Un article  ' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${INSTAPAPER_API}/bookmarks`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ url: 'https://example.com/article', title: 'Un article' });
  });

  it('retire les marqueurs de suivi avant l’envoi', async () => {
    const fetchMock = stubInstapaper(201, { id: 1 });
    await request(app).post('/api/instapaper/save').set(auth())
      .send({ url: 'https://example.com/article?id=7&utm_source=rss&utm_medium=feed', title: 'A' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).url).toBe('https://example.com/article?id=7');
  });

  it('refuse une adresse qui n’est pas web, sans appeler Instapaper', async () => {
    const fetchMock = stubInstapaper();
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'pas une url', '', `https://e.com/${'a'.repeat(2048)}`, 12]) {
      const res = await request(app).post('/api/instapaper/save').set(auth()).send({ url, title: 'x' });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_url');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('traduit les refus d’Instapaper en codes', async () => {
    for (const [status, http, code] of [[401, 422, 'token_invalid'], [429, 429, 'rate_limited'], [403, 403, 'forbidden'], [500, 502, 'unreachable']] as const) {
      stubInstapaper(status, {});
      const res = await request(app).post('/api/instapaper/save').set(auth()).send({ url: 'https://example.com/a' });
      expect(res.status).toBe(http);
      expect(res.body.error).toBe(code);
    }
  });

  it('une panne réseau (ou une redirection refusée) rend unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const res = await request(app).post('/api/instapaper/save').set(auth()).send({ url: 'https://example.com/a' });
    expect(res.status).toBe(502);
    expect(res.body.error).toBe('unreachable');
  });

  // Relecture 1.11.1 : un retour à la ligne ou un caractère accentué faisait
  // échouer l'en-tête HTTP avant l'envoi, lu « Instapaper ne répond pas ».
  it('un jeton mal copié est refusé sans appeler Instapaper', async () => {
    const fetchMock = stubInstapaper();
    for (const token of ['abc\ndef', 'jéton', 'a b', 'x'.repeat(1025)]) {
      const res = await request(app).put('/api/instapaper').set(auth()).send({ token });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_token');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('déconnecter efface le jeton', async () => {
    const res = await request(app).delete('/api/instapaper').set(auth());
    expect(res.body).toEqual({ connected: false, username: null });
    expect(db.prepare('SELECT COUNT(*) c FROM instapaper_accounts').get()).toMatchObject({ c: 0 });
  });

  it('le jeton part avec le compte supprimé', async () => {
    stubInstapaper();
    await request(app).put('/api/instapaper').set(auth()).send({ token: SECRET });
    expect(db.prepare('SELECT COUNT(*) c FROM instapaper_accounts').get()).toMatchObject({ c: 1 });
    const id = userId ?? (db.prepare("SELECT id FROM users WHERE username = 'alice'").get() as { id: number }).id;
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    expect(db.prepare('SELECT COUNT(*) c FROM instapaper_accounts').get()).toMatchObject({ c: 0 });
  });
});

describe('isWebUrl / codeForStatus', () => {
  it('accepte http et https seulement', () => {
    expect(isWebUrl('https://example.com')).toBe(true);
    expect(isWebUrl('http://example.com/x?y=1')).toBe(true);
    expect(isWebUrl('ftp://example.com')).toBe(false);
    expect(isWebUrl(null)).toBe(false);
  });
  it('400 = rejected, le reste inconnu = unreachable', () => {
    expect(codeForStatus(400)).toBe('rejected');
    expect(codeForStatus(503)).toBe('unreachable');
  });
});

describe('stripTracking', () => {
  it('retire utm_* et les identifiants de clic, garde le reste tel quel', () => {
    expect(stripTracking('https://e.com/a?utm_source=rss&utm_medium=feed')).toBe('https://e.com/a');
    expect(stripTracking('https://e.com/a?id=42&utm_campaign=x&p=2')).toBe('https://e.com/a?id=42&p=2');
    expect(stripTracking('https://e.com/a?fbclid=abc&q=caf%C3%A9+cr%C3%A8me')).toBe('https://e.com/a?q=caf%C3%A9+cr%C3%A8me');
    expect(stripTracking('https://e.com/a?UTM_Source=x&gclid=1&msclkid=2#suite')).toBe('https://e.com/a#suite');
    expect(stripTracking('https://e.com/a?utm%5Fsource=x&b=1')).toBe('https://e.com/a?b=1');
  });
  it('ne touche pas une adresse sans marqueur, ni un ? dans l’ancre', () => {
    for (const url of [
      'https://e.com/a', 'https://e.com/a?ref=home&x=1', 'https://e.com/a?a=1&&b=2',
      'https://e.com/a#x?utm_source=y', 'https://e.com/a?utmost=1&my_utm_source=1',
    ]) expect(stripTracking(url)).toBe(url);
  });
});

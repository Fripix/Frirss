import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import app from '../index.js';

/*
 * REG-003 (1.3.1) : `/cors-proxy`, resté dans la configuration de nginx,
 * envoyait la requête d'un inconnu vers l'hôte de son choix, réseau interne
 * compris. nginx ne doit joindre que Node, sous `/api/`, et Node ne sort que
 * pour une session. Lu dans le fichier, nginx n'étant pas là pour l'exécuter.
 */
const conf = fs.readFileSync(path.join(process.cwd(), 'nginx.conf'), 'utf8')
  .split('\n').map((l) => l.replace(/#.*$/, '')).join('\n');

/** Chaque directive de relais, avec les blocs qui la contiennent. */
function relays(text: string): { directive: string; blocks: string[] }[] {
  const out: { directive: string; blocks: string[] }[] = [];
  const blocks: string[] = [];
  let word = '';
  for (const c of text) {
    if (c === '{') { blocks.push(word.trim()); word = ''; }
    else if (c === '}') { blocks.pop(); word = ''; }
    else if (c === ';') {
      if (/^\w+_pass\s/.test(word.trim())) out.push({ directive: word.trim().replace(/\s+/g, ' '), blocks: [...blocks] });
      word = '';
    } else word += c;
  }
  return out;
}

afterEach(() => vi.unstubAllGlobals());

describe('aucun relais ouvert', () => {
  it('nginx ne relaie que /api/, et seulement vers Node', () => {
    const found = relays(conf);
    expect(found.length).toBeGreaterThan(0);
    for (const { directive, blocks } of found) {
      // Une adresse écrite en dur : ni variable, ni autre hôte.
      expect(directive).toBe('proxy_pass http://127.0.0.1:3001');
      expect(blocks.some((b) => b === 'location /api/'), blocks.join(' > ')).toBe(true);
    }
    // Sans `resolver`, nginx ne sait pas joindre un hôte choisi à la requête.
    expect(conf).not.toMatch(/^\s*resolver\s/m);
    expect(conf).not.toMatch(/cors-proxy/);
  });

  it('Node ne répond pas à /cors-proxy, et /api/proxy exige une session : aucune requête ne part', async () => {
    const out = vi.fn(async () => new Response('interne'));
    vi.stubGlobal('fetch', out);
    const target = 'http://192.168.1.1/';
    for (const url of ['/cors-proxy', `/cors-proxy/${target}`, `/cors-proxy?url=${encodeURIComponent(target)}`, `/api/cors-proxy?url=${encodeURIComponent(target)}`]) {
      const res = await request(app).get(url).set('X-Proxy-Target', target);
      expect(res.status, url).toBe(404);
    }
    expect((await request(app).get('/api/proxy').set('X-Proxy-Target', 'https://example.com/')).status).toBe(401);
    expect((await request(app).get('/api/extract?url=https%3A%2F%2Fexample.com%2F')).status).toBe(401);
    expect(out).not.toHaveBeenCalled();
  });
});

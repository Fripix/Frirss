import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/*
 * Rien ne partait compressé : 1 Mo de programme au lieu d'un tiers. Les fichiers
 * de l'app sont compressés une fois, à la fabrication de l'image ; nginx ne
 * travaille que pour les listes et les articles.
 */
const read = (f: string) => fs.readFileSync(path.join(process.cwd(), f), 'utf8');
const conf = read('nginx.conf').split('\n').map((l) => l.replace(/^\s*#.*$/, '')).join('\n');
const top = conf.slice(conf.indexOf('server {'), conf.indexOf('location '));

describe('compression', () => {
  it('les fichiers de l’app partent déjà compressés, à toute location', () => {
    expect(top).toMatch(/gzip_static on;/);
    expect(top).toMatch(/gzip_vary on;/);
    // Un nginx placé devant demande en HTTP/1.0, son réglage par défaut.
    expect(top).toMatch(/gzip_http_version 1\.0;/);
    expect(top).toMatch(/gzip_proxied any;/);
    // `gzip on` ici compresserait aussi les réponses de connexion.
    expect(top).not.toMatch(/gzip on;/);
  });

  it('à la volée : seulement le JSON des listes et des articles, niveau léger', () => {
    const on = [...conf.matchAll(/location ([^{]+) \{([^{}]*gzip on;[^{}]*)\}/g)];
    expect(on.map((m) => m[1])).toEqual(['~ ^/api/(proxy|extract)/?$']);
    expect(on[0][2]).toMatch(/gzip_types application\/json;/);
    expect(on[0][2]).toMatch(/gzip_comp_level [1-4];/);
    expect(on[0][2]).toMatch(/proxy_pass http:\/\/127\.0\.0\.1:3001;/);
    expect(conf.match(/gzip on;/g)).toHaveLength(1);
  });

  it('l’image fabrique les copies compressées après la construction', () => {
    const builder = read('Dockerfile').split(/^FROM /m)[1] ?? '';
    const zip = /^RUN find dist .*gzip -9 -k/m.exec(builder);
    expect(zip?.index).toBeGreaterThan(builder.indexOf('npm run build'));
    for (const ext of ['js', 'css', 'html', 'svg']) expect(zip![0]).toContain(`'*.${ext}'`);
  });
});

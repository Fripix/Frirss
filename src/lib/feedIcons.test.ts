import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/*
 * Le serveur demande au navigateur de garder chaque icône deux semaines
 * (`Cache-Control: private`). Chrome le fait ; Safari non : il ne garde pas
 * une réponse demandée avec un en-tête `Authorization`, et chaque ouverture
 * de FriRSS redemandait toutes les icônes (vu le 2026-12-01 dans le
 * simulateur iOS, 1000 flux). Le service worker les garde donc lui-même.
 */
describe('icônes des flux — gardées par le service worker', () => {
  const config = fs.readFileSync(path.resolve(__dirname, '../../vite.config.js'), 'utf8');

  it('une route du service worker garde les réponses de `/api/favicon`, deux semaines', () => {
    const route = config.match(/url\.pathname === '\/api\/favicon'[\s\S]{0,600}?\n {10}\},/)?.[0] ?? '';
    expect(route).toMatch(/handler: 'CacheFirst'/);
    expect(route).toMatch(/maxAgeSeconds: 14 \* 24 \* 60 \* 60/);
    expect(route).toMatch(/statuses: \[200\]/);
  });
});

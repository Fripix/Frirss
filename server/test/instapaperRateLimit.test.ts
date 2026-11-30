import { describe, it, expect, vi, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { Request, Response, NextFunction } from 'express';

// Relecture 1.11.1 : le seau de cadence sortante couvrait toutes les routes
// Instapaper. Un compte qui l'avait épuisé par sa lecture ordinaire recevait
// 429 sur « Déconnecter », qui ne joint pourtant pas Instapaper. Seules les
// routes qui sortent (PUT, POST /save) comptent. Fichier à part : le plafond
// est lu une fois, à l'import (voir proxyRateLimit.test.ts).
vi.mock('../middleware/auth.js', () => ({
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    (req as Request & { user: { id: number } }).user = { id: 1 };
    next();
  },
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

describe('Instapaper — seau de cadence sur les seules routes sortantes', () => {
  afterAll(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  it('lire l’état et se déconnecter ne consomment rien ; enregistrer, si', async () => {
    vi.resetModules();
    vi.stubEnv('FRIRSS_PROXY_RATE_LIMIT', '1');
    const router = (await import('../routes/instapaper.js')).default;
    const app = express();
    app.use(express.json());
    app.use('/api/instapaper', router);

    for (let i = 0; i < 3; i++) {
      expect((await request(app).get('/api/instapaper')).status).toBe(200);
      expect((await request(app).delete('/api/instapaper')).status).toBe(200);
    }
    // Une adresse refusée (400) consomme le budget comme un vrai appel, sans réseau.
    expect((await request(app).post('/api/instapaper/save').send({ url: 'x' })).status).toBe(400);
    expect((await request(app).post('/api/instapaper/save').send({ url: 'x' })).status).toBe(429);
    expect((await request(app).put('/api/instapaper').send({ token: '' })).status).toBe(429);
    // Épuisé, se déconnecter marche encore.
    expect((await request(app).delete('/api/instapaper')).status).toBe(200);
  });
});

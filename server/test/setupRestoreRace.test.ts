import { describe, it, expect } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import app from '../index.js';
import db from '../db.js';
import { collectBackup } from '../backup.js';
import { sealBackup } from '../backupCrypto.js';
import { APP_VERSION } from '../version.js';

/*
 * `/api/setup/restore` est ouvert tant que l'instance n'a aucun compte. La
 * garde passait avant la lecture du corps, et jamais après : un envoi gardé en
 * suspens remplaçait tous les comptes d'une instance configurée entre-temps.
 */
const PASS = 'une phrase de passe';
const users = () => (db.prepare('SELECT username FROM users ORDER BY id').all() as { username: string }[]).map((u) => u.username);
const wipe = () => { for (const t of ['sessions', 'preferences', 'servers', 'users']) db.prepare(`DELETE FROM ${t}`).run(); };
const register = (username: string) => request(app).post('/api/auth/register')
  .send({ username, password: 'secret123', email: `${username}@example.com` });

async function backupOf(username: string): Promise<string> {
  await register(username);
  const body = JSON.stringify({ backup: sealBackup(collectBackup(), PASS, APP_VERSION), passphrase: PASS });
  wipe();
  return body;
}

describe('première installation : restauration et inscription en même temps', () => {
  it('une restauration en suspens ne remplace pas un compte créé entre-temps', { timeout: 30_000 }, async () => {
    const body = await backupOf('intrus');
    const server = http.createServer(app).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    try {
      const reached = new Promise((r) => server.once('request', r));
      const req = http.request({
        port: (server.address() as AddressInfo).port, host: '127.0.0.1', method: 'POST', path: '/api/setup/restore',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      });
      const answer = new Promise<{ status?: number; text: string }>((resolve, reject) => {
        req.on('error', reject);
        req.on('response', (res) => {
          let text = '';
          res.on('data', (c) => { text += c; }).on('end', () => resolve({ status: res.statusCode, text }));
        });
      });
      req.write(body.slice(0, 20));
      await reached;
      await new Promise((r) => setImmediate(r));
      expect((await register('proprietaire')).status).toBe(201);
      req.end(body.slice(20));
      const { status, text } = await answer;
      expect(status).toBe(403);
      expect(JSON.parse(text).code).toBe('instance_configured');
      expect(users()).toEqual(['proprietaire']);
    } finally {
      server.close();
      wipe();
    }
  });

  it('une restauration sur une instance vide marche toujours', { timeout: 30_000 }, async () => {
    const body = await backupOf('ancien');
    const res = await request(app).post('/api/setup/restore').set('Content-Type', 'application/json').send(body);
    expect(res.status).toBe(200);
    expect(users()).toEqual(['ancien']);
  });
});

import { describe, it, expect, vi, afterEach } from 'vitest';
import request from 'supertest';
import { closeSync, openSync, readSync, renameSync, writeSync } from 'node:fs';
import path from 'node:path';
import app from '../index.js';
import db from '../db.js';

/*
 * `SELECT 1` réussit sans lire la base, et une vraie table aussi tant que ses
 * pages sont en mémoire : le contrôle répondait « ok » devant un fichier
 * disparu ou illisible.
 */
const file = path.join(process.env.FRIRSS_DATA_DIR!, 'frirss.db');
const health = () => request(app).get('/api/health');
afterEach(() => { vi.restoreAllMocks(); });

describe('/api/health', () => {
  it('une instance neuve, sans aucun compte, est en bonne santé', async () => {
    expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 0 });
    const res = await health();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', version: expect.any(String), db: 'up', uptime: expect.any(Number) });
  });

  it('reste en bonne santé pendant une écriture', async () => {
    db.exec("BEGIN IMMEDIATE; UPDATE settings SET value = value");
    try { expect((await health()).status).toBe(200); } finally { db.exec('ROLLBACK'); }
  });

  it('le fichier a disparu : 503, dit une fois au journal, puis tout revient', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    renameSync(file, `${file}.ailleurs`);
    try {
      for (let i = 0; i < 2; i++) {
        const res = await health();
        expect(res.status).toBe(503);
        expect(res.body).toMatchObject({ status: 'degraded', db: 'down' });
      }
    } finally { renameSync(`${file}.ailleurs`, file); }
    expect(log).toHaveBeenCalledTimes(1);
    expect((await health()).status).toBe(200);
  });

  it('le fichier est illisible : 503', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    db.pragma('wal_checkpoint(TRUNCATE)');
    const fd = openSync(file, 'r+');
    const start = Buffer.alloc(100);
    readSync(fd, start, 0, 100, 0);
    writeSync(fd, Buffer.alloc(100, 7), 0, 100, 0);
    try { expect((await health()).status).toBe(503); } finally {
      writeSync(fd, start, 0, 100, 0);
      closeSync(fd);
    }
    expect((await health()).status).toBe(200);
  });
});

import { describe, it, expect, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

/*
 * `docker stop` envoie SIGTERM à Node (PID 1), qui n'y répondait pas : le
 * conteneur attendait dix secondes, puis était tué en pleine écriture, sans
 * fermer la base. Ici, de vrais processus, sur un dossier de données jetable.
 */
const root = process.cwd();
const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

interface Running { child: ChildProcess; port: number; dir: string; output: () => string; exited: Promise<{ code: number | null; signal: string | null }> }

async function start(args: string[], env: Record<string, string> = {}): Promise<Running> {
  const dir = mkdtempSync(path.join(tmpdir(), 'frirss-stop-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', 'tsx', ...args], {
    cwd: root,
    env: {
      ...process.env, NODE_ENV: 'development', FRIRSS_DATA_DIR: dir, FRIRSS_BACKEND_HOST: '127.0.0.1',
      PORT: String(port), REDIS_URL: '', CACHE_SYNC_INTERVAL: '', ...env,
    },
  });
  let out = '';
  child.stdout!.on('data', (c) => { out += c; });
  child.stderr!.on('data', (c) => { out += c; });
  const exited = new Promise<{ code: number | null; signal: string | null }>((r) => {
    child.on('exit', (code, signal) => r({ code, signal }));
  });
  cleanups.push(() => { child.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
  await until(() => out.includes('listening'), () => out);
  return { child, port, dir, output: () => out, exited };
}

async function until(done: () => boolean, why: () => string = () => ''): Promise<void> {
  const limit = Date.now() + 20_000;
  while (!done()) {
    if (Date.now() > limit) throw new Error(`toujours rien après 20 s : ${why()}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

function connect(port: number): { socket: Socket; text: () => string; ended: Promise<void> } {
  const socket = net.connect(port, '127.0.0.1');
  let text = '';
  socket.on('data', (c) => { text += c; });
  socket.on('error', () => {});
  cleanups.push(() => socket.destroy());
  return { socket, text: () => text, ended: new Promise((r) => { socket.on('close', () => r()); }) };
}

/** Une inscription dont seule la première moitié du corps est partie. */
async function halfRegistration(run: Running) {
  const body = JSON.stringify({ username: 'alice', password: 'jetable-4821', email: 'alice@example.com' });
  const c = connect(run.port);
  c.socket.write(`POST /api/auth/register HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 10)}`);
  // Le serveur n'en dit rien : une requête suivante, servie, prouve que celle-ci est reçue.
  await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => http.get({ host: '127.0.0.1', port: run.port, path: '/api/health', agent: false }, (res) => { res.resume(); res.on('end', r); }));
  return { ...c, finish: () => c.socket.write(body.slice(10)) };
}

const INDEX = ['server/index.ts'];

// « Tout de suite » : avant les 5 s laissées aux requêtes en cours. Plus serré,
// le test tombait sur une machine chargée.
describe('arrêt du serveur', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)('%s : la base est fermée, le code de sortie est 0', async (signal) => {
    const run = await start(INDEX);
    expect(existsSync(path.join(run.dir, 'frirss.db-wal'))).toBe(true);
    const t = Date.now();
    run.child.kill(signal);
    expect(await run.exited).toEqual({ code: 0, signal: null });
    expect(Date.now() - t).toBeLessThan(4_500);
    // Fermer la base range le journal dans le fichier, et le supprime.
    expect(readdirSync(run.dir)).toEqual(['frirss.db']);
  }, 30_000);

  it('une requête en cours se termine, plus aucune n’est acceptée, et rien n’est perdu', async () => {
    const run = await start(INDEX);
    const registration = await halfRegistration(run);
    run.child.kill('SIGTERM');
    await until(() => run.output().includes('SIGTERM'), run.output);
    const late = connect(run.port);
    await late.ended;
    expect(late.text()).toBe('');

    registration.finish();
    await registration.ended;
    expect(registration.text()).toMatch(/^HTTP\/1\.1 20[01] /);
    expect(registration.text()).toContain('"token"');
    expect((await run.exited).code).toBe(0);
    expect(readdirSync(run.dir)).toEqual(['frirss.db']);
    const db = new Database(path.join(run.dir, 'frirss.db'), { readonly: true });
    expect(db.prepare('SELECT username FROM users').all()).toEqual([{ username: 'alice' }]);
    db.close();
  }, 30_000);

  it('une requête sans fin ne retient pas l’arrêt jusqu’aux 10 s de Docker', async () => {
    const run = await start(INDEX);
    await halfRegistration(run);
    const t = Date.now();
    run.child.kill('SIGTERM');
    expect((await run.exited).code).toBe(0);
    expect(Date.now() - t).toBeGreaterThan(3_000);
    expect(Date.now() - t).toBeLessThan(8_000);
    expect(run.output()).toContain('1 request');
    expect(readdirSync(run.dir)).toEqual(['frirss.db']);
  }, 30_000);

  it('un second signal arrête tout de suite', async () => {
    const run = await start(INDEX);
    await halfRegistration(run);
    run.child.kill('SIGTERM');
    await until(() => run.output().includes('SIGTERM'), run.output);
    const t = Date.now();
    run.child.kill('SIGTERM');
    expect((await run.exited).code).toBe(1);
    expect(Date.now() - t).toBeLessThan(4_500);
  }, 30_000);

  it('une connexion gardée ouverte par nginx ne retient rien', async () => {
    const run = await start(INDEX);
    const c = connect(run.port);
    c.socket.write('GET /api/health HTTP/1.1\r\nHost: x\r\nConnection: keep-alive\r\n\r\n');
    await until(() => c.text().includes('"status"'));
    const t = Date.now();
    run.child.kill('SIGTERM');
    expect((await run.exited).code).toBe(0);
    expect(Date.now() - t).toBeLessThan(4_500);
  }, 30_000);
});

describe('arrêt avec Redis', () => {
  it('la connexion est fermée par QUIT, donc après les écritures déjà parties', async () => {
    const seen: string[] = [];
    const redis = net.createServer((s) => {
      s.on('error', () => {});
      s.on('data', (c) => {
        // Une réponse par commande reçue ; `INFO` veut du texte.
        for (const command of c.toString().split(/(?=^\*\d+\r\n)/m)) {
          const name = command.split('\r\n')[2]?.toLowerCase();
          if (!name) continue;
          seen.push(name);
          s.write(name === 'info' ? '$9\r\nloading:0\r\n' : '+OK\r\n');
        }
      });
    });
    await new Promise<void>((r) => redis.listen(0, '127.0.0.1', r));
    cleanups.push(() => redis.close());
    const run = await start(INDEX, { REDIS_URL: `redis://127.0.0.1:${(redis.address() as AddressInfo).port}` });
    await until(() => seen.includes('info'), run.output);
    await new Promise((r) => setTimeout(r, 200));
    run.child.kill('SIGTERM');
    expect((await run.exited).code).toBe(0);
    expect(seen.at(-1)).toBe('quit');
  }, 30_000);

  it('un Redis muet ou absent ne retient pas l’arrêt', async () => {
    const mute = net.createServer((s) => { s.on('error', () => {}); cleanups.push(() => s.destroy()); });
    await new Promise<void>((r) => mute.listen(0, '127.0.0.1', r));
    cleanups.push(() => mute.close());
    for (const port of [(mute.address() as AddressInfo).port, await freePort()]) {
      const run = await start(INDEX, { REDIS_URL: `redis://127.0.0.1:${port}` });
      await new Promise((r) => setTimeout(r, 300));
      const t = Date.now();
      run.child.kill('SIGTERM');
      expect((await run.exited).code).toBe(0);
      expect(Date.now() - t).toBeLessThan(4_500);
      expect(readdirSync(run.dir)).toEqual(['frirss.db']);
    }
  }, 40_000);
});

describe('réponse en train de partir', () => {
  // `http.Server.close()` coupe une réponse finie d'écrire mais pas encore
  // partie : un lecteur lent la recevait tronquée.
  it('un lecteur lent reçoit tout le corps', async () => {
    const SIZE = 20_000_000;
    const run = await start(['--input-type=module', '-e', `
      import http from 'node:http';
      import { stopOnSignal } from './server/shutdown.ts';
      const server = http.createServer((_req, res) => { res.end(Buffer.alloc(${SIZE}, 97)); });
      stopOnSignal(server, async () => {});
      server.listen(Number(process.env.PORT), '127.0.0.1', () => console.log('listening'));
    `]);
    let received = 0;
    const socket = net.connect(run.port, '127.0.0.1');
    cleanups.push(() => socket.destroy());
    socket.on('error', () => {});
    socket.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
    await new Promise<void>((r) => { socket.once('data', (c: Buffer) => { received += c.length; socket.pause(); r(); }); });
    socket.on('data', (c: Buffer) => { received += c.length; });
    socket.pause();
    run.child.kill('SIGTERM');
    await until(() => run.output().includes('SIGTERM'), run.output);
    await new Promise((r) => setTimeout(r, 300));
    socket.resume();
    await new Promise<void>((r) => { socket.on('close', () => r()); });
    expect(received).toBeGreaterThan(SIZE);
    expect((await run.exited).code).toBe(0);
  }, 30_000);
});

import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

/*
 * Express 5 remet l'erreur d'écoute à la fonction de démarrage, qui l'ignorait :
 * sur un port déjà pris, le journal disait « listening » et le serveur sortait
 * en 0, comme s'il avait fini normalement.
 */
describe('démarrage sur un port déjà pris', () => {
  it('dit EADDRINUSE et sort en erreur, sans prétendre écouter', async () => {
    const holder = net.createServer();
    await new Promise<void>((r) => holder.listen(0, '127.0.0.1', r));
    const dir = mkdtempSync(path.join(tmpdir(), 'frirss-port-'));
    try {
      const res = spawnSync(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
        env: {
          ...process.env, NODE_ENV: 'development', FRIRSS_DATA_DIR: dir, FRIRSS_BACKEND_HOST: '127.0.0.1',
          PORT: String((holder.address() as AddressInfo).port), REDIS_URL: '', CACHE_SYNC_INTERVAL: '',
        },
        encoding: 'utf8', timeout: 20_000,
      });
      expect(res.stderr).toContain('EADDRINUSE');
      expect(res.stdout).not.toContain('listening');
      expect(res.status).toBe(1);
    } finally {
      holder.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

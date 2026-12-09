import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

// Port d'écoute du conteneur (#33). En réseau « host » ou avec une IP propre
// (macvlan, br0 d'Unraid), `-p hôte:80` ne s'applique pas : nginx doit pouvoir
// écouter ailleurs que sur 80. Le comportement réel (conteneur démarré avec
// FRIRSS_PORT, santé, refus d'une valeur invalide) est vérifié par le job
// `docker` de la CI ; ces tests gardent les trois fils qui doivent rester liés.

const root = process.cwd();
const entrypoint = fs.readFileSync(path.join(root, 'docker-entrypoint.sh'), 'utf8');
const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
const nginxConf = fs.readFileSync(path.join(root, 'nginx.conf'), 'utf8');

describe('FRIRSS_PORT — port d’écoute de nginx', () => {
  it('garde 80 par défaut dans nginx.conf, sous une forme que l’entrypoint sait réécrire', () => {
    expect(nginxConf).toMatch(/^\s*listen 80;$/m);
  });

  it('est lu par l’entrypoint, avec 80 par défaut', () => {
    expect(entrypoint).toMatch(/FRIRSS_PORT="\$\{FRIRSS_PORT:-80\}"/);
  });

  // Le contrôle de santé interrogeait 127.0.0.1:80 en dur : sur un autre port,
  // le conteneur aurait passé pour malade alors qu'il répondait.
  it('est suivi par le contrôle de santé de l’image', () => {
    const health = dockerfile.split('\n').filter((l) => /HEALTHCHECK|CMD wget/.test(l)).join('\n');
    expect(health).toMatch(/127\.0\.0\.1:\$\{FRIRSS_PORT:-80\}\/api\/health/);
    expect(health).not.toMatch(/127\.0\.0\.1:80\//);
  });

  // Node lit `PORT` (3001 par défaut) et nginx lui envoie l’API sur 3001 en dur.
  // Quelqu’un qui tente `PORT=8081` pour changer le port public déplaçait Node
  // et cassait toute l’API : le conteneur fixe donc le port de Node.
  it('ne laisse pas une variable PORT déplacer Node hors de 3001', () => {
    expect(nginxConf).toMatch(/proxy_pass http:\/\/127\.0\.0\.1:3001;/);
    const nodeLaunches = entrypoint.split('\n').filter((l) => /exec .*node server-dist\/index\.js/.test(l));
    expect(nodeLaunches.length).toBe(2);
    for (const line of nodeLaunches) expect(line).toMatch(/PORT=3001 /);
  });

  it('refuse 3001, qui est le port interne de Node', () => {
    expect(entrypoint).toMatch(/3001/);
    expect(entrypoint).toMatch(/FRIRSS_PORT[^\n]*3001|3001[^\n]*FRIRSS_PORT/);
  });
});

// M2, campagne 1.10.0 : en réseau « host » ou avec une IP propre (les
// déploiements de FRIRSS_PORT), Node écoutait sur toutes les interfaces : le
// 3001 était joignable sans nginx, et `trust proxy` croyait le
// `X-Forwarded-For` du premier venu, ce qui contournait les limites par IP
// (connexion, inscription, sauvegarde). Seul nginx a besoin de Node, par
// 127.0.0.1 : l'image l'y attache. Le comportement réel est vérifié par le
// job `docker` de la CI.
describe('Node écoute seulement l’intérieur du conteneur', () => {
  const server = fs.readFileSync(path.join(root, 'server/index.ts'), 'utf8');

  it('l’entrypoint attache Node à 127.0.0.1, à côté du port 3001', () => {
    const nodeLaunches = entrypoint.split('\n').filter((l) => /exec .*node server-dist\/index\.js/.test(l));
    expect(nodeLaunches.length).toBe(2);
    for (const line of nodeLaunches) expect(line).toMatch(/FRIRSS_BACKEND_HOST=127\.0\.0\.1 /);
  });

  it('le serveur écoute sur cette adresse quand elle est donnée, partout sinon (développement)', () => {
    expect(server).toMatch(/app\.listen\(Number\(PORT\), BACKEND_HOST/);
    expect(server).toMatch(/const BACKEND_HOST = process\.env\.FRIRSS_BACKEND_HOST \|\| undefined/);
  });

  it('nginx joint bien Node par 127.0.0.1', () => {
    expect(nginxConf).not.toMatch(/proxy_pass http:\/\/(localhost|\[::1\]):3001/);
    expect(nginxConf.match(/proxy_pass http:\/\/127\.0\.0\.1:3001;/g)?.length).toBeGreaterThan(0);
  });
});

// Idée de la campagne 1.9.2 : une config nginx montée par l'utilisateur dont la
// ligne `listen` a une autre forme (`listen 8080 default_server;`) laissait le
// `sed` sans effet, et le conteneur passait « unhealthy » sans un mot. On joue
// ici le vrai bloc de l'entrypoint (de la lecture de FRIRSS_PORT au démarrage
// de nginx) sur un fichier temporaire.
describe('FRIRSS_PORT face à une config nginx personnalisée', () => {
  const start = entrypoint.indexOf('FRIRSS_PORT="${FRIRSS_PORT:-80}"');
  const end = entrypoint.indexOf("# nginx d'abord");
  const block = entrypoint.slice(start, end);

  function run(conf: string, port?: string) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frirss-port-'));
    const site = path.join(dir, 'default.conf');
    fs.writeFileSync(site, conf);
    let script = block.replace('NGINX_SITE=/etc/nginx/http.d/default.conf', `NGINX_SITE='${site}'`);
    // `sed -i` de BSD (macOS) veut un suffixe ; busybox (l'image) et GNU (CI) non.
    if (process.platform === 'darwin') script = script.replace('sed -i -E', "sed -i '' -E");
    const env = { ...process.env } as Record<string, string>;
    delete env.FRIRSS_PORT;
    if (port !== undefined) env.FRIRSS_PORT = port;
    const res = spawnSync('sh', ['-e', '-c', script], { env, encoding: 'utf8' });
    const after = fs.readFileSync(site, 'utf8');
    fs.rmSync(dir, { recursive: true, force: true });
    return { code: res.status, stderr: res.stderr, conf: after };
  }

  it('réécrit la ligne simple de l’image, sans rien dire', () => {
    const r = run('server {\n    listen 80;\n}\n', '8089');
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.conf).toMatch(/^ {4}listen 8089;$/m);
  });

  it('ne touche à rien quand le port est déjà le bon', () => {
    const r = run('server {\n    listen 80;\n}\n');
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
  });

  it('accepte une ligne d’une autre forme qui écoute déjà sur FRIRSS_PORT', () => {
    for (const line of ['listen 8089 default_server;', 'listen [::]:8089;', 'listen 0.0.0.0:8089 http2;']) {
      const r = run(`server {\n    ${line}\n}\n`, '8089');
      expect(r.code, line).toBe(0);
      expect(r.stderr, line).toBe('');
      expect(r.conf, line).toContain(line);
    }
  });

  it('s’arrête avec un message quand FRIRSS_PORT ne peut pas s’appliquer', () => {
    const r = run('server {\n    listen 8080 default_server;\n}\n', '8089');
    expect(r.code).not.toBe(0);
    expect(r.stderr).toMatch(/FRIRSS_PORT=8089/);
    expect(r.stderr).toMatch(/custom nginx config/);
    expect(r.conf).toContain('listen 8080 default_server;');
  });

  it('sans FRIRSS_PORT, garde la config de l’utilisateur mais prévient pour le contrôle de santé', () => {
    const r = run('server {\n    listen 8080 default_server;\n}\n');
    expect(r.code).toBe(0);
    expect(r.stderr).toMatch(/health check/);
    expect(r.conf).toContain('listen 8080 default_server;');
  });

  it('une config à 80 sous une autre forme démarre sans message', () => {
    const r = run('server {\n    listen 80 default_server;\n    listen [::]:80 default_server;\n}\n');
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
  });

  it('ne confond pas 80 avec 8080', () => {
    const r = run('server {\n    listen 8080 default_server;\n}\n', '80');
    expect(r.stderr).toMatch(/health check/);
  });
});

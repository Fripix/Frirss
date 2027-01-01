import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/*
 * Ce que l'image publiée embarque du serveur compilé.
 *
 * `tsc -p server/tsconfig.json` compile tout `server/` sauf `server/test/` :
 * les tests rangés à côté de leur module (`server/ai/*.test.ts`,
 * `server/backup.test.ts`…) sortent dans `server-dist/` comme le reste, et
 * l'image les publiait (campagne 1.9.0, troisième round). On ne les exclut
 * pas de `tsconfig.json` : c'est lui que `npm run typecheck` vérifie, et ces
 * tests y perdraient leur contrôle de types. Ils sont retirés de
 * `server-dist/` dans l'étape de construction, après la compilation, avec
 * `server-dist/test/` : l'aide de `server/test/` que ces tests importent
 * (`workMeasures.ts`) est compilée avec eux.
 */
const dockerfile = fs.readFileSync(path.join(process.cwd(), 'Dockerfile'), 'utf8');
/** L'étape de construction : de son `FROM` au `FROM` de l'étape suivante. */
const builder = dockerfile.split(/^FROM /m)[1] ?? '';

/** Les fichiers de test rangés hors de `server/test/`, donc compilés. */
function colocatedTests(dir: string): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'test' && entry.name !== 'node_modules') found.push(...colocatedTests(full));
    } else if (/\.test\.[jt]s$/.test(entry.name)) {
      found.push(full);
    }
  }
  return found;
}

describe('image Docker — serveur compilé', () => {
  it('le serveur a des tests rangés à côté de ses modules, que tsc compile', () => {
    expect(colocatedTests(path.join(process.cwd(), 'server')).length).toBeGreaterThan(0);
  });

  it('l’image n’embarque pas les tests compilés du serveur', () => {
    const build = builder.indexOf('npm run build');
    const purge = builder.search(/find server-dist\b[^\n]*-name '\*\.test\.js'[^\n]*-delete/);
    expect(build).toBeGreaterThan(-1);
    expect(purge).toBeGreaterThan(build);
    expect(builder).toMatch(/npm run build[^\n]*&& rm -rf server-dist\/test\b/);
  });
});

/*
 * `npm prune --omit=dev` gardait ce que le navigateur reçoit déjà, fondu dans
 * `dist/` (react-dom, axios…), TypeScript, retenu par i18next, et les sources C
 * de SQLite : 50 Mo sur 70 que le serveur n'ouvre jamais.
 */
describe('image Docker — dépendances', () => {
  const deps = Object.keys((JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies);
  /** Les paquets importés par ce que l'image exécute : le serveur et les scripts de secours. */
  const used = new Set<string>();
  const read = (dir: string, keep: (name: string) => boolean) => {
    for (const entry of fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true })) {
      if (entry.isDirectory()) { if (entry.name !== 'test') read(`${dir}/${entry.name}`, keep); continue; }
      if (!keep(entry.name)) continue;
      const src = fs.readFileSync(path.join(process.cwd(), dir, entry.name), 'utf8');
      for (const m of src.matchAll(/(?:from|import|require\(|import\()\s*['"]([^.'"][^'"]*)['"]/g)) used.add(m[1].split('/').slice(0, m[1][0] === '@' ? 2 : 1).join('/'));
    }
  };
  read('server', (n) => /\.ts$/.test(n) && !/\.test\.ts$/.test(n));
  read('scripts/lib', (n) => /\.js$/.test(n));
  for (const script of ['backup-db.js', 'reset-password.js']) read('scripts', (n) => n === script);
  const removed = (builder.match(/CLIENT="([^"]*)"/)?.[1] ?? '').split(' ');

  it('seuls les paquets que le serveur n’importe pas sont retirés, et tous le sont', () => {
    expect(used).toContain('express');
    expect(removed.toSorted()).toEqual(deps.filter((d) => !used.has(d)).toSorted());
  });

  it('les sources de SQLite partent, son binaire compilé et sa licence restent', () => {
    expect(builder).toMatch(/rm -rf node_modules\/better-sqlite3\/deps node_modules\/better-sqlite3\/src\b/);
    expect(builder).not.toMatch(/rm -rf[^\n]*better-sqlite3\/(build|lib|LICENSE)/);
  });

  // Le serveur compilé ne se charge pas ici : c'est le job `docker` de la CI,
  // qui démarre l'image et lit sa base, qui prouve qu'il n'y manque rien.
  it('après la compilation, qui en a besoin', () => {
    expect(builder.indexOf('npm uninstall')).toBeGreaterThan(builder.indexOf('npm run build'));
  });
});

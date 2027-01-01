import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/*
 * L'image stable partait en même temps que les tests : un test rouge sur `main`
 * la laissait quand même devenir `latest`. Ces lectures ne remplacent pas une
 * vraie publication ; elles empêchent de défaire le montage sans le voir.
 */
const read = (name: string) => fs.readFileSync(path.join(process.cwd(), '.github/workflows', name), 'utf8');
/** Un job : de son nom au suivant. */
const job = (yml: string, name: string) => yml.split(/^jobs:\n/m)[1]?.match(new RegExp(`^  ${name}:\\n((?:(?:    .*|  *#.*)?\\n)*)`, 'm'))?.[1] ?? '';

describe('publication de l’image', () => {
  const publish = read('publish.yml');

  it('les images stables attendent toute la CI, et elle seule', () => {
    const checks = job(publish, 'checks');
    expect(checks).toContain("if: github.ref == 'refs/heads/main' || startsWith(github.ref, 'refs/tags/v')");
    expect(checks).toContain('uses: ./.github/workflows/ci.yml');
    expect(read('ci.yml')).toMatch(/^on:\n(?: {2}.*\n)*? {2}workflow_call:/m);
  });

  it('rouge ou annulée, rien ne part ; sur `dev`, rien à attendre', () => {
    const body = job(publish, 'publish');
    expect(body).toContain('needs: checks');
    expect(body).toContain("if: ${{ !cancelled() && (needs.checks.result == 'success' || needs.checks.result == 'skipped') }}");
  });
});

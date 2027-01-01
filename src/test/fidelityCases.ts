/**
 * L'article complet rend ce que la page montre (campagne 1.11.5-r3) : cas
 * écrits une fois pour la route serveur (`server/extract.ts`) et le repli du
 * navigateur (`src/utils/extractContent.ts`), qui en porte une copie. Pages
 * écrites à la main d'après les structures relevées sur les pages réelles
 * (blog de Google, alertes du CERT-FR, blog de Node.js, colinhacks.com,
 * servo.org, Frandroid, Cloudflare, Tailscale, Zoomit), texte inventé ; les
 * formes « qui pourraient casser » sont celles nommées avant chaque
 * correctif (`docs/TESTING.md`).
 */
import { describe, it, expect } from 'vitest';
import { expectLinearCpu } from '../../server/test/workMeasures';
import { registerPageHtml } from './boilerplatePageFixtures';
import { charsRead as countCharsRead, domWork as countDomWork, elementReads as countElementReads } from './domWork';

interface Extracted { title: string; content: string }
export interface FidelityApi {
  /** Préfixe des titres (« repli local — » pour le navigateur). */
  prefix: string;
  extractArticle: (url: string, html: string) => Extracted | null;
  guardForTests: (input: { page: string; result: string; title?: string; base?: string }) => { content: string };
  resolveLazyImages: (root: Element) => void;
  keepProseButtons: (root: Element) => void;
  /** Un document lu par l'analyseur de ce côté (linkedom, DOMParser). */
  parse: (html: string) => Document;
}

const URL_ = 'https://example.com/page';
const sentence = (n: number, topic: string) =>
  `${topic} ${n} : une phrase inventée assez longue pour que l’extraction la suive et la compte comme du texte d’article.`;
const paragraph = (n: number, topic = 'Paragraphe') => `<p>${sentence(n, topic)} ${sentence(n + 100, topic)}</p>`;
const paragraphs = (from: number, count: number, topic?: string) => Array.from({ length: count }, (_, i) => paragraph(from + i, topic)).join('');
const doc = (main: string, head = '<title>Le titre de l’article</title>') =>
  `<!doctype html><html><head>${head}</head><body><header><nav><a href="/">Accueil</a></nav></header><main>${main}</main><footer><p>Pied</p></footer></body></html>`;
const result = (inner: string) => `<div id="readability-page-1" class="page">${inner}</div>`;

/** Une adresse protégée par Cloudflare : la clé, puis chaque octet XOR la clé, en hexadécimal. */
export function cloudflareEncoded(address: string, key = 0x5a): string {
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return hex(key) + Array.from(new TextEncoder().encode(address)).map((b) => hex(b ^ key)).join('');
}

export function defineFidelityCases(api: FidelityApi): void {
  const { prefix, extractArticle, guardForTests, resolveLazyImages, keepProseButtons, parse } = api;
  const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
  const textOf = (html: string) => norm(parse(`<!doctype html><html><body>${html}</body></html>`).body.textContent);
  const all = (html: string, selector: string) => Array.from(parse(`<!doctype html><html><body>${html}</body></html>`).querySelectorAll(selector)) as Element[];
  const occurrences = (text: string, needle: string) => text.split(needle).length - 1;
  /** Le travail fait sur le document pendant `run`, et le texte qu’il lit, sur les nœuds de l’analyseur de ce côté (`domWork.ts`). */
  const domWork = (run: () => void): number => countDomWork(parse('<p>x</p>'), run);
  const charsRead = (run: () => void): number => countCharsRead(parse('<p>x</p>'), run);
  const resolved = (html: string) => {
    const d = parse(`<!doctype html><html><body>${html}</body></html>`);
    resolveLazyImages(d.documentElement as unknown as Element);
    return d.body;
  };

  // ── MAJ-1 : les vidéos YouTube du blog de Google ────────────────────
  // `<uni-youtube-player-article video-id="…">` : un élément vide, que le
  // script du site remplit. Ni `<iframe>`, ni lien : la vidéo disparaissait
  // (13 vidéos d'un billet de Gemini, campagne 1.11.5-r3).
  describe(`${prefix}vidéo d’un lecteur YouTube personnalisé \`video-id\` (blog de Google)`, () => {
    const player = (id: string, inner = '', tag = 'uni-youtube-player-article') =>
      `<${tag} index="2" page-title="Le titre de l’article" thumbnail-alt="Une démonstration inventée" module-name="Youtube Video" video-id="${id}" video-type="video" image="Vignette">${inner}</${tag}>`;
    const page = (inner: string) => doc(`<article><h1>Le titre de l’article</h1><section><uni-article-paragraph>${paragraphs(1, 3)}</uni-article-paragraph></section>${inner}<section><uni-article-paragraph>${paragraphs(4, 3)}</uni-article-paragraph></section></article>`);
    const frames = (html: string) => all(extractArticle(URL_, html)!.content, 'iframe').map((f) => f.getAttribute('src'));

    it('la vidéo d’un `<uni-youtube-player-article video-id>` devient son `<iframe>` YouTube, à sa place (blog de Google)', () => {
      const out = extractArticle(URL_, page(player('7xRooahzm-8')))!.content;
      expect(all(out, 'iframe').map((f) => f.getAttribute('src'))).toEqual(['https://www.youtube.com/embed/7xRooahzm-8']);
      expect(out.indexOf('7xRooahzm-8')).toBeGreaterThan(out.indexOf(sentence(3, 'Paragraphe')));
      expect(out.indexOf('7xRooahzm-8')).toBeLessThan(out.indexOf(sentence(4, 'Paragraphe')));
      expect(textOf(out)).toContain(sentence(6, 'Paragraphe'));
    });

    it('les vidéos d’un carrousel d’onglets reviennent toutes, dans l’ordre (Gemini)', () => {
      const slide = (n: number, id: string) => `<uni-tab-group-slide class="uni-tab-group__slide" data-index="${n}" tab-title="Démo ${n}" accordion-header="Démo ${n}"><div slot="content">${player(id)}</div><div slot="caption"><p>${sentence(50 + n, 'Légende')}</p></div></uni-tab-group-slide>`;
      const tabs = `<section class="uni-page--fullbleed uni-tab-group-wrapper"><uni-tab-group class="uni-tab-group">${slide(0, 'i9DWEDar2ok')}${slide(1, 'D_KMlyXzBtQ')}</uni-tab-group></section>`;
      expect(frames(page(tabs))).toEqual(['https://www.youtube.com/embed/i9DWEDar2ok', 'https://www.youtube.com/embed/D_KMlyXzBtQ']);
    });

    it('un lecteur déjà construit (son `<iframe>` dedans) ne fait pas une seconde vidéo', () => {
      expect(frames(page(player('7xRooahzm-8', '<iframe src="https://www.youtube-nocookie.com/embed/7xRooahzm-8"></iframe>'))))
        .toEqual(['https://www.youtube-nocookie.com/embed/7xRooahzm-8']);
    });

    it('un identifiant absent ou malformé ne fabrique rien', () => {
      const body = resolved(`${player('')}${player('abc')}${player('7xRooahzm-8&x=1')}${player('"><img src=x onerror=alert(1)>')}`);
      expect(body.querySelectorAll('iframe')).toHaveLength(0);
    });

    it('un autre lecteur au même attribut (Brightcove, Vimeo, un lecteur sans « youtube ») n’est pas pris pour YouTube', () => {
      const body = resolved(`${player('6312345678901', '', 'brightcove-player')}${player('123456789', '', 'vimeo-embed')}${player('7xRooahzm-8', '', 'uni-video-player')}<video-js data-video-id="7xRooahzm-8"></video-js>`);
      expect(body.querySelectorAll('iframe')).toHaveLength(0);
    });

    it('deux lecteurs imbriqués qui se passent le même identifiant ne font qu’une vidéo', () => {
      const body = resolved(`<x-youtube-wrapper video-id="7xRooahzm-8">${player('7xRooahzm-8')}</x-youtube-wrapper>`);
      expect(body.querySelectorAll('iframe')).toHaveLength(1);
    });
  });

  // ── MAJ-2 : les sections d'une alerte du CERT-FR après le corps ──────
  // Readability retient la colonne du bulletin (« Résumé », « Solutions ») ;
  // la liste « Documentation » et la section « Gestion détaillée du document »
  // qui la suivent, dans un autre parent, sortaient : la garde ne remettait
  // après le corps que ce qui a le gabarit de ses derniers blocs.
  describe(`${prefix}garde de non-perte — les sections qui suivent le corps sous un intertitre du corps (CERT-FR)`, () => {
    const s = (word: string) => `${word} : une phrase inventée assez longue pour être suivie par la garde de non-perte, et assez fournie pour que le corps lu dépasse le seuil de Readability.`;
    const p = (word: string) => `<p>${s(word)}</p>`;
    const base = 'https://example.com/alerte/ALE-000/';
    const docs = '<h2 class="fr-h2">Documentation</h2><ul class="fr-list documentation-links">'
      + '<li><p>Bulletin de sécurité inventé de l’éditeur, première version</p><a class="fr-link" href="https://editeur.example/bulletin-1">https://editeur.example/bulletin-1</a></li>'
      + '<li><p>Référence CVE CVE-0000-0001</p><a class="fr-link" href="https://www.cve.org/CVERecord?id=CVE-0000-0001">https://www.cve.org/CVERecord?id=CVE-0000-0001</a></li>'
      + '<li><p>Avis inventé du même site, 9 décembre</p><a class="fr-link" href="/avis/AVIS-0001/">/avis/AVIS-0001/</a></li></ul>';
    const history = '<section class="fr-mt-6w fr-mb-4w"><h2 class="fr-h2">Gestion détaillée du document</h2><div class="fr-table"><div class="fr-table__content"><table><thead><tr><th>Date</th><th>Description</th></tr></thead><tbody>'
      + `<tr><td>09 décembre 2026</td><td>Version initiale</td></tr><tr><td>10 décembre 2026</td><td>${s('Historique')}</td></tr></tbody></table></div></div></section>`;
    const top = '<section class="fr-py-2w"><div class="fr-container"><a id="link-11" href="#top" class="fr-link">Haut de page</a></div></section>';
    const head = '<section class="fr-mb-4w"><div class="fr-grid-row"><div class="fr-col"><h1 class="fr-h1">Bulletin d’alerte inventé</h1></div></div>'
      + `<p class="fr-text--lg">${s('Objet')}</p><div class="fr-mt-4w"><h2 class="fr-h2">Gestion du document</h2><div class="meta-table"><table><tbody><tr><th>Référence</th><td>ALE-000</td></tr><tr><th>Titre</th><td>${s('Titre')}</td></tr></tbody></table></div></div></section>`;
    const column = (after: string) => '<section><div class="fr-grid-row"><div class="fr-col-12"><h2 class="fr-h2">Risques</h2><ul class="fr-list"><li>Atteinte inventée à la confidentialité</li><li>Exécution inventée de code</li></ul>'
      + `<div><h2 class="fr-h2">Résumé</h2>${p('Résumé un')}${p('Résumé deux')}${p('Résumé trois')}${p('Résumé quatre')}</div>`
      + `<div class="publication-content"><h2 id="solutions">Solutions</h2>${p('Solutions (cf. section Documentation)')}</div>${after}</div></div></section>`;
    const page = (inner: string) => `<!doctype html><html><head><title>Bulletin d’alerte inventé</title></head><body><header><nav><a href="/">Accueil</a></nav></header><main id="main-content"><div class="content"><article class="article">${inner}</article></div></main><footer><p>Pied</p></footer></body></html>`;
    const kept = result(`<div><h2>Résumé</h2>${p('Résumé un')}${p('Résumé deux')}${p('Résumé trois')}${p('Résumé quatre')}</div><div><h2 id="solutions">Solutions</h2>${p('Solutions (cf. section Documentation)')}</div>`);
    const guard = (inner: string, readability = kept) => guardForTests({ page: page(inner), result: readability, title: 'Bulletin d’alerte inventé', base }).content;

    it('la liste « Documentation » et la « Gestion détaillée du document » reviennent après « Solutions », dans l’ordre (alertes du CERT-FR)', () => {
      const text = textOf(guard(`${head}${column(docs)}${history}${top}`));
      const expected = ['Documentation', 'Bulletin de sécurité inventé de l’éditeur, première version', 'Référence CVE CVE-0000-0001', 'Avis inventé du même site, 9 décembre',
        'Gestion détaillée du document', 'Version initiale', s('Historique')];
      let from = text.indexOf(s('Solutions (cf. section Documentation)'));
      expect(from).toBeGreaterThan(-1);
      for (const t of expected) {
        const at = text.indexOf(t, from);
        expect(at, t).toBeGreaterThan(from);
        from = at;
      }
      // « Documentation » deux fois : la phrase « cf. section Documentation », puis l'intertitre (campagne 1.12.0, n° 4).
      for (const t of expected) expect(occurrences(text, t), t).toBe(t === 'Documentation' ? 2 : 1);
      expect(text).not.toContain('Haut de page');
    });

    // ── 1.12.0, n° 4 : une section remise revient entière ──────────────
    // Un bloc d'une section remise perdait ce que le résultat lit déjà
    // ailleurs : l'intertitre « Documentation » (le mot est dans « cf. section
    // Documentation »), la référence que « Source(s) » reprend, la case
    // « La vulnérabilité … est activement exploitée » que le résumé reprend
    // (alertes ALE-020 et ALE-022, campagne 1.12.0). La page les montre deux fois.
    it('l’intertitre « Documentation » revient, même quand le mot se lit dans « cf. section Documentation » (CERT-FR)', () => {
      const out = guard(`${head}${column(docs)}${history}${top}`);
      expect(all(out, 'h2').map((h) => norm(h.textContent))).toContain('Documentation');
    });

    it('une référence que « Gestion du document » reprend reste dans la liste (CERT-FR)', () => {
      const withSource = docs.replace('<li><p>Bulletin de sécurité inventé de l’éditeur, première version</p>', `<li><p>${s('Titre')}</p>`);
      const out = guard(`${head}${column(withSource)}${history}${top}`);
      const entries = all(out, 'li').map((li) => norm(li.textContent));
      expect(entries.some((entry) => entry.startsWith(s('Titre')))).toBe(true);
      expect(occurrences(textOf(out), s('Titre'))).toBe(2);
    });

    // Campagne 1.12.0-r2 : l'avis AVI-1751 a un tableau « Exploitation » dont l'en-tête « Référence » vidait la ligne « Référence » du premier tableau.
    describe('un tableau remis ne perd jamais une case seule (avis AVI-1751 du CERT-FR)', () => {
      const meta = '<div class="meta-table"><table><tbody><tr><th>Référence</th><td>CERTFR-0000-AVI-0001</td></tr>'
        + `<tr><th>Titre</th><td>Bulletin d’alerte inventé</td></tr><tr><th>Date de la première version</th><td>23 décembre 2026</td></tr></tbody></table></div>`;
      const exploitation = '<h2 id="exploitation">Exploitation</h2><table><thead><tr><th>Type</th><th>Date</th><th>Référence</th></tr></thead><tbody><tr><td>Exploitation</td><td>5 décembre 2026</td><td>Le CERT-FR a connaissance d’une exploitation</td></tr></tbody></table>';
      const avis = (table: string) => page(`<section class="fr-mb-4w"><h1 class="fr-h1">Bulletin d’alerte inventé</h1>${table}</section><section><div><h2 class="fr-h2">Résumé</h2>${p('Résumé un')}${p('Résumé deux')}${p('Résumé trois')}${p('Résumé quatre')}${exploitation}</div></section>`);
      const kept2 = result(`<div><h2>Résumé</h2>${p('Résumé un')}${p('Résumé deux')}${p('Résumé trois')}${p('Résumé quatre')}${exploitation}</div>`);
      const rows = (html: string) => all(html, 'tr').map((tr) => Array.from(tr.querySelectorAll('th, td'), (c) => norm(c.textContent)));
      const run = (table: string, readability = kept2) => guardForTests({ page: avis(table), result: readability, title: 'Bulletin d’alerte inventé', base }).content;

      it('la ligne « Référence » garde son étiquette', () => {
        const out = run(meta);
        expect(rows(out)).toContainEqual(['Référence', 'CERTFR-0000-AVI-0001']);
        expect(rows(out)).toContainEqual(['Date de la première version', '23 décembre 2026']);
      });

      // Relecture (1.12.0-r2) : la règle de la case courte ne vise que les cases ; une phrase déjà lue n'est jamais doublée.
      it('une case qui porte une phrase déjà lue, et les paragraphes d’un tableau de mise en page, ne sont pas doublés', () => {
        const sentenceCell = `<table><tbody><tr><td>${s('Résumé deux')}</td><td>${s('Case nouvelle')}</td></tr></tbody></table>`;
        const layout = `<table><tbody><tr><td>${p('Résumé trois')}${p('Résumé quatre')}${p('Paragraphe nouveau')}</td></tr></tbody></table>`;
        for (const table of [sentenceCell, layout]) {
          const text = textOf(run(`${meta}${table}`));
          for (const w of ['Résumé deux', 'Résumé trois', 'Résumé quatre']) expect(occurrences(text, s(w)), w).toBe(1);
          expect(text).toContain(s(table === layout ? 'Paragraphe nouveau' : 'Case nouvelle'));
        }
      });

      // Formes qui pourraient casser : une ligne déjà lue, une liste, le tableau que le résultat porte déjà.
      it('une ligne dont chaque case est lue ailleurs sort entière, sans laisser de ligne vide', () => {
        const out = run(meta.replace('<tr><th>Date de la première version</th><td>23 décembre 2026</td></tr>', '<tr><td>Exploitation</td><td>5 décembre 2026</td></tr>'));
        expect(rows(out).filter((r) => r.every((c) => !c))).toEqual([]);
        expect(rows(out)).toContainEqual(['Référence', 'CERTFR-0000-AVI-0001']);
      });

      it('le tableau que le résultat porte déjà ne revient pas', () => {
        const out = run(meta, result(`<div>${meta}<h2>Résumé</h2>${p('Résumé un')}${p('Résumé deux')}${p('Résumé trois')}${p('Résumé quatre')}${exploitation}</div>`));
        expect(rows(out).filter((r) => r[0] === 'Référence' && r[1] === 'CERTFR-0000-AVI-0001')).toHaveLength(1);
      });

      it('dans une liste remise, une entrée lue telle quelle sort toujours (REG-235)', () => {
        const list = '<ul class="fr-list"><li>Exploitation</li><li>Une entrée inventée que le résultat ne porte pas</li></ul>';
        const text = textOf(run(`${meta}${list}`));
        expect(text).toContain('Une entrée inventée que le résultat ne porte pas');
        expect(occurrences(text, 'Exploitation')).toBe(occurrences(textOf(kept2), 'Exploitation'));
      });
    });

    it('une case de l’historique que le résumé reprend garde sa place dans sa ligne (CERT-FR)', () => {
      const repeated = history.replace(`<td>${s('Historique')}</td>`, `<td>${s('Résumé deux')}</td>`);
      const rows = all(guard(`${head}${column(docs)}${repeated}${top}`), 'tr').map((tr) => Array.from(tr.querySelectorAll('td'), (td) => norm(td.textContent)));
      expect(rows).toContainEqual(['10 décembre 2026', s('Résumé deux')]);
    });

    // Relecture : un bloc de section remis entier ne comptait plus comme lu ; une section écrite deux fois (mobile, bureau) revenait deux fois.
    it('une section écrite deux fois après le corps (copie de mise en page) ne revient qu’une fois', () => {
      const text = textOf(guard(`${head}${column(docs)}<div class="m">${history}</div><div class="d">${history}</div>${top}`));
      expect(occurrences(text, s('Historique'))).toBe(1);
      expect(occurrences(text, 'Gestion détaillée du document')).toBe(1);
    });

    // Campagne 1.12.0-r2 : la première copie gardée par Readability, la seconde revenait entière.
    it('une section écrite deux fois (mobile, bureau) dont Readability a gardé la première copie ne revient pas une seconde fois', () => {
      const readability = result(`<div><h2>Résumé</h2>${p('Résumé un')}${p('Résumé deux')}${p('Résumé trois')}${p('Résumé quatre')}</div><div><h2 id="solutions">Solutions</h2>${p('Solutions (cf. section Documentation)')}</div>${history.replace(/ class="[^"]*"/g, '')}`);
      const text = textOf(guard(`${head}${column('')}<div class="m">${history}</div><div class="d">${history}</div>${top}`, readability));
      expect(occurrences(text, s('Historique'))).toBe(1);
      expect(occurrences(text, 'Gestion détaillée du document')).toBe(1);
      expect(occurrences(text, 'Version initiale')).toBe(1);
    });

    it('une section qui reprend un paragraphe du corps sous son propre intertitre revient, entière (la page le montre deux fois)', () => {
      const recap = `<section><h2 class="fr-h2">En bref</h2>${p('Résumé deux')}</section>`;
      const text = textOf(guard(`${head}${column('')}${recap}${top}`));
      expect(occurrences(text, 'En bref')).toBe(1);
      expect(occurrences(text, s('Résumé deux'))).toBe(2);
    });

    it('une section dont Readability a gardé l’intertitre seul, et pas tout le texte, revient pour ce qui manque', () => {
      const readability = result(`<div><h2>Résumé</h2>${p('Résumé un')}${p('Résumé deux')}${p('Résumé trois')}${p('Résumé quatre')}</div><div><h2 id="solutions">Solutions</h2>${p('Solutions (cf. section Documentation)')}</div><h2>Gestion détaillée du document</h2>`);
      const text = textOf(guard(`${head}${column('')}<div class="m">${history}</div><div class="d">${history}</div>${top}`, readability));
      expect(text).toContain(s('Historique'));
      expect(occurrences(text, s('Historique'))).toBe(1);
    });

    it('un intertitre de section que Readability a gardé ne revient pas en double', () => {
      const readability = result(`<div><h2>Résumé</h2>${p('Résumé un')}${p('Résumé deux')}${p('Résumé trois')}${p('Résumé quatre')}</div><div><h2 id="solutions">Solutions</h2>${p('Solutions (cf. section Documentation)')}</div><h2>Documentation</h2>`);
      const out = guard(`${head}${column(docs)}${history}${top}`, readability);
      expect(all(out, 'h2').filter((h) => norm(h.textContent) === 'Documentation')).toHaveLength(1);
      expect(textOf(out)).toContain(s('Historique'));
    });

    it('l’intertitre d’en-tête que Readability n’a pas gardé prête sa classe s’il titre du texte (« Risques »)', () => {
      const readability = result(`<div>${p('Résumé un')}${p('Résumé deux')}${p('Résumé trois')}${p('Résumé quatre')}</div><div><h2 id="solutions">Solutions</h2>${p('Solutions (cf. section Documentation)')}</div>`);
      const text = textOf(guard(`${head}${column(docs)}${history}${top}`, readability));
      expect(text).toContain('Référence CVE CVE-0000-0001');
      expect(text).toContain(s('Historique'));
    });

    it('une section courte, sans phrase longue (une ligne « Version initiale »), revient aussi', () => {
      const short = '<section class="fr-mt-6w fr-mb-4w"><h2 class="fr-h2">Gestion détaillée du document</h2><div class="fr-table"><table><thead><tr><th>Date</th><th>Description</th></tr></thead><tbody><tr><td>09 décembre 2026</td><td>Version initiale</td></tr></tbody></table></div></section>';
      const text = textOf(guard(`${head}${column(docs)}${short}${top}`));
      expect(text).toContain('Gestion détaillée du document');
      expect(text).toContain('Version initiale');
      expect(text.indexOf('Version initiale')).toBeGreaterThan(text.indexOf('Référence CVE CVE-0000-0001'));
    });

    it('les adresses de la liste restent des liens, rendues absolues', () => {
      const out = guard(`${head}${column(docs)}${history}${top}`);
      expect(all(out, 'a').map((a) => a.getAttribute('href'))).toEqual(expect.arrayContaining(['https://editeur.example/bulletin-1', 'https://example.com/avis/AVIS-0001/']));
    });

    it('une section que Readability a gardée ne revient pas en double', () => {
      const readability = result(`<div><h2>Résumé</h2>${p('Résumé un')}${p('Résumé deux')}${p('Résumé trois')}${p('Résumé quatre')}</div><div><h2 id="solutions">Solutions</h2>${p('Solutions (cf. section Documentation)')}</div>${history.replace(/ class="[^"]*"/g, '')}`);
      const text = textOf(guard(`${head}${column('')}${history}${top}`, readability));
      expect(occurrences(text, s('Historique'))).toBe(1);
      expect(occurrences(text, 'Gestion détaillée du document')).toBe(1);
    });

    // Formes qui pourraient casser : ce qui suit le corps et n'en est pas.
    const blog = (after: string, headingClass = 'post-heading') => `<h1>Le titre du billet</h1><div class="entry-content"><h2 class="${headingClass}">Première partie</h2>${p('Corps un')}${p('Corps deux')}<h2 class="${headingClass}">Seconde partie</h2>${p('Corps trois')}${p('Corps quatre')}</div>${after}`;
    const blogKept = result(`<div><h2>Première partie</h2>${p('Corps un')}${p('Corps deux')}<h2>Seconde partie</h2>${p('Corps trois')}${p('Corps quatre')}</div>`);
    const blogGuard = (after: string, headingClass?: string) => textOf(guardForTests({ page: page(blog(after, headingClass)), result: blogKept, title: 'Le titre du billet', base }).content);
    const cards = (heading: string) => `<div class="more">${heading}<ul class="cards">${[1, 2, 3].map((n) => `<li class="card"><h3><a href="/billet-${n}">Un billet voisin numéro ${n} au titre assez long</a></h3><p>${s(`Extrait de la carte ${n}`)}</p></li>`).join('')}</ul></div>`;

    it('un intertitre d’un autre gabarit, et ce qu’il titre, ne reviennent pas (« Publications qui peuvent vous intéresser »)', () => {
      const text = blogGuard(`<div class="rltd"><h2 class="rltd-title">Publications qui peuvent vous intéresser</h2>${p('Une autre publication')}</div>`);
      expect(text).toContain(s('Corps quatre'));
      expect(text).not.toContain('Publications qui peuvent vous intéresser');
      expect(text).not.toContain(s('Une autre publication'));
    });

    it('un intertitre du gabarit du corps qui ne titre que des cartes ou des liens ne revient pas, ni ses cartes (« More posts »)', () => {
      const text = blogGuard(`${cards('<h2 class="post-heading">Plus de billets</h2>')}<h2 class="post-heading">Liens</h2><ul><li><a href="/a">Un lien voisin au titre assez long numéro un</a></li><li><a href="/b">Un lien voisin au titre assez long numéro deux</a></li></ul>`);
      expect(text).not.toContain('Plus de billets');
      expect(text).not.toContain('Un billet voisin numéro 1');
      expect(text).not.toContain(s('Extrait de la carte 1'));
      expect(text).not.toContain('Un lien voisin au titre assez long numéro un');
    });

    it('un encart d’en-tête qui ne titre que des liens ne prête pas sa classe : sa copie après le corps ne revient pas (« Quick links » de Google Research)', () => {
      const quick = (where: string) => `<div class="quicklinks-wrapper--${where}"><section class="quicklinks"><h2 class="eyebrow">Quick links</h2><ul class="quicklinks__list"><li><a href="/a"><span>Un billet voisin de la même série</span></a></li><li><a href="/b"><span>Une collection voisine de billets</span></a></li></ul></section></div>`;
      const modal = `<div class="image-modal"><span class="image-modal-close">×</span><img src="/grand.png" alt=""><div class="modal-caption">${s('Légende de la visionneuse')}</div></div>`;
      const inner = `<h1>Le titre du billet</h1>${quick('mobile')}<div class="entry-content"><h2>Première partie</h2>${p('Corps un')}${p('Corps deux')}<h2>Seconde partie</h2>${p('Corps trois')}${p('Corps quatre')}</div>${quick('desktop')}${modal}`;
      const text = textOf(guardForTests({ page: page(inner), result: blogKept, title: 'Le titre du billet', base }).content);
      expect(text).toContain(s('Corps quatre'));
      expect(text).not.toContain('Un billet voisin de la même série');
      expect(text).not.toContain(s('Légende de la visionneuse'));
    });

    it('des intertitres sans classe ne disent rien : ce qui suit le corps sous un `<h2>` nu ne revient pas, comme avant', () => {
      const text = blogGuard(`<div class="after"><h2>Note de la rédaction</h2>${p('Une note hors du corps')}</div>`, '');
      expect(text).not.toContain(s('Une note hors du corps'));
    });

    it('les commentaires, même sous un intertitre du gabarit du corps, ne reviennent pas', () => {
      const text = blogGuard(`<div id="comments"><h2 class="post-heading">3 commentaires</h2>${p('Un commentaire de lecteur')}</div>`);
      expect(text).not.toContain(s('Un commentaire de lecteur'));
    });

    it('après une section du corps, un intertitre d’un autre gabarit referme la suite', () => {
      const text = blogGuard(`<h2 class="post-heading">Annexe</h2>${p('Annexe du billet')}<div class="newsletter-box"><h2 class="box-title">Recevoir la lettre</h2>${p('Texte de l’encart')}</div>`);
      expect(text).toContain(s('Annexe du billet'));
      expect(text.indexOf(s('Annexe du billet'))).toBeGreaterThan(text.indexOf(s('Corps quatre')));
      expect(text).not.toContain(s('Texte de l’encart'));
    });

    // Relecture (M-1) : la section se referme à la sortie du bloc de son intertitre, et sur un `<h1>`.
    it('une section se referme à la sortie du bloc de son intertitre : l’encart qui suit ne revient pas (« Become a member »)', () => {
      const text = blogGuard(`<div class="notes"><h2 class="post-heading">Notes</h2>${p('Une note du billet')}</div><div class="promo"><p class="promo-title">Soutenez notre journalisme</p>${p('Devenez membre dès aujourd’hui')}</div>`);
      expect(text).toContain(s('Une note du billet'));
      expect(text).not.toContain('Soutenez notre journalisme');
      expect(text).not.toContain(s('Devenez membre dès aujourd’hui'));
    });

    it('une liste de liens dans une section ne revient pas, même quand ses entrées portent un prix (« Tous les derniers bons plans » de Frandroid)', () => {
      const deal = (n: number) => `<li class="link"><a href="/bons-plans/${n}"><img src="/vignette-${n}.jpg" alt=""></a><a href="/bons-plans/${n}">Un bon plan voisin au titre assez long, numéro ${n}</a> à 129,99 €</li>`;
      const text = blogGuard(`<h2 class="post-heading">Annexe</h2>${p('Annexe du billet')}<p class="title">Tous les derniers bons plans</p><ul class="embedded-deal">${deal(1)}${deal(2)}${deal(3)}</ul>`);
      expect(text).toContain(s('Annexe du billet'));
      expect(text).not.toContain('Un bon plan voisin au titre assez long, numéro 1');
    });

    it('une liste de liens juste sous un intertitre de la section revient (les enseignes de la FAQ de Frandroid)', () => {
      const text = blogGuard(`<h2 class="post-heading">Annexe</h2>${p('Annexe du billet')}<h3>Quelles enseignes participent ?</h3><ul><li><a href="https://shop.example/a">Rue du Commerce</a></li><li><a href="https://shop.example/b">Électro Dépôt</a></li></ul>`);
      expect(text).toContain('Quelles enseignes participent ?');
      expect(text).toContain('Rue du Commerce');
      expect(text).toContain('Électro Dépôt');
    });

    it('une section se referme sur un `<h1>` : l’article suivant ne revient pas', () => {
      const text = blogGuard(`<h2 class="post-heading">Notes</h2>${p('Une note du billet')}<h1>L’article suivant, sur un autre sujet</h1>${p('Article suivant')}`);
      expect(text).toContain(s('Une note du billet'));
      expect(text).not.toContain('L’article suivant, sur un autre sujet');
      expect(text).not.toContain(s('Article suivant'));
    });

    it('un sous-intertitre plus profond, même sans classe, ne referme pas la section', () => {
      const text = blogGuard(`<h2 class="post-heading">Annexe</h2>${p('Annexe une')}<h3>Détail</h3>${p('Annexe deux')}`);
      expect(text).toContain(s('Annexe une'));
      expect(text).toContain(s('Annexe deux'));
    });
  });

  // ── MAJ-3 : un intertitre écrit tout entier dans son ancre ───────────
  // Node.js : `<h3 id="…-headers-…"><a href="#…">texte</a></h3>`. Readability
  // l'écarte (mot « improbable » dans l'id), et la garde le tenait pour un
  // bloc de liens : l'intertitre (seule mention du CVE et de la gravité) sortait.
  describe(`${prefix}garde de non-perte — un intertitre écrit dans l’ancre qui mène à lui (Node.js)`, () => {
    const s = (word: string) => `${word} : une phrase inventée assez longue pour être suivie par la garde de non-perte, et assez fournie pour que le corps lu dépasse le seuil de Readability.`;
    const p = (word: string) => `<p>${s(word)}</p>`;
    const page = (inner: string) => `<!doctype html><html><head><title>Le titre du billet</title></head><body><main><article><h1>Le titre du billet</h1>${inner}</article></main></body></html>`;
    const guard = (inner: string, kept: string) => textOf(guardForTests({ page: page(inner), result: result(kept), title: 'Le titre du billet', base: 'https://example.com/blog/billet' }).content);
    const id = 'crypto-pem-public-key-with-proc-typedek-info-headers-makes-a-read-block-cve-0000-0001---high';
    const title = 'crypto: PEM public key with Proc-Type/DEK-Info headers blocks the event loop (CVE-0000-0001) - (high)';
    const around = (heading: string) => `${p('Avant un')}${p('Avant deux')}${heading}${p('Après un')}${p('Après deux')}`;
    const kept = `${p('Avant un')}${p('Avant deux')}${p('Après un')}${p('Après deux')}`;

    it('l’intertitre revient, à sa place (Node.js, CVE et gravité)', () => {
      const text = guard(around(`<h3 id="${id}"><a href="#${id}">${title}</a></h3>`), kept);
      expect(text).toContain(title);
      expect(text.indexOf(title)).toBeGreaterThan(text.indexOf(s('Avant deux')));
      expect(text.indexOf(title)).toBeLessThan(text.indexOf(s('Après un')));
    });

    it('l’ancre portée par le lien lui-même (`<a id href="#id">`) revient aussi', () => {
      const text = guard(around(`<h2><a id="related-work" href="#related-work">Related work on the same subject</a></h2>`), kept);
      expect(text).toContain('Related work on the same subject');
    });

    it('un intertitre que Readability a gardé ne revient pas en double', () => {
      const heading = `<h3 id="${id}"><a href="#${id}">${title}</a></h3>`;
      expect(occurrences(guard(around(heading), `${p('Avant un')}${p('Avant deux')}<h3>${title}</h3>${p('Après un')}${p('Après deux')}`), title)).toBe(1);
    });

    // Formes qui pourraient casser : des liens vers la page même qui restent des liens.
    it('un sommaire (liens vers les AUTRES intertitres) reste un bloc de liens', () => {
      const toc = '<ul class="toc"><li><a href="#partie-un">Aller à la première partie du billet</a></li><li><a href="#partie-deux">Aller à la seconde partie du billet</a></li></ul>';
      const text = guard(`${p('Avant un')}${p('Avant deux')}${toc}<h2 id="partie-un">Partie un</h2>${p('Après un')}<h2 id="partie-deux">Partie deux</h2>${p('Après deux')}`, `${p('Avant un')}${p('Avant deux')}<h2>Partie un</h2>${p('Après un')}<h2>Partie deux</h2>${p('Après deux')}`);
      expect(text).not.toContain('Aller à la première partie du billet');
    });

    it('un lien « retour en haut » dans un bloc qui porte un id reste un lien', () => {
      const text = guard(around('<p id="haut-de-page"><a href="#top">Revenir tout en haut de la page du billet</a></p>'), kept);
      expect(text).not.toContain('Revenir tout en haut de la page du billet');
    });

    it('un intertitre qui mène à une autre page reste un lien', () => {
      const text = guard(around('<h3 id="voisin"><a href="/blog/un-autre-billet#voisin">Un autre billet du même blog, au titre long</a></h3>'), kept);
      expect(text).not.toContain('Un autre billet du même blog, au titre long');
    });

    it('un lien d’évitement vers le corps (`#main`) reste un lien', () => {
      const text = guard(around('<p><a href="#main">Aller directement au contenu principal du billet</a></p>'), kept);
      expect(text).not.toContain('Aller directement au contenu principal du billet');
    });
  });

  // ── MIN-14 : les bulles d'aide Twoslash ne sont pas du code ──────────
  // colinhacks.com : `span.twoslash-hover > span.twoslash-popup-container`,
  // une infobulle que le site ne montre qu'au survol ; gardée, elle entrait
  // dans le code (« import function postgres(url: string): postgres.Sqlpostgres »).
  describe(`${prefix}code — les infobulles Twoslash au survol (colinhacks.com)`, () => {
    const line = (inner: string) => `<span class="line">${inner}</span>`;
    const hover = (word: string, popup: string, extra = '') => `<span class="twoslash-hover${extra}"><span class="twoslash-popup-container"><code class="twoslash-popup-code"><pre class="shiki" tabindex="0"><code>${line(`<span>${popup}</span>`)}</code></pre></code></span>${word}</span>`;
    const block = (inner: string) => `<div class="code"><pre class="shiki github-dark-default twoslash lsp" tabindex="0"><code>${inner}</code></pre></div>`;
    const page = (code: string) => doc(`<article><h1>Le titre de l’article</h1>${paragraphs(1, 3)}${code}${paragraphs(4, 3)}</article>`);
    const codeText = (html: string) => all(extractArticle(URL_, html)!.content, 'pre').map((pre) => norm(pre.textContent));

    it('le code se lit comme sur la page, sans le texte des infobulles (colinhacks.com)', () => {
      const code = block(line(`<span>import </span>${hover('postgres', 'function postgres(url: string): postgres.Sql')}<span> from "postgres";</span>`)
        + '\n' + line(`<span>const </span>${hover('db', 'const db: postgres.Sql')}<span> = postgres(url);</span>`));
      expect(codeText(page(code))).toEqual(['import postgres from "postgres"; const db = postgres(url);']);
    });

    // Formes qui pourraient casser : ce que Twoslash MONTRE en permanence.
    it('une requête affichée (`// ^?`, ligne `twoslash-query-line`) reste, avec sa bulle', () => {
      const code = block(`${line('<span>const author = { id: 1 };</span>')}<div class="twoslash-meta-line twoslash-query-line"><span class="twoslash-popup-container"><div class="twoslash-popup-arrow"></div><code class="twoslash-popup-code"><span>const author: { id: number }</span></code></span></div>`);
      expect(codeText(page(code)).join(' ')).toContain('const author: { id: number }');
    });

    it('une bulle épinglée (`twoslash-query-persisted`) reste', () => {
      const code = block(line(`<span>let </span>${hover('total', 'let total: number', ' twoslash-query-persisted')}<span> = 0;</span>`));
      expect(codeText(page(code)).join(' ')).toContain('let total: number');
    });

    it('une erreur affichée reste', () => {
      const code = block(`${line('<span>styles.</span><span class="twoslash-error"><span>primry</span></span>')}<div class="twoslash-meta-line twoslash-error-line">Property ’primry’ does not exist on this type.</div>`);
      expect(codeText(page(code)).join(' ')).toContain('Property ’primry’ does not exist on this type.');
    });

    it('le bouton Twoslash (forme de Node.js) garde son texte, comme avant (REG-219)', () => {
      const code = block(line('<span>new Intl.</span><span><button class="twoslash-hover">Locale</button></span><span>(’fr-CH’);</span>'));
      expect(codeText(page(code))).toEqual(['new Intl.Locale(’fr-CH’);']);
    });

    it('hors du code, un bloc de même classe n’est pas touché', () => {
      const out = extractArticle(URL_, page(`<p><span class="twoslash-hover"><span class="twoslash-popup-container">${sentence(9, 'Encadré')}</span>mot</span></p>`))!.content;
      expect(textOf(out)).toContain(sentence(9, 'Encadré'));
    });
  });

  // ── MIN-15 : les adresses e-mail protégées par Cloudflare ────────────
  // servo.org : `<a href="/cdn-cgi/l/email-protection#…"><span class="__cf_email__"
  // data-cfemail="…">[email protected]</span></a>` ; le script qui la décode
  // ne tourne pas dans l'extrait.
  describe(`${prefix}adresse e-mail protégée par Cloudflare (servo.org)`, () => {
    const cf = (address: string, text = '[email&#160;protected]', data = cloudflareEncoded(address)) =>
      `<a href="/cdn-cgi/l/email-protection#${data}"><span class="__cf_email__" data-cfemail="${data}">${text}</span></a>`;
    const page = (inner: string) => doc(`<article><h1>Le titre de l’article</h1>${paragraphs(1, 3)}<p>${sentence(7, 'Contact')} Écrivez-nous à ${inner}.</p>${paragraphs(4, 3)}</article>`);
    const text = (inner: string) => textOf(extractArticle(URL_, page(inner))!.content);

    it('l’adresse se lit en clair, à sa place (servo.org)', () => {
      const out = text(cf('join@servo.org'));
      expect(out).toContain('Écrivez-nous à join@servo.org.');
      expect(out).not.toContain('protected');
    });

    it('une adresse accentuée ou longue se décode aussi', () => {
      expect(text(cf('rédaction.équipe+lettres@sous-domaine.exemple.org'))).toContain('Écrivez-nous à rédaction.équipe+lettres@sous-domaine.exemple.org.');
    });

    // Formes qui pourraient casser.
    it('une adresse ordinaire (`mailto:`) ne change pas', () => {
      expect(text('<a href="mailto:contact@example.org">contact@example.org</a>')).toContain('Écrivez-nous à contact@example.org.');
    });

    it('un codage malformé (impair, non hexadécimal, vide) laisse le texte tel quel', () => {
      for (const data of ['5a3', 'zz10', '']) expect(text(cf('x@example.org', '[email&#160;protected]', data)), data).toContain('[email protected]');
    });

    it('un décodage qui n’est pas une adresse (balisage, caractère de contrôle) laisse le texte tel quel, jamais du HTML', () => {
      for (const fake of ['<img src=x onerror=alert(1)>@example.org', 'a\u0007b@example.org', 'pas une adresse']) {
        const out = extractArticle(URL_, page(cf(fake)))!.content;
        expect(textOf(out), fake).toContain('[email protected]');
        expect(out).not.toContain('onerror');
      }
    });

    it('le texte « [email protected] » écrit par l’auteur, sans codage, reste', () => {
      expect(text('<code>[email protected]</code>')).toContain('Écrivez-nous à [email protected].');
    });
  });

  // ── MIN-16 : deux informations d'en-tête collées sans espace ─────────
  // La garde remettait côte à côte, sans rien entre eux, des éléments en
  // ligne que la page séparait (deux blocs, ou une marge) : « November 6,
  // 202623 minute read » (Cloudflare), « |insightsNovember 05, 2026 »
  // (Tailscale), la date et la durée de lecture de Zoomit. Frandroid écrit sa
  // date deux fois, l'une masquée selon la taille d'écran (Bulma).
  describe(`${prefix}garde de non-perte — des éléments d’en-tête remis côte à côte (Cloudflare, Tailscale, Frandroid)`, () => {
    const s = (word: string) => `${word} : une phrase inventée assez longue pour être suivie par la garde de non-perte, et assez fournie pour que le corps lu dépasse le seuil de Readability.`;
    const p = (word: string) => `<p>${s(word)}</p>`;
    const body = `${p('Corps un')}${p('Corps deux')}${p('Corps trois')}`;
    const page = (header: string) => `<!doctype html><html><head><title>Le titre du billet</title></head><body><main><article>${header}<div class="post">${body}</div></article></main></body></html>`;
    const guard = (header: string) => textOf(guardForTests({ page: page(header), result: result(body), title: 'Le titre du billet', base: 'https://example.com/blog/billet' }).content);

    it('la date et la durée de lecture, deux blocs de la page, ne se collent pas (Cloudflare)', () => {
      const text = guard('<div class="header"><time class="date">November 6, 2026</time><h1>Le titre du billet</h1><div class="flex gap-x-3"><div><span><svg aria-hidden="true"></svg></span><span>23 minute read</span></div></div></div>');
      expect(text).toContain('November 6, 2026 23 minute read');
    });

    it('des éléments en ligne séparés par une marge ne se collent pas (Tailscale)', () => {
      const text = guard('<div class="hero"><div class="meta"><a href="/blog"><span>Blog</span></a><span class="mx-3">|</span><span class="capitalize">insights</span><span class="ml-3">November 05, 2026</span></div><h1>Le titre du billet</h1></div>');
      expect(text).toContain('| insights November 05, 2026');
    });

    it('la date que Bulma ne montre que sur téléphone (`is-hidden-tablet`, à côté de sa jumelle `is-hidden-mobile`) ne double pas la date (Frandroid)', () => {
      const text = guard('<h1>Le titre du billet</h1><div class="post-header-meta"><time datetime="2026-11-07T09:05:19+01:00"><span class="is-hidden-mobile">07 novembre 2026</span><span class="is-hidden-tablet">07/11/2026</span> • 09:05</time></div>');
      expect(text).toContain('07 novembre 2026 • 09:05');
      expect(text).not.toContain('07/11/2026');
    });

    // Formes qui pourraient casser.
    it('un texte que Bulma ne montre que sur téléphone, sans jumelle, reste', () => {
      const text = guard(`<h1>Le titre du billet</h1><div class="chapo"><p class="is-hidden-tablet">${s('Chapeau du téléphone')}</p></div>`);
      expect(text).toContain(s('Chapeau du téléphone'));
    });

    it('un mot écrit en deux `<span>` dans un bloc remis reste d’un seul tenant', () => {
      const text = guard('<h1>Le titre du billet</h1><p class="chapo"><span class="a">Fri</span><span class="b">RSS</span> lit les flux et les articles de son lecteur, sans rien perdre en route.</p>');
      expect(text).toContain('FriRSS lit les flux');
    });

    it('les blocs remis gardent leur texte exact (un chapeau, une légende)', () => {
      const out = guardForTests({ page: page(`<h1>Le titre du billet</h1><p class="chapo">${s('Chapeau')}</p><figure><img src="/une.jpg" width="1200" height="800" alt=""><figcaption>Une légende inventée, assez longue pour compter.</figcaption></figure>`), result: result(body), title: 'Le titre du billet', base: 'https://example.com/blog/billet' }).content;
      expect(out).toContain(`<p>${s('Chapeau')}</p>`);
      expect(out).toContain('<figcaption>Une légende inventée, assez longue pour compter.</figcaption>');
    });

    // Relecture (M-2) : deux éléments voisins dans la page, sans marge ni écart entre eux, restent collés.
    it('un prix ou un mot écrit en deux `<span>` voisins, remis chacun, reste d’un seul tenant', () => {
      const text = guard('<div class="hero"><h1>Le titre du billet</h1><div class="price"><span class="int">12</span><span class="dec">,99 €</span></div><div class="deal"><span class="dc">L</span><span>ightning deal ends tonight</span></div></div>');
      expect(text).toContain('12,99 €');
      expect(text).toContain('Lightning deal ends tonight');
    });

    it('deux nombres dans deux éléments voisins ne font pas un seul nombre (prix, ancien prix et remise de The Verge)', () => {
      const text = guard('<div class="hero"><h1>Le titre du billet</h1><div class="gc3ws2q"><span class="gc3ws2t">$<!-- -->1600</span><span class="gc3ws2u">$<!-- -->1900</span><span class="gc3ws2v">16<!-- -->% off</span></div></div>');
      expect(text).toContain('$1600 $1900 16% off');
    });

    it('deux éléments voisins séparés par une marge ou un écart (Tailwind, Bootstrap) restent séparés', () => {
      const text = guard('<div class="hero"><h1>Le titre du billet</h1><div class="meta"><span>Lecture</span><span class="ms-2">5 min</span></div><div class="flex gap-2"><span>Signé</span><span>Camille</span></div></div>');
      expect(text).toContain('Lecture 5 min');
      expect(text).toContain('Signé Camille');
    });

    it('la date d’un seul tenant, dans un seul élément, ne change pas', () => {
      const text = guard('<h1>Le titre du billet</h1><div class="post-meta"><time datetime="2026-11-07">Publié le 07/11/2026 à 09:05</time></div>');
      expect(text).toContain('Publié le 07/11/2026 à 09:05');
    });
  });

  // ── 1.12.0, n° 1 : un paragraphe `aria-hidden` que la page montre ───
  // Tom's Hardware marque chaque paragraphe après le troisième
  // `<p aria-hidden="true" class="kiosq-b">` (le compteur d'articles de son
  // mur payant) et les montre. Readability tient `aria-hidden` pour
  // « invisible » et la garde ne les remettait jamais : l'article complet
  // s'arrêtait après trois paragraphes (campagne 1.12.0).
  describe(`${prefix}garde de non-perte — un paragraphe \`aria-hidden\` que la page montre (Tom's Hardware)`, () => {
    const lead = paragraphs(1, 3, 'Visible');
    const shown = (n: number, extra = '') => `<p aria-hidden="true" class="kiosq-b"${extra}>${sentence(n, 'Masqué aux lecteurs d’écran')} ${sentence(n + 100, 'Masqué aux lecteurs d’écran')}</p>`;
    const page = (inner: string) => doc(`<article><h1>Le titre de l’article</h1><div class="article-body">${inner}</div></article>`);
    const textAfter = (inner: string) => textOf(extractArticle(URL_, page(inner))!.content);

    it('les paragraphes qui suivent, marqués `aria-hidden` mais montrés, reviennent dans l’ordre, une fois chacun (Tom’s Hardware)', () => {
      const text = textAfter(`${lead}${shown(1)}${shown(2)}${shown(3)}`);
      let from = text.indexOf(sentence(3, 'Visible'));
      expect(from).toBeGreaterThan(-1);
      for (const n of [1, 2, 3]) {
        const at = text.indexOf(sentence(n, 'Masqué aux lecteurs d’écran'));
        expect(at, `paragraphe ${n}`).toBeGreaterThan(from);
        expect(occurrences(text, sentence(n, 'Masqué aux lecteurs d’écran'))).toBe(1);
        from = at;
      }
    });

    // Relecture : remis avec son `aria-hidden`, le paragraphe restait muet pour un lecteur d’écran (VoiceOver).
    it('un paragraphe remis ne garde pas `aria-hidden` : un lecteur d’écran le lit', () => {
      const html = extractArticle(URL_, page(`${lead}${shown(1)}${shown(2)}`))!.content;
      expect(textOf(html)).toContain(sentence(2, 'Masqué aux lecteurs d’écran'));
      expect(all(html, '[aria-hidden]')).toHaveLength(0);
    });

    it('un paragraphe `aria-hidden` au milieu du corps revient à sa place', () => {
      const text = textAfter(`${lead}${shown(1)}${paragraphs(10, 3, 'Visible')}`);
      expect(text.indexOf(sentence(1, 'Masqué aux lecteurs d’écran'))).toBeGreaterThan(text.indexOf(sentence(3, 'Visible')));
      expect(text.indexOf(sentence(1, 'Masqué aux lecteurs d’écran'))).toBeLessThan(text.indexOf(sentence(10, 'Visible')));
    });

    // Formes qui pourraient casser : ce que la page masque vraiment, ou qui n'est pas du texte.
    it('un bloc `aria-hidden` qui porte des paragraphes (copie d’un carrousel, fenêtre fermée) ne revient pas', () => {
      const clone = `<div class="slide slick-cloned" aria-hidden="true"><p>${sentence(1, 'Copie du carrousel')} ${sentence(2, 'Copie du carrousel')}</p></div>`;
      expect(textAfter(`${lead}${clone}${paragraphs(10, 3, 'Visible')}`)).not.toContain(sentence(1, 'Copie du carrousel'));
    });

    it('un paragraphe `aria-hidden` que la page masque aussi autrement (`hidden`, `display: none`, `sr-only`) ne revient pas', () => {
      for (const extra of [' hidden', ' style="display: none"']) {
        expect(textAfter(`${lead}${shown(1, extra)}${paragraphs(10, 3, 'Visible')}`), extra).not.toContain(sentence(1, 'Masqué aux lecteurs d’écran'));
      }
      const srOnly = `<p aria-hidden="true" class="sr-only">${sentence(1, 'Masqué aux lecteurs d’écran')}</p>`;
      expect(textAfter(`${lead}${srOnly}${paragraphs(10, 3, 'Visible')}`)).not.toContain(sentence(1, 'Masqué aux lecteurs d’écran'));
    });

    it('une citation mise en exergue `aria-hidden`, qui reprend une phrase du corps, ne la double pas', () => {
      const pull = `<p aria-hidden="true" class="pullquote">${sentence(11, 'Visible')}</p>`;
      expect(occurrences(textAfter(`${lead}${pull}${paragraphs(10, 3, 'Visible')}`), sentence(11, 'Visible'))).toBe(1);
    });

    it('un court texte `aria-hidden` sans phrase (icône, puces décoratives) ne revient pas', () => {
      const text = textAfter(`${lead}<p aria-hidden="true">arrow_forward</p><p aria-hidden="true">• • •</p>${paragraphs(10, 3, 'Visible')}`);
      expect(text).not.toContain('arrow_forward');
      expect(text).not.toContain('• • •');
    });

    it('une icône `aria-hidden` posée dans un paragraphe remis n’y entre pas (`material-icons`)', () => {
      const withIcon = `<p aria-hidden="true">${sentence(1, 'Masqué aux lecteurs d’écran')} <span class="material-icons" aria-hidden="true">open_in_new</span></p>`;
      const text = textAfter(`${lead}${withIcon}${paragraphs(10, 3, 'Visible')}`);
      expect(text).toContain(sentence(1, 'Masqué aux lecteurs d’écran'));
      expect(text).not.toContain('open_in_new');
    });

    // Campagne 1.12.0-r2 : Tom's Hardware marque aussi la publication Bluesky
    // citée (`<blockquote class="bluesky-embed kiosq-b" aria-hidden="true">`),
    // et elle disparaissait de l'article complet.
    const bluesky = (extra = '', inner = `<p lang="en">${sentence(1, 'Publication citée')}</p>— @auteur.bsky.social (<a href="https://bsky.app/profile/auteur">@auteur</a>) <a href="https://bsky.app/profile/auteur/post/1">2026-12-21</a>`) =>
      `<blockquote class="bluesky-embed kiosq-b" cite="https://bsky.app/profile/auteur/post/1" aria-hidden="true"${extra}>${inner}</blockquote>`;
    it('la publication Bluesky citée, marquée `aria-hidden` comme les paragraphes qui l’entourent, revient à sa place, une fois, lisible (Tom’s Hardware)', () => {
      const html = extractArticle(URL_, page(`${lead}${shown(1)}${bluesky()}${shown(2)}${shown(3)}`))!.content;
      const text = textOf(html);
      const at = text.indexOf(sentence(1, 'Publication citée'));
      expect(at).toBeGreaterThan(text.indexOf(sentence(1, 'Masqué aux lecteurs d’écran')));
      expect(at).toBeLessThan(text.indexOf(sentence(2, 'Masqué aux lecteurs d’écran')));
      expect(occurrences(text, sentence(1, 'Publication citée'))).toBe(1);
      expect(all(html, 'blockquote')).toHaveLength(1);
      expect(all(html, '[aria-hidden]')).toHaveLength(0);
    });

    // Formes qui pourraient casser : une citation que la page masque vraiment, ou qui n'est pas du texte d'article.
    // Campagne 1.12.0-r2 : linkedom rend `display: none !important` tel quel, et le serveur remettait ce paragraphe ; le navigateur, non.
    it('un paragraphe `aria-hidden` masqué par `display: none !important` ou `DISPLAY: NONE` ne revient pas, des deux côtés ; `display: block !important`, si', () => {
      for (const style of ['display: none !important', 'DISPLAY: NONE', 'visibility: hidden !important', 'VISIBILITY:HIDDEN']) {
        expect(textAfter(`${lead}${shown(1, ` style="${style}"`)}${paragraphs(10, 3, 'Visible')}`), style).not.toContain(sentence(1, 'Masqué aux lecteurs d’écran'));
      }
      expect(textAfter(`${lead}${shown(1, ' style="display: block !important"')}${paragraphs(10, 3, 'Visible')}`)).toContain(sentence(1, 'Masqué aux lecteurs d’écran'));
    });

    it('une citation `aria-hidden` sans paragraphe `aria-hidden` montré à côté (diapositive d’un carrousel de témoignages) ne revient pas', () => {
      const slide = (n: number, hidden: boolean) => `<blockquote class="testimonial"${hidden ? ' aria-hidden="true"' : ''}><p>${sentence(n, 'Témoignage du carrousel')}</p></blockquote>`;
      const text = textAfter(`${lead}${slide(1, false)}${slide(2, true)}${slide(3, true)}${paragraphs(10, 3, 'Visible')}`);
      expect(text).not.toContain(sentence(2, 'Témoignage du carrousel'));
      expect(text).not.toContain(sentence(3, 'Témoignage du carrousel'));
    });

    it('une citation `aria-hidden` que la page masque aussi autrement (`hidden`, `display: none`, `sr-only`) ne revient pas', () => {
      for (const extra of [' hidden', ' style="display: none"']) {
        expect(textAfter(`${lead}${shown(1)}${bluesky(extra)}${shown(2)}`), extra).not.toContain(sentence(1, 'Publication citée'));
      }
      const srOnly = bluesky().replace('class="bluesky-embed kiosq-b"', 'class="sr-only"');
      expect(textAfter(`${lead}${shown(1)}${srOnly}${shown(2)}`)).not.toContain(sentence(1, 'Publication citée'));
    });

    it('une citation `aria-hidden` dans un bloc que la page masque (copie d’un carrousel) ne revient pas', () => {
      const clone = `<div class="slide slick-cloned" aria-hidden="true">${shown(5)}${bluesky()}</div>`;
      expect(textAfter(`${lead}${shown(1)}${clone}${shown(2)}`)).not.toContain(sentence(1, 'Publication citée'));
    });

    it('une citation `aria-hidden` sans phrase (des guillemets décoratifs) ne revient pas', () => {
      const text = textAfter(`${lead}${shown(1)}${bluesky('', '« »')}${shown(2)}`);
      expect(text).not.toContain('« »');
    });

    it('une citation mise en exergue `aria-hidden`, qui reprend une phrase du corps, ne la double pas', () => {
      const pull = bluesky('', `<p>${sentence(1, 'Masqué aux lecteurs d’écran')}</p>`);
      expect(occurrences(textAfter(`${lead}${shown(1)}${pull}${shown(2)}`), sentence(1, 'Masqué aux lecteurs d’écran'))).toBe(1);
    });
  });

  // ── 1.12.0, n° 2 : un intertitre écrit dans son ancre `aria-hidden` ──
  // JFrog Research : `<h2 id="key-points"><a href="#key-points"
  // aria-hidden="true" tabindex="-1">Key points</a></h2>`. Readability retire
  // le lien, `aria-hidden`, et l'intertitre reste vide : 38 sur 38 (campagne
  // 1.12.0). Le texte de l'intertitre, que la page montre, est tout entier
  // dans l'ancre qui mène à lui.
  describe(`${prefix}un intertitre écrit dans son ancre \`aria-hidden\` (JFrog Research)`, () => {
    const page = (inner: string) => doc(`<article><h1>Le titre de l’article</h1><div class="post-content">${inner}</div></article>`);
    const out = (inner: string) => extractArticle(URL_, page(inner))!.content;
    const headings = (html: string) => all(html, 'h2, h3').map((h) => norm(h.textContent));
    const anchored = (id: string, text: string, tag = 'h2') => `<${tag} id="${id}"><a href="#${id}" aria-hidden="true" tabindex="-1">${text}</a></${tag}>`;

    it('chaque intertitre garde son texte, à sa place, une fois (JFrog Research)', () => {
      const html = out(`${anchored('key-points', 'Key points')}${paragraphs(1, 2)}${anchored('the-lure', 'The lure')}${paragraphs(3, 2)}${anchored('the-hot-list', 'The Hot list', 'h3')}${paragraphs(5, 2)}`);
      expect(headings(html)).toEqual(['Key points', 'The lure', 'The Hot list']);
      const text = textOf(html);
      expect(text.indexOf('The lure')).toBeGreaterThan(text.indexOf(sentence(2, 'Paragraphe')));
      expect(text.indexOf('The lure')).toBeLessThan(text.indexOf(sentence(3, 'Paragraphe')));
    });

    // Formes qui pourraient casser : les ancres décoratives d'un intertitre.
    it('l’icône d’ancre `aria-hidden` posée avant le texte (GitHub) n’ajoute rien, et l’intertitre garde son texte', () => {
      const html = out(`<h2 id="usage"><a aria-hidden="true" class="anchor" href="#usage"><svg viewBox="0 0 16 16"><path d="M0 0h16"></path></svg></a>Usage of the tool</h2>${paragraphs(1, 3)}`);
      expect(headings(html)).toEqual(['Usage of the tool']);
    });

    it('le « # » ou le « ¶ » d’ancre `aria-hidden` après le texte n’entre pas dans l’intertitre', () => {
      const html = out(`<h2 id="usage">Usage of the tool<a aria-hidden="true" href="#usage">#</a></h2>${paragraphs(1, 3)}<h2 id="notes">Release notes <a aria-hidden="true" href="#notes">¶</a></h2>${paragraphs(4, 3)}`);
      expect(headings(html)).toEqual(['Usage of the tool', 'Release notes']);
    });

    it('un intertitre `aria-hidden` qui mène à une autre page (une carte en double) ne revient pas', () => {
      const html = out(`${paragraphs(1, 3)}<h3><a aria-hidden="true" tabindex="-1" href="/un-autre-billet">Un autre billet du même blog, au titre long</a></h3>${paragraphs(4, 3)}`);
      expect(textOf(html)).not.toContain('Un autre billet du même blog, au titre long');
    });

    it('un intertitre d’ancre dans un bloc que la page masque (`aria-hidden`, `hidden`) ne revient pas', () => {
      const html = out(`${paragraphs(1, 3)}<div aria-hidden="true">${anchored('copie', 'Copie masquée du sommaire')}</div><div hidden>${anchored('autre', 'Autre copie masquée')}</div>${paragraphs(4, 3)}`);
      expect(textOf(html)).not.toContain('Copie masquée du sommaire');
      expect(textOf(html)).not.toContain('Autre copie masquée');
    });

    // Campagne 1.12.0-r2 : le texte de l'intertitre était relu pour chaque ancre (16 000 ancres : 20 s ; 8 000 : 5 s).
    // Mesuré en caractères de texte lus, pas en millisecondes : une durée dépend de la machine (la CI a mis 4,2 s pour une borne de 4 s).
    it('un intertitre de milliers d’ancres `aria-hidden` ne coûte pas le carré de leur nombre', () => {
      const page = (n: number) => `${paragraphs(1, 3)}<h2 id="x">${Array.from({ length: n }, (_, i) => `<a href="#a${i}" aria-hidden="true">${i}</a>`).join('')}</h2>${paragraphs(4, 3)}`;
      const read = (n: number) => { const html = page(n); return charsRead(() => out(html)); };
      const small = read(800);
      const big = read(1600);
      expect(small).toBeGreaterThan(0);
      // Linéaire : à peu près le double ; au carré (le texte de l’intertitre relu pour chaque ancre) : le quadruple.
      expect(big).toBeLessThan(small * 3);
    }, 60000);

    // Campagne 1.12.0-r2 : Readability rendait l'ancre absolue, et l'intertitre ouvrait la source dans un nouvel onglet.
    it('l’ancre d’un intertitre vers lui-même est déroulée : l’intertitre garde son texte, sans lien (JFrog, Tailscale, Node.js)', () => {
      const html = out(`${anchored('key-points', 'Key points')}${paragraphs(1, 2)}<h2 id="ts98"><a class="header-link" href="#ts98">TS98<svg viewBox="0 0 24 24"><path d="M0 0h24"></path></svg></a></h2>${paragraphs(3, 2)}<h3><a id="cve" href="#cve">CVE-0000-0001 (High)</a></h3>${paragraphs(5, 2)}`);
      expect(headings(html)).toEqual(['Key points', 'TS98', 'CVE-0000-0001 (High)']);
      expect(all(html, 'h2 a, h3 a')).toHaveLength(0);
    });

    it('un lien du texte vers un intertitre de l’article reste dans la page (`#id`)', () => {
      const html = out(`${anchored('the-lure', 'The lure')}${paragraphs(1, 2)}<p>${sentence(3, 'Paragraphe')} Voir <a href="#the-lure">la section sur l’appât</a> plus haut.</p>${paragraphs(5, 2)}`);
      expect(all(html, 'a').map((a) => a.getAttribute('href'))).toEqual(['#the-lure']);
    });

    // Formes qui pourraient casser : des liens qui mènent vraiment ailleurs.
    it('un lien vers une autre page, une autre adresse de la même page, ou une ancre absente du résultat mène à la source', () => {
      const html = out(`${paragraphs(1, 2)}<p>${sentence(3, 'Paragraphe')} Voir <a href="/autre-billet#the-lure">un autre billet</a>, <a href="?page=2#suite">la page deux</a> et <a href="#commentaires">les commentaires</a>.</p>${paragraphs(5, 2)}`);
      expect(all(html, 'a').map((a) => a.getAttribute('href'))).toEqual(['https://example.com/autre-billet#the-lure', 'https://example.com/page?page=2#suite', 'https://example.com/page#commentaires']);
    });

    // Relecture (1.12.0-r2) : Home Assistant écrit `<h2>… <a name="x" href="#x"></a></h2>` ; déroulée, l'ancre emportait la cible des 47 liens du sommaire.
    it('déroulée, l’ancre d’un intertitre laisse sa cible : chaque lien `#…` de l’article a encore la sienne (Home Assistant)', () => {
      const ha = (id: string, text: string) => `<h2>${text} <a class="title-link" name="${id}" href="#${id}"></a></h2>`;
      const toc = '<ul><li><a href="#welcome-to-the-marketplace">Welcome to the Marketplace</a></li><li><a href="#other-noteworthy-changes">Other noteworthy changes</a></li></ul>';
      const html = out(`${paragraphs(1, 2)}${toc}${paragraphs(3, 2)}${ha('welcome-to-the-marketplace', 'Welcome to the Marketplace')}<p>${sentence(5, 'Paragraphe')} See <a href="#welcome-to-the-marketplace">the new Marketplace</a>.</p>${paragraphs(6, 2)}<h3 id="deja">Other <a id="other-noteworthy-changes" href="#other-noteworthy-changes">noteworthy changes</a></h3>${paragraphs(8, 2)}`);
      const targets = new Set(all(html, '[id]').map((e) => e.getAttribute('id')));
      const inPage = all(html, 'a[href^="#"]').map((a) => a.getAttribute('href')!.slice(1));
      expect(inPage.length).toBeGreaterThanOrEqual(2);
      for (const id of inPage) expect(targets.has(id), id).toBe(true);
      expect(all(html, 'h2 a, h3 a')).toHaveLength(0);
      expect(headings(html)).toEqual(expect.arrayContaining(['Welcome to the Marketplace', 'Other noteworthy changes']));
    });

    it('un intertitre qui mène à une autre page reste un lien', () => {
      const html = out(`${paragraphs(1, 2)}<h2 id="suite"><a href="/suite#suite">La suite de l’enquête</a></h2>${paragraphs(3, 2)}`);
      expect(all(html, 'h2 a').map((a) => a.getAttribute('href'))).toEqual(['https://example.com/suite#suite']);
    });

    it('une ancre `aria-hidden` sans lettre ni chiffre, seule dans son intertitre, n’y entre pas', () => {
      const html = out(`${paragraphs(1, 3)}<h2 id="x"><a aria-hidden="true" href="#x">#</a></h2>${paragraphs(4, 3)}`);
      expect(textOf(html)).not.toMatch(/(^|\s)#(\s|$)/);
    });
  });

  // ── 1.12.0, n° 3 : le texte réservé aux lecteurs d'écran d'un lien ───
  // OpenAI : `<a href="…">code-to-video benchmark<span class="sr-only">(opens
  // in a new window)</span></a>` ; ce texte, que la page ne montre pas,
  // portait la part des liens du paragraphe à 51,6 %, au-dessus de la moitié :
  // la garde le tenait pour un bloc de liens et ne le remettait pas
  // (campagne 1.12.0).
  describe(`${prefix}garde de non-perte — le texte réservé aux lecteurs d’écran ne compte pas dans la part des liens (OpenAI)`, () => {
    const s = (word: string) => `${word} : une phrase inventée assez longue pour être suivie par la garde de non-perte, et assez fournie pour que le corps lu dépasse le seuil de Readability.`;
    const p = (word: string) => `<p>${s(word)}</p>`;
    const page = (inner: string) => `<!doctype html><html><head><title>Le titre du billet</title></head><body><main><article><h1>Le titre du billet</h1>${inner}</article></main></body></html>`;
    const around = (block: string) => `${p('Avant un')}${p('Avant deux')}${block}${p('Après un')}${p('Après deux')}`;
    const kept = result(`${p('Avant un')}${p('Avant deux')}${p('Après un')}${p('Après deux')}`);
    const guard = (block: string) => textOf(guardForTests({ page: page(around(block)), result: kept, title: 'Le titre du billet', base: 'https://example.com/blog/billet' }).content);
    const newWindow = '<span class="sr-only">(opens in a new window)</span>';

    it('la phrase dont un lien porte « (opens in a new window) » revient, sans ce texte (OpenAI)', () => {
      const text = guard(`<p>GPT-Ada sets a new high on Higgsfield’s new <a href="https://example.org/arena">code-to-video benchmark${newWindow}</a>:</p>`);
      expect(text).toContain('GPT-Ada sets a new high on Higgsfield’s new code-to-video benchmark');
      expect(text).not.toContain('(opens in a new window)');
    });

    // Formes qui pourraient casser : de vrais blocs de liens.
    it('une liste de liens dont chacun porte « (opens in a new window) » reste un bloc de liens', () => {
      const list = `<ul>${[1, 2, 3].map((n) => `<li><a href="/billet-${n}">Un billet voisin numéro ${n} au titre assez long${newWindow}</a></li>`).join('')}</ul>`;
      expect(guard(list)).not.toContain('Un billet voisin numéro 1');
    });

    it('un fil d’Ariane précédé de « Vous êtes ici : » réservé aux lecteurs d’écran reste un bloc de liens', () => {
      expect(guard('<p><span class="sr-only">Vous êtes ici :</span> <a href="/">Accueil du site inventé</a> › <a href="/rubrique">Rubrique inventée du site</a></p>')).not.toContain('Accueil du site inventé');
    });

    it('un paragraphe dont le texte montré est surtout un lien reste un bloc de liens', () => {
      expect(guard('<p>Lire aussi : <a href="/autre">Un autre billet du même blog, au titre bien plus long que le reste</a></p>')).not.toContain('Un autre billet du même blog');
    });

    it('un lien d’évitement fait seulement de texte réservé aux lecteurs d’écran ne revient pas', () => {
      expect(guard('<p><a href="#main"><span class="sr-only">Aller directement au contenu principal de la page</span></a></p>')).not.toContain('Aller directement au contenu principal');
    });
  });

  // ── 1.12.0-r2 : un intertitre que Readability écarte, cité plus bas ──
  // Tailscale « Hack Week 2026 » : `<h2 id="slack-signals-rss">` ; Readability
  // écarte l'intertitre (« rss » est un mot « improbable » de son id), et la
  // garde le tenait pour lu, son texte se lisant dans le paragraphe suivant
  // (« the “Slack Signals RSS” skill »). Le titre de la section manquait, sa
  // section se lisait comme la suite de la précédente (campagne 1.12.0-r2).
  describe(`${prefix}garde de non-perte — un intertitre du corps que Readability écarte et que le texte cite (Tailscale)`, () => {
    const page = (inner: string) => doc(`<article><h1>Le titre de l’article</h1><div class="post-body">${inner}</div></article>`);
    const cites = (n: number) => `<p>${sentence(n, 'Paragraphe')} On Aperture chat, Ashley started a new chat with the “Slack Signals RSS” skill active.</p>`;
    const dropped = '<h2 id="slack-signals-rss"><a class="header-link" href="#slack-signals-rss">Slack Signals “RSS”<svg viewBox="0 0 24 24"><path d="M0 0h24"></path></svg></a></h2>';
    const headings = (html: string) => all(html, 'h2, h3').map((h) => norm(h.textContent));

    it('l’intertitre revient à sa place, une fois, même cité dans le paragraphe qui le suit (Tailscale)', () => {
      const html = extractArticle(URL_, page(`<h2 id="ts98">TS98</h2>${paragraphs(1, 3)}${dropped}${paragraphs(10, 1)}${cites(11)}<h2 id="derp">DERP flow visibility</h2>${paragraphs(20, 3)}`))!.content;
      expect(headings(html)).toEqual(['TS98', 'Slack Signals “RSS”', 'DERP flow visibility']);
      const text = textOf(html);
      expect(text.indexOf('Slack Signals “RSS”')).toBeGreaterThan(text.indexOf(sentence(3, 'Paragraphe')));
      expect(text.indexOf('Slack Signals “RSS”')).toBeLessThan(text.indexOf(sentence(10, 'Paragraphe')));
    });

    // Formes qui pourraient casser : un intertitre déjà là, ou qui n'est pas du corps.
    it('un intertitre que Readability garde, cité plus bas, ne revient pas une seconde fois (même écrit avec des balises en ligne)', () => {
      for (const heading of ['<h2 id="slack-signals">Slack Signals “RSS”</h2>', '<h2 id="slack-signals">Slack <em>Signals</em> “RSS”</h2>']) {
        const html = extractArticle(URL_, page(`${paragraphs(1, 3)}${heading}${paragraphs(10, 1)}${cites(11)}${paragraphs(20, 3)}`))!.content;
        expect(headings(html), heading).toEqual(['Slack Signals “RSS”']);
      }
    });

    it('un intertitre écarté avant le corps (une rubrique) dont le mot se lit dans le texte ne revient pas', () => {
      const html = extractArticle(URL_, doc(`<article><div class="kicker"><h2 class="rubrique-rss">Analyse</h2></div><h1>Le titre de l’article</h1><div class="post-body">${paragraphs(1, 3)}<p>${sentence(4, 'Paragraphe')} Une analyse de plus, écrite pour ce test.</p>${paragraphs(10, 3)}</div></article>`))!.content;
      expect(headings(html)).not.toContain('Analyse');
    });

    it('un intertitre écarté après le corps (« Share », « Related ») dont les mots se lisent dans le texte ne revient pas', () => {
      const html = extractArticle(URL_, page(`${paragraphs(1, 3)}<p>${sentence(4, 'Paragraphe')} Share this with the related team, please.</p><div class="social-share"><h3 class="share-title">Share</h3></div><div class="related-posts"><h3>Related</h3></div>`))!.content;
      expect(headings(html)).not.toContain('Share');
      expect(headings(html)).not.toContain('Related');
    });

    it('un intertitre du corps qui mène à une autre page (une carte), ou que la page masque, ne revient pas', () => {
      const card = '<h3 id="rss-card"><a href="/un-autre-billet">Slack Signals</a></h3>';
      const hidden = '<div aria-hidden="true"><h2 id="copie-rss">Copie masquée</h2></div>';
      const html = extractArticle(URL_, page(`${paragraphs(1, 3)}${card}${hidden}<p>${sentence(4, 'Paragraphe')} Slack Signals and its copie masquée are cited here.</p>${paragraphs(10, 3)}`))!.content;
      expect(headings(html)).toEqual([]);
    });

    it('garde seule : un intertitre du trou que le résultat cite seulement dans un paragraphe revient ; un intertitre que le résultat porte ailleurs tel quel, non', () => {
      const body = `${paragraphs(1, 2)}<h2 class="t">Slack Signals “RSS”</h2>${cites(5)}${paragraphs(10, 2)}`;
      const kept = result(`${paragraphs(1, 2)}${cites(5)}${paragraphs(10, 2)}`);
      const out = guardForTests({ page: page(body), result: kept, title: 'Le titre de l’article', base: URL_ }).content;
      expect(headings(out)).toEqual(['Slack Signals “RSS”']);
      const withToc = result(`<ul><li>Slack Signals “RSS”</li></ul>${paragraphs(1, 2)}${cites(5)}${paragraphs(10, 2)}`);
      expect(headings(guardForTests({ page: page(body), result: withToc, title: 'Le titre de l’article', base: URL_ }).content)).toEqual([]);
    });

    it('garde seule : le titre d’une mise à jour d’un direct, cité par son texte, revient avant lui (Frandroid)', () => {
      const update = (n: number, name: string) => `<div class="live__update"><div class="live__update-header"><time>17:${n}</time><h2 class="live__update-title">${name}</h2></div><div class="live__update-content"><p>Le ${name} est en promotion, ${sentence(n, 'Mise à jour')}</p></div></div>`;
      const body = `${paragraphs(1, 2)}${update(40, 'Dreame Matrix10 Pro')}${update(31, 'Nintendo Switch Lite')}${paragraphs(10, 2)}`;
      const kept = result(`${paragraphs(1, 2)}<p>Le Dreame Matrix10 Pro est en promotion, ${sentence(40, 'Mise à jour')}</p><p>Le Nintendo Switch Lite est en promotion, ${sentence(31, 'Mise à jour')}</p>${paragraphs(10, 2)}`);
      const out = guardForTests({ page: page(body), result: kept, title: 'Le titre de l’article', base: URL_ }).content;
      expect(headings(out)).toEqual(['Dreame Matrix10 Pro', 'Nintendo Switch Lite']);
      const text = textOf(out);
      expect(text.indexOf('Nintendo Switch Lite')).toBeLessThan(text.indexOf('Le Nintendo Switch Lite est en promotion'));
      expect(text.indexOf('Nintendo Switch Lite')).toBeGreaterThan(text.indexOf('Le Dreame Matrix10 Pro est en promotion'));
    });

    it('garde seule : le libellé d’une vidéo (« Watch the film »), ou un intertitre suivi d’un bloc de liens, cité dans le texte, ne revient pas (blog de Google Research)', () => {
      const video = '<div class="glue-video"><h2 class="glue-video__label">Watch the film</h2><iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe></div>';
      const links = '<h3 class="deal">Nintendo Switch Lite</h3><p><a href="https://shop.example.com/1">179 € au lieu de 229 € chez un marchand inventé</a></p>';
      const body = `${paragraphs(1, 2)}${video}${links}<p>${sentence(5, 'Paragraphe')} Watch the film, then buy a Nintendo Switch Lite.</p>${paragraphs(10, 2)}`;
      const kept = result(`${paragraphs(1, 2)}<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe><p>${sentence(5, 'Paragraphe')} Watch the film, then buy a Nintendo Switch Lite.</p>${paragraphs(10, 2)}`);
      expect(headings(guardForTests({ page: page(body), result: kept, title: 'Le titre de l’article', base: URL_ }).content)).toEqual([]);
    });
  });

  // ── 1.12.0-r2 : un bloc dont tout le texte est réservé aux lecteurs d'écran ──
  // Le bloc « Social Icons » de WordPress, après le corps, sous un intertitre
  // du gabarit du corps : `<ul class="wp-block-social-links">`, chaque lien
  // une icône et son nom en `screen-reader-text`. Sans texte montré, la liste
  // ne comptait plus comme « faite de liens » ; la section revenait, et
  // l'intertitre « Suivez-nous » restait seul en fin d'article (relecture,
  // campagne 1.12.0-r2).
  describe(`${prefix}garde de non-perte — un bloc de liens dont tout le texte est réservé aux lecteurs d’écran (WordPress « Social Icons »)`, () => {
    const h2 = (t: string) => `<h2 class="wp-block-heading">${t}</h2>`;
    const body = `${h2('Premier point')}${paragraphs(1, 3)}${h2('Second point')}${paragraphs(10, 3)}`;
    const icons = (label: (name: string) => string) => `<ul class="wp-block-social-links">${['Facebook', 'Mastodon', 'Bluesky'].map((n) => `<li class="wp-social-link"><a href="https://${n.toLowerCase()}.example/blog" class="wp-block-social-link-anchor"><svg viewBox="0 0 24 24"><path d="M0 0h24"></path></svg>${label(n)}</a></li>`).join('')}</ul>`;
    const hidden = (n: string) => `<span class="wp-block-social-link-label screen-reader-text">${n}</span>`;
    const page = (after: string) => doc(`<article><h1>Le titre de l’article</h1><div class="col"><div class="entry-content">${body}</div></div>${after}</article>`);
    const out = (after: string) => extractArticle(URL_, page(after))!.content;
    const headings = (html: string) => all(html, 'h2').map((h) => norm(h.textContent));

    it('l’intertitre « Suivez-nous » d’une liste d’icônes sociales ne s’ajoute pas, seul, en fin d’article', () => {
      const html = out(`<div class="wp-block-group">${h2('Suivez-nous')}${icons(hidden)}</div>`);
      expect(headings(html)).toEqual(['Premier point', 'Second point']);
      expect(textOf(html)).not.toContain('Suivez-nous');
    });

    // Formes qui pourraient casser : un vrai texte à côté, ou des noms montrés.
    it('les mêmes icônes, noms montrés, ne reviennent pas non plus', () => {
      expect(textOf(out(`<div class="wp-block-group">${h2('Suivez-nous')}${icons((n) => `<span class="wp-block-social-link-label">${n}</span>`)}</div>`))).not.toContain('Suivez-nous');
    });

    it('une section qui porte du texte et une liste d’icônes revient avec son texte, sans les noms réservés aux lecteurs d’écran', () => {
      const html = out(`<div class="wp-block-group">${h2('Pour aller plus loin')}${paragraphs(40, 1, 'Suite')}${icons(hidden)}</div>`);
      const text = textOf(html);
      expect(text).toContain('Pour aller plus loin');
      expect(text).toContain(sentence(40, 'Suite'));
      expect(text).not.toContain('Mastodon');
    });

    it('une phrase dont un lien porte un texte réservé aux lecteurs d’écran reste du texte (OpenAI, inchangé)', () => {
      const html = out(`<div class="wp-block-group">${h2('Pour aller plus loin')}<p>${sentence(40, 'Suite')} Voir <a href="https://example.org/doc">la documentation<span class="screen-reader-text">(opens in a new window)</span></a>.</p></div>`);
      expect(textOf(html)).toContain(sentence(40, 'Suite'));
    });
  });

  // ── 1.12.0-r2 : des restes de page avant le texte (Numerama, Smashing) ──
  // Numerama : le titre de Readability vient du `headline` JSON-LD, écrit
  // avec des entités (`l&rsquo;iPhone`) ; la garde ne reconnaissait plus le
  // `<h1>` du titre et le remettait en tête. Smashing Magazine : l'intertitre
  // « Email Newsletter » d'un encart dont le formulaire sort revenait seul,
  // avant le chapeau (campagne 1.12.0-r2).
  describe(`${prefix}garde de non-perte — des restes de page avant le texte (Numerama, Smashing Magazine)`, () => {
    const ld = (headline: string) => `<title>Le titre - Site</title><script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"${headline}"}</script>`;
    const headings = (html: string) => all(html, 'h1, h2, h3, h4').map((h) => norm(h.textContent));

    it('le `<h1>` du titre ne revient pas quand le titre de la page est écrit avec des entités (Numerama)', () => {
      const html = extractArticle(URL_, doc(`<article><div class="article-header"><div class="date">Publié le <time datetime="2026-12-23">23 décembre 2026</time></div><h1>« Disponible aujourd’hui » : l’iPhone Duo est en stock partout en France</h1></div><div class="article-content">${paragraphs(1, 4)}</div></article>`, ld('« Disponible aujourd&rsquo;hui » : l&rsquo;iPhone Duo est en stock partout en France')))!.content;
      expect(headings(html)).toEqual([]);
      expect(textOf(html)).toContain('23 décembre 2026');
    });

    it('l’intertitre « Email Newsletter » d’un encart sans son formulaire ne revient pas seul avant le texte (Smashing Magazine)', () => {
      const box = '<div class="c-garfield__nl"><h4 class="h2">Email Newsletter</h4><section class="nl-box__form"><form action="/subscribe"><input type="email" name="EMAIL"></form></section><p class="nl-box__desc"><em><a href="https://example.com/the-newsletter/">Weekly tips on front-end &amp; UX</a>.<br>Trusted.</em></p></div>';
      const summary = `<section aria-label="Quick summary">${sentence(80, 'Résumé')}</section>`;
      const page = doc(`<article><h1>Le titre de l’article</h1><div id="article__content"><ul class="meta"><li>10 min read</li><li><a href="/category/ai">AI</a></li></ul>${box}${summary}${paragraphs(1, 4)}</div></article>`);
      const kept = result(`<div id="article__content"><ul><li>10 min read</li><li><a href="https://example.com/category/ai">AI</a></li></ul>${summary}${paragraphs(1, 4)}</div>`);
      const html = guardForTests({ page, result: kept, title: 'Le titre de l’article', base: URL_ }).content;
      expect(textOf(html)).not.toContain('Email Newsletter');
      expect(textOf(html)).toContain(sentence(80, 'Résumé'));
    });

    // Formes qui pourraient casser : un titre écrit tel quel, un vrai intertitre d'en-tête.
    it('un titre avec un « & » écrit tel quel garde son `<h1>` hors de l’article, et un surtitre différent du titre revient', () => {
      const html = extractArticle(URL_, doc(`<article><div class="article-header"><p class="kicker">Analyse longue du rédacteur en chef, publiée ce matin.</p><h1>Tom &amp; Jerry reviennent au cinéma</h1></div><div class="article-content">${paragraphs(1, 4)}</div></article>`, ld('Tom & Jerry reviennent au cinéma')))!.content;
      expect(headings(html)).toEqual([]);
      expect(textOf(html)).toContain('Analyse longue du rédacteur en chef, publiée ce matin.');
    });

    it('un intertitre d’en-tête qui titre un chapeau remis revient avec lui', () => {
      const html = extractArticle(URL_, doc(`<article><h1>Le titre de l’article</h1><div class="lede"><h2 class="lede-title">L’essentiel</h2><p class="lede-text">${sentence(90, 'Chapeau')}</p></div><div class="article-content">${paragraphs(1, 4)}</div></article>`))!.content;
      const text = textOf(html);
      if (text.includes(sentence(90, 'Chapeau'))) expect(headings(html)).toContain('L’essentiel');
    });

    it('garde seule : un intertitre d’en-tête suivi d’un bloc que le résultat lit à sa place revient ; suivi de liens seulement, non', () => {
      const page = (inner: string) => doc(`<article><h1>Le titre de l’article</h1>${inner}</article>`);
      const body = paragraphs(1, 4);
      const kept = result(body);
      const withIntro = guardForTests({ page: page(`<div class="intro"><h2 class="intro-title">Introduction</h2>${body}</div>`), result: kept, title: 'Le titre de l’article', base: URL_ }).content;
      expect(headings(withIntro)).toEqual(['Introduction']);
      const withLinks = guardForTests({ page: page(`<div class="box"><h4>Email Newsletter</h4><p><a href="/newsletter">Weekly tips on front-end and UX for everyone</a></p></div>${body}`), result: kept, title: 'Le titre de l’article', base: URL_ }).content;
      expect(headings(withLinks)).toEqual([]);
    });

    it('garde seule : un intertitre d’en-tête suivi d’un lien dans la page (« Play visual tour », OpenAI) ou d’un sous-titre suivi de l’auteur et de la date revient', () => {
      const page = (inner: string) => doc(`<article><h1>Le titre de l’article</h1>${inner}</article>`);
      const body = paragraphs(1, 4);
      const kept = result(body);
      const tour = guardForTests({ page: page(`<section id="capabilities"><div class="layout"><h2 id="capabilities-title">What can Voyager models do?</h2><div><a href="#visual-tour">Play visual tour</a></div></div>${body}</section>`), result: kept, title: 'Le titre de l’article', base: URL_ }).content;
      expect(headings(tour)).toContain('What can Voyager models do?');
      const subtitle = guardForTests({ page: page(`<div class="post-header"><h3 class="subtitle">What do you think?</h3><a href="https://example.com/@auteur">Jack Clark</a><div class="date">Oct 19, 2026</div></div>${body}`), result: kept, title: 'Le titre de l’article', base: URL_ }).content;
      expect(headings(subtitle)).toContain('What do you think?');
    });
  });

  // ── 1.12.0-r2 : des textes que la page ne montre pas (OpenAI, Zoomit) ──
  // OpenAI : `<a>GDPx<span class="sr-only">(opens in a new window)</span></a>`,
  // dix fois ; Readability retire la classe et le texte s'affichait. Zoomit :
  // l'infobulle « کپی لینک » (« Copier le lien »), montrée au survol de
  // l'intertitre (`group-hover/heading:visible`), avant chaque intertitre.
  describe(`${prefix}des textes que la page ne montre pas : lecteurs d’écran dans un lien, infobulle au survol (OpenAI, Zoomit)`, () => {
    const page = (inner: string) => doc(`<article><h1>Le titre de l’article</h1><div class="post-content">${inner}</div></article>`);
    const textAfter = (inner: string) => textOf(extractArticle(URL_, page(inner))!.content);
    const newWindow = '<span class="sr-only">(opens in a new window)</span>';

    it('« (opens in a new window) » ne s’affiche plus après le texte des liens (OpenAI)', () => {
      const text = textAfter(`${paragraphs(1, 2)}<p>${sentence(3, 'Paragraphe')} Download for <a href="https://example.org/mac">Mac${newWindow}</a> or <a href="https://example.org/win">Windows${newWindow}</a>.</p>${paragraphs(4, 2)}`);
      expect(text).toContain('Download for Mac or Windows.');
      expect(text).not.toContain('(opens in a new window)');
    });

    it('l’infobulle « Copier le lien » montrée au survol d’un intertitre ne s’affiche pas, l’intertitre reste (Zoomit)', () => {
      const tool = '<div class="e5EF9G_root group-hover/heading:visible group-hover/heading:opacity-100"><div class="e5EF9G_wrapper"><svg viewBox="0 0 256 256"><path d="M0 0h256"></path></svg><div class="e5EF9G_tooltip">کپی لینک</div></div></div>';
      const html = extractArticle(URL_, page(`${paragraphs(1, 2)}<div class="group/heading relative">${tool}<h2 id="a1">سطح آب دریاچه به پایین‌ترین میزان خود نزدیک می‌شود</h2></div>${paragraphs(3, 2)}`))!.content;
      expect(textOf(html)).not.toContain('کپی لینک');
      expect(all(html, 'h2').map((h) => norm(h.textContent))).toEqual(['سطح آب دریاچه به پایین‌ترین میزان خود نزدیک می‌شود']);
    });

    // Formes qui pourraient casser : un texte réservé qui est le seul nom d'un lien, ou un texte d'article montré au survol.
    it('le seul nom d’un lien (une icône et son texte réservé), un texte réservé hors d’un lien ou re-montré à une taille d’écran restent', () => {
      const text = textAfter(`${paragraphs(1, 2)}<p>${sentence(3, 'Paragraphe')} Le rapport : <a href="https://example.org/rapport.pdf"><svg viewBox="0 0 1 1"></svg><span class="sr-only">Télécharger le rapport annuel</span></a>, puis <span class="sr-only">une note réservée</span> et <a href="https://example.org/x">un lien<span class="sr-only md:not-sr-only"> montré en bureau</span></a>.</p>${paragraphs(4, 2)}`);
      expect(text).toContain('Télécharger le rapport annuel');
      expect(text).toContain('une note réservée');
      expect(text).toContain('montré en bureau');
    });

    it('un texte réservé dans du code reste', () => {
      const html = extractArticle(URL_, page(`${paragraphs(1, 2)}<pre><code><a href="https://example.org/doc">fetch<span class="sr-only">(documentation)</span></a>(url)</code></pre>${paragraphs(4, 2)}`))!.content;
      expect(textOf(html)).toContain('(documentation)');
    });

    it('une légende montrée au survol d’une image, ou une phrase montrée au survol près d’un intertitre, reste', () => {
      const caption = `<figure class="group"><img src="https://example.com/photo.jpg" width="800" height="500"><figcaption class="invisible group-hover:visible">Une légende montrée au survol de la photo, assez longue pour compter.</figcaption></figure>`;
      const note = `<div class="group/heading"><p class="group-hover/heading:visible">${sentence(70, 'Note')}</p><h2 id="b">Un intertitre</h2></div>`;
      const text = textAfter(`${paragraphs(1, 2)}${caption}${paragraphs(3, 1)}${note}${paragraphs(4, 2)}`);
      expect(text).toContain('Une légende montrée au survol de la photo');
      expect(text).toContain(sentence(70, 'Note'));
    });
  });

  // ── Relecture 1.12.0-r2 : pages piégées, et le style en ligne lu pareil des deux côtés ──
  // Les règles nouvelles ne coûtent jamais le carré : le repli du navigateur
  // tourne sur le fil principal, et le serveur a 10 s par page.
  describe(`${prefix}relecture 1.12.0-r2 — pages piégées et style en ligne`, () => {
    const page = (inner: string) => doc(`<article><h1>Le titre de l’article</h1><div class="post-content">${inner}</div></article>`);
    // Mesuré en travail sur le document, pas en millisecondes : linéaire, la page deux fois plus grande coûte à peu près le double.
    const work = (inner: string) => { const html = page(inner); return domWork(() => { extractArticle(URL_, html); }); };

    it('mille paires paragraphe / citation `aria-hidden` ne coûtent pas le carré', () => {
      const pairs = (n: number) => Array.from({ length: n }, (_, i) => `<p aria-hidden="true">x${i}</p><blockquote aria-hidden="true">${sentence(i, 'Citation')}</blockquote>`).join('');
      // Compté en lectures d’attributs et de noms de balise : au carré, chaque citation rejugeait tous ses frères.
      const judged = (n: number) => { const html = page(`${paragraphs(1, 3)}${pairs(n)}${paragraphs(4, 3)}`); return countElementReads(parse('<p>x</p>'), () => { extractArticle(URL_, html); }); };
      const small = judged(500);
      const big = judged(1000);
      expect(small).toBeGreaterThan(0);
      expect(big).toBeLessThan(small * 3);
    }, 60000);

    it('un lien de milliers de textes réservés aux lecteurs d’écran, et des milliers d’infobulles sœurs, ne coûtent pas le carré', () => {
      const trap = (n: number) => `<p><a href="/x">Lien${Array.from({ length: n }, (_, i) => `<span class="sr-only">r${i}</span>`).join('')}</a></p><div>${Array.from({ length: n }, (_, i) => `<span class="group-hover:visible">t${i}</span>`).join('')}<h2>Un intertitre</h2></div>`;
      const small = work(`${paragraphs(1, 3)}${trap(500)}${paragraphs(4, 3)}`);
      const big = work(`${paragraphs(1, 3)}${trap(1000)}${paragraphs(4, 3)}`);
      expect(big).toBeLessThan(small * 3);
    }, 60000);

    it('un style en ligne se lit comme le navigateur : la dernière déclaration gagne, sauf `!important` ; les commentaires ne comptent pas', () => {
      const shown = (style: string) => `<p aria-hidden="true" class="kiosq-b" style="${style}">${sentence(1, 'Masqué aux lecteurs d’écran')}</p>`;
      const textAfter = (style: string) => textOf(extractArticle(URL_, page(`${paragraphs(1, 3)}${shown(style)}${paragraphs(10, 3)}`))!.content);
      for (const style of ['display:none; display:block', 'display:none/*x*/;display: block', 'display:none !important; display:block']) {
        const expected = style.includes('!important') ? 0 : 1;
        expect(occurrences(textAfter(style), sentence(1, 'Masqué aux lecteurs d’écran')), style).toBe(expected);
      }
      expect(textAfter('display:none/*x*/')).not.toContain(sentence(1, 'Masqué aux lecteurs d’écran'));
      expect(textAfter('color: red; Display : NONE')).not.toContain(sentence(1, 'Masqué aux lecteurs d’écran'));
    });
  });

  // ── The Register : l'encart « READ MORE » (articles de la même rubrique) ──
  // `div.column.articlesByTag.toplist` flotte à droite DANS le corps
  // (`div.bodytext`) : un `h3` « READ MORE » et une liste de liens vers
  // d'autres articles (`h4.abt-title` et la date). Readability le gardait, en
  // tête du texte. Retiré comme un bloc « Related », avec les mêmes gardes.
  describe(`${prefix}The Register : l’encart « READ MORE » des articles de la même rubrique`, () => {
    const others = ['Une base de données laissée en ligne pour tous', 'Une double authentification liée au téléphone d’un employé', 'Un informaticien envoie les mots de passe à sa femme', 'Une entreprise religieuse des sauvegardes'];
    const box = (cls = 'column articlesByTag toplist desktop-floatRight mobile-floatRight small-12 large-3') =>
      `<div class="${cls}"><div class="content"><h3 itemprop="headline" class="t21 font-weight-bold">READ MORE</h3><ul>${others.map((t, i) => `<li><a href="/security/2026/12/${10 + i}/autre-article/${5300000 + i}"><div class="text-container"><h4 class="abt-title">${t}</h4><time datetime="${7 * (i + 1)} days ago">${7 * (i + 1)} days ago</time></div></a></li>`).join('')}</ul></div></div>`;
    const register = (body: string) => doc(`<article><section id="main"><div class="header"><h1>Le titre de l’article</h1><p class="byline">Par <a rel="author" href="/author/jeanne">Jeanne Exemple</a></p></div><div class="bodytext large-12 small-12">${body}</div></section></article>`);

    it('page réelle (arbre de The Register) : l’encart sort, chaque paragraphe du corps reste', () => {
      const page = registerPageHtml();
      const source = parse(page);
      const inBody = (Array.from(source.querySelectorAll('.bodytext .articlesByTag h3, .bodytext .articlesByTag h4')) as Element[]).map((e) => norm(e.textContent));
      const body = (Array.from(source.querySelectorAll('.bodytext > p')) as Element[]).map((e) => norm(e.textContent)).filter(Boolean);
      expect(inBody.length).toBeGreaterThan(4);
      expect(body.length).toBeGreaterThan(10);
      const text = textOf(extractArticle('https://example.com/securite/2026/12/24/article/1', page)!.content);
      for (const heading of inBody) expect(text).not.toContain(heading);
      for (const p of body) expect(text).toContain(p);
    });

    it('l’encart en tête du corps ne s’affiche plus, le texte reste entier', () => {
      const html = extractArticle(URL_, register(`<span>Published</span> <time datetime="2026-12-24T13:30:00.000Z">thu 24 Dec 2026</time>${box()}${paragraphs(1, 8)}`))!.content;
      const text = textOf(html);
      expect(text).not.toContain('READ MORE');
      for (const t of others) expect(text).not.toContain(t);
      for (let n = 1; n <= 8; n++) expect(text).toContain(sentence(n, 'Paragraphe'));
    });

    it('l’encart au milieu du corps, ou hors de l’article, sort aussi ; l’image voisine reste', () => {
      const figure = '<figure><img src="https://example.com/photo.jpg" alt="Une photo" width="800" height="450"><figcaption>La légende de la photo</figcaption></figure>';
      const html = extractArticle(URL_, register(`${paragraphs(1, 4)}${figure}${box()}${paragraphs(5, 4)}`) .replace('</article>', `</article>${box('column articlesByTag toplist small-12 large-4')}`))!.content;
      expect(textOf(html)).not.toContain('READ MORE');
      expect(all(html, 'img').map((i) => i.getAttribute('src'))).toContain('https://example.com/photo.jpg');
      expect(textOf(html)).toContain('La légende de la photo');
      for (let n = 1; n <= 8; n++) expect(textOf(html)).toContain(sentence(n, 'Paragraphe'));
    });

    // Formes qui pourraient casser : un classement qui est l'article, un intertitre « Read more » du texte,
    // des classes voisines, le corps entier dans un bloc de ce nom, le titre et l'auteur.
    it('un classement de la rédaction (`toplist` seul) reste : c’est l’article', () => {
      const ranking = `<div class="toplist"><h2>Les dix meilleurs</h2><ol>${Array.from({ length: 6 }, (_, i) => `<li><h3>Produit numéro ${i + 1}</h3>${paragraph(40 + i, 'Classement')}</li>`).join('')}</ol></div>`;
      const text = textOf(extractArticle(URL_, register(`${paragraphs(1, 2)}${ranking}`))!.content);
      expect(text).toContain('Les dix meilleurs');
      for (let i = 0; i < 6; i++) expect(text).toContain(sentence(40 + i, 'Classement'));
    });

    it('un intertitre « Read more » du texte, sans la classe, reste', () => {
      const text = textOf(extractArticle(URL_, register(`${paragraphs(1, 3)}<h2>Read more about the attack</h2>${paragraphs(4, 3)}`))!.content);
      expect(text).toContain('Read more about the attack');
    });

    it('des classes voisines (`articles`, `by-tag`, `tag-articles`) ne sont pas visées', () => {
      const text = textOf(extractArticle(URL_, register(`<div class="articles">${paragraphs(1, 3)}</div><div class="by-tag">${paragraph(20, 'Voisin')}</div><div class="tag-articles">${paragraph(30, 'Voisin')}</div>${paragraphs(4, 3)}`))!.content);
      for (const n of [1, 2, 3, 4, 5, 6]) expect(text).toContain(sentence(n, 'Paragraphe'));
      expect(text).toContain(sentence(20, 'Voisin'));
      expect(text).toContain(sentence(30, 'Voisin'));
    });

    it('le corps entier rangé dans un bloc de ce nom reste (il porte l’essentiel du texte)', () => {
      const text = textOf(extractArticle(URL_, register(`<div class="articlesByTag">${paragraphs(1, 8)}</div>`))!.content);
      for (let n = 1; n <= 8; n++) expect(text).toContain(sentence(n, 'Paragraphe'));
    });

    it('titre, auteur et texte sont ceux de la même page sans l’encart', () => {
      const withBox = extractArticle(URL_, register(`${box()}${paragraphs(1, 6)}`)) as (Extracted & { byline?: string }) | null;
      const without = extractArticle(URL_, register(paragraphs(1, 6))) as (Extracted & { byline?: string }) | null;
      expect(withBox!.title).toBe(without!.title);
      expect(withBox!.byline).toBe(without!.byline);
      expect(textOf(withBox!.content)).toBe(textOf(without!.content));
    });
  });

  // ── Un mot de la phrase écrit dans un `<button>` ─────────────────────
  // Une page interactive met un terme de sa phrase dans un bouton qui agit sur
  // un schéma. Readability retire tout bouton avec son texte : la phrase
  // perdait un mot. Les boutons d'habillage, eux, restent dehors.
  describe(`${prefix}bouton au fil d’une phrase`, () => {
    const article = (inner: string) => doc(`<article><h1>Le titre de l’article</h1>${paragraphs(1, 4)}${inner}${paragraphs(5, 4)}</article>`);
    const text = (inner: string) => textOf(extractArticle(URL_, article(inner))!.content);
    const before = 'Il faut distinguer les cases occupées des cases vides et des';
    const after = 'laissées par un effacement, ce qui ne laisse que sept bits utiles au calcul.';

    it('un terme au milieu de la phrase se lit, avec ses espaces', () => {
      expect(text(`<p>${before} <button id="t" type="button" aria-controls="schema">tombes</button> ${after}</p>`)).toContain(`${before} tombes ${after}`);
    });

    it('deux noms propres, le second devant la ponctuation de fin', () => {
      expect(text('<p>Connaissez-vous <button>Alpha</button> et <button>Bravo</button>? Les deux failles sont ici, choisissez-en une et regardez le secret sortir.</p>'))
        .toContain('Connaissez-vous Alpha et Bravo? Les deux failles');
    });

    it('une phrase entière en bouton, son point juste après', () => {
      expect(text(`<p>${sentence(20, 'Remerciements')} <button>Voici qui ils sont</button>.</p>`)).toContain('Voici qui ils sont.');
    });

    it('dans une liste, une citation, une définition, et enveloppé de `<em>` ou d’un élément du site', () => {
      const wrapped = `${before} <em><x-terme><button><b>tombes</b></button></x-terme></em> ${after}`;
      for (const inner of [`<ul><li>${wrapped}</li><li>${sentence(21, 'Point')}</li></ul>`, `<blockquote>${wrapped}</blockquote>`, `<dl><dt>Case</dt><dd>${wrapped}</dd></dl>`]) {
        expect(text(inner)).toContain(`${before} tombes ${after}`);
      }
    });

    it('un texte sans majuscules (arabe, chinois) garde son mot', () => {
      expect(text('<p>这个表需要区分已占用的位置和<button>墓碑</button>留下的位置，这样每个控制字节只剩下七位可以使用。</p>')).toContain('位置和墓碑留下的位置');
    });

    it('l’icône et le texte réservé aux lecteurs d’écran du bouton n’entrent pas dans la phrase', () => {
      const button = '<button><span class="sr-only">Ouvrir la définition de</span>tombes<svg><title>Icône info</title></svg><span aria-hidden="true">ⓘ</span></button>';
      expect(text(`<p>${before} ${button} ${after}</p>`)).toContain(`${before} tombes ${after}`);
    });

    // Formes qui pourraient casser : l'habillage des sites, qui reste dehors.
    const unchanged = (inner: string, label: string) => {
      const out = text(inner);
      expect(out, inner).not.toContain(label);
      for (const n of [1, 4, 5, 8]) expect(out).toContain(sentence(n, 'Paragraphe'));
    };

    it('« Copier », « Partager », « S’abonner », « Écouter » en début, en fin ou au milieu d’un paragraphe restent dehors', () => {
      for (const label of ['Copier', 'Copy link', 'Share', 'Partager', 'Subscribe', 'S’abonner', 'Listen', 'Écouter', 'Teilen', 'Compartir']) {
        unchanged(`<p>${sentence(30, 'Outils')} <button>${label}</button></p>`, label);
        unchanged(`<p><button>${label}</button> ${sentence(30, 'Outils')}</p>`, label);
        unchanged(`<p>Lancez <code>outil --tout</code> <button>${label}</button> pour tout refaire, puis attendez la fin du travail en cours.</p>`, label);
      }
    });

    it('« Lire la suite », « Show more » restent dehors, même devant la suite du texte', () => {
      for (const label of ['Lire la suite', 'Show more', 'Read more…', 'Voir plus']) {
        unchanged(`<p>${before}… <button aria-expanded="false">${label}</button></p>`, label.replace('…', ''));
        unchanged(`<p>${before} <button aria-expanded="false">${label}</button><span> ${after}</span></p>`, label.replace('…', ''));
      }
      unchanged(`<p>${before}… <button>Déplier ce texte</button><span> ${after}</span></p>`, 'Déplier ce texte');
    });

    it('un bouton d’infobulle, un appel de note, une icône ne collent rien au mot', () => {
      for (const button of ['<button aria-label="Info">?</button>', '<button>i</button>', '<button aria-label="Note 1">1</button>', '<button>[2]</button>', '<button aria-label="Agrandir"><svg><title>Agrandir</title></svg></button>', '<sup><button>a</button></sup>']) {
        const out = text(`<p>${before} tombes${button} ${after}</p>`);
        expect(out, button).toContain(`${before} tombes ${after}`);
      }
    });

    it('des onglets, une barre d’outils, les réponses d’un questionnaire restent dehors', () => {
      unchanged('<ul role="tablist"><li>Voir <button role="tab">Onglet Linux</button> ou <button role="tab">Onglet Windows</button> selon le système.</li></ul>', 'Onglet');
      unchanged('<p role="toolbar">Taille <button>Grande lettre</button> ou petite, selon votre vue.</p>', 'Grande lettre');
      unchanged('<p>La capitale est <button>Réponse Paris</button> <button>Réponse Rome</button> <button>Réponse Oslo</button>, à vous de choisir.</p>', 'Réponse');
      unchanged('<p>La capitale est <button>Réponse Paris</button> <input type="text"> dans ce pays, à vous de choisir.</p>', 'Réponse');
      unchanged(`<p>${before} <button aria-pressed="false">Aimer ceci</button> ${after}</p>`, 'Aimer ceci');
      unchanged('<p>Rejoignez 141 autres abonnés <button>Inscrivez-moi</button> Vous avez un compte ? Connectez-vous maintenant.</p>', 'Inscrivez-moi');
      unchanged('<p>Jeanne Exemple <button>Suivre cet auteur</button> 3 min de lecture</p>', 'Suivre cet auteur');
    });

    it('un bouton hors d’une phrase reste dehors : seul dans son bloc, entre deux lignes, dans un `<div>` d’interface', () => {
      unchanged('<p><button>voir la carte</button></p>', 'voir la carte');
      unchanged(`<p>${before}<br><button>voir la carte</button><br>${after}</p>`, 'voir la carte');
      unchanged('<div>Trier par <button>date croissante</button> ou par nom</div>', 'date croissante');
      unchanged(`<ul><li>${sentence(31, 'Point')}<div><button>voir la carte</button></div>${after}</li></ul>`, 'voir la carte');
    });

    it('un bouton qui n’enveloppe qu’une image donne encore son image, pas un mot', () => {
      const out = extractArticle(URL_, article(`<p>${before} <button class="lightbox" aria-label="Agrandir"><img src="https://example.com/p.jpg" alt="Une photo" width="800" height="450"></button> ${after}</p>`))!.content;
      expect(all(out, 'img').map((i) => i.getAttribute('src'))).toContain('https://example.com/p.jpg');
      expect(textOf(out)).not.toContain('Agrandir');
    });

    it('le texte d’un menu caché dans le bouton reste caché', () => {
      unchanged(`<p>${before} <button hidden>menu caché</button> ${after}</p>`, 'menu caché');
    });

    it('un libellé d’outil et son objet, un état « copié », un nombre à déplier restent dehors', () => {
      for (const label of ['Copy command', 'Copy URL', 'CopyCopied!', '▶ Play audio', 'Show 3 more comments', 'Add to cart', 'Follow author', 'Copier la commande', 'Écouter la prononciation', 'Ajouter au panier']) {
        unchanged(`<p>Lancez <code>outil --tout</code> <button>${label}</button> et attendez la fin du travail en cours.</p>`, label);
      }
    });

    it('un terme qui commence comme un outil reste un mot de la phrase', () => {
      for (const term of ['copy elision', 'copy command', 'share price', 'play button', 'save points', 'Copy Protection', 'Play Store', 'Show HN', 'follow-up work']) {
        expect(text(`<p>${before} <button>${term}</button> ${after}</p>`)).toContain(`${before} ${term} ${after}`);
      }
    });

    it('la bulle écrite dans le bouton ne se colle pas au mot ; un mot porté par une classe « tooltip » reste', () => {
      for (const bubble of ['<span role="tooltip">Bulle cachée</span>', '<span class="tooltip">Bulle cachée</span>', '<span class="tooltiptext">Bulle cachée</span>', '<span class="term__popover-content">Bulle cachée</span>']) {
        expect(text(`<p>${before} <button>tombes${bubble}</button> ${after}</p>`), bubble).toContain(`${before} tombes ${after}`);
      }
      expect(text(`<p>${before} <button><span class="tooltip-trigger">tombes</span></button> ${after}</p>`)).toContain(`${before} tombes ${after}`);
    });

    it('une longue phrase en bouton n’est jamais un outil', () => {
      const long = `${'copier '.repeat(40)}sans fin`;
      expect(text(`<p>${before} <button>${long}</button> ${after}</p>`)).toContain(`${before} ${long} ${after}`);
    });

    // Pages piégées : une longue suite de signes dans un bouton, des milliers de
    // blancs en ligne après lui. Le document est lu avant la mesure.
    it('une page piégée de signes ou de blancs coûte en proportion de sa taille', () => {
      const ready = (html: string) => parse(`<!doctype html><html><body>${html}</body></html>`).documentElement as unknown as Element;
      const cpu = (make: (size: number) => string, size: number) => {
        // `expectLinearCpu` relit le même texte : un document neuf par lecture, hors de la fonction mesurée.
        const pool = new Map<string, Element[]>();
        const fill = (html: string, count: number) => pool.set(html, Array.from({ length: count }, () => ready(html)));
        fill(make(size), 3);
        fill(make(Math.ceil(size / 32)), 96);
        expectLinearCpu((html) => keepProseButtons(pool.get(html)!.pop()!), make, size);
      };
      cpu((size) => `<p>mot <button>a${'-'.repeat(size)}b</button> suite</p>`, 60_000);
      cpu((size) => `<p>mot <button>tombe</button>${`<b>${' '.repeat(100)}</b>`.repeat(Math.ceil(size / 107))}suite</p>`, 1_000_000);
    });

    it('un paragraphe de milliers de boutons coûte en proportion de sa taille', () => {
      const work = (n: number) => {
        const d = parse(`<!doctype html><html><body><p>${'un mot <button>tombe</button> de '.repeat(n)}fin.</p></body></html>`);
        return domWork(() => keepProseButtons(d.documentElement as unknown as Element));
      };
      expect(work(2000)).toBeLessThan(work(1000) * 2.5);
    });
  });

  // ── Un intertitre fermé par la balise d'un autre niveau ──────────────
  // `<h3>Partie</h2>` : un navigateur ferme le titre ouvert, quel que soit le
  // niveau écrit. L'analyseur du serveur ignorait la fermeture, et le texte
  // qui suit passait tout entier dans le titre.
  describe(`${prefix}intertitre fermé par la balise d’un autre niveau`, () => {
    const article = (inner: string) => doc(`<article><h1>Le titre de l’article</h1>${paragraphs(1, 4)}${inner}</article>`);
    const content = (inner: string) => extractArticle(URL_, article(inner))!.content;
    const headings = (html: string) => all(html, 'h2, h3, h4').map((h) => norm(h.textContent));

    it('le texte qui suit sort du titre, et le titre suivant aussi', () => {
      const out = content(`<h3>Appel de fonction</h2>${paragraphs(5, 3)}<h3>Suite</h3>${paragraphs(8, 2)}`);
      expect(headings(out)).toEqual(['Appel de fonction', 'Suite']);
      for (let n = 1; n <= 9; n++) expect(textOf(out)).toContain(sentence(n, 'Paragraphe'));
    });

    it('un niveau plus haut, une balise en majuscules, un titre qui porte un lien', () => {
      expect(headings(content(`<h2>Un</h4>${paragraphs(5, 2)}<H3><a href="#b"><b>Deux</b></a></H2 >${paragraphs(7, 2)}`))).toEqual(['Un', 'Deux']);
    });

    // Formes qui pourraient casser.
    it('`</h2>` dans un commentaire, un attribut, un script ou du code écrit n’est pas une balise', () => {
      const out = content(`<h3 title="a</h2>b">Un<!-- </h2> --><script>var x = "</h2>";</script> titre</h3>${paragraphs(5, 3)}<pre><code>&lt;h3&gt;Exemple&lt;/h2&gt;</code></pre>${paragraphs(8, 2)}`);
      expect(headings(out)).toEqual(['Un titre']);
      expect(all(out, 'pre').map((e) => e.textContent)).toEqual(['<h3>Exemple</h2>']);
    });

    it('une fermeture sans titre ouvert, et des titres bien fermés, ne changent rien', () => {
      expect(headings(content(`</h2>${paragraphs(5, 2)}</h3><h2>Un</h2>${paragraphs(7, 2)}<h3>Deux</h3>${paragraphs(9, 2)}`))).toEqual(['Un', 'Deux']);
    });

    it('un titre qui contient déjà un bloc n’est pas coupé', () => {
      const out = content(`<h2><div>Un titre</div></h2>${paragraphs(5, 3)}`);
      expect(norm(headings(out).join(' '))).toContain('Un titre');
      for (let n = 1; n <= 7; n++) expect(textOf(out)).toContain(sentence(n, 'Paragraphe'));
    });
  });
}

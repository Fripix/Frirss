// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { sanitizeHtml, sanitizeArticleBody, sanitizeTranslation } from './sanitizeHtml';
import { sanitizeExtracted } from './extractContent';

/** Le HTML seul du corps assaini. */
const bodyHtml = (...args: Parameters<typeof sanitizeArticleBody>): string => sanitizeArticleBody(...args).html;

describe('sanitizeHtml', () => {
  it('removes <script> tags', () => {
    expect(sanitizeHtml('<p>ok</p><script>alert(1)</script>')).not.toContain('<script');
  });

  it('strips inline event handlers', () => {
    const out = sanitizeHtml('<img src="x" onerror="alert(1)">');
    expect(out).not.toMatch(/onerror/i);
  });

  it('drops javascript: URLs', () => {
    const out = sanitizeHtml('<a href="javascript:alert(1)">x</a>');
    expect(out).not.toMatch(/javascript:/i);
  });

  it('keeps safe markup and links', () => {
    const out = sanitizeHtml('<a href="https://example.com">link</a><strong>b</strong>');
    expect(out).toContain('href="https://example.com"');
    expect(out).toContain('<strong>');
  });

  it('hardens target=_blank links with rel', () => {
    const out = sanitizeHtml('<a href="https://example.com" target="_blank">x</a>');
    expect(out).toMatch(/rel="noopener noreferrer"/);
  });

  it('returns empty string for falsy input', () => {
    expect(sanitizeHtml('')).toBe('');
    expect(sanitizeHtml(null)).toBe('');
  });
});

// La passe « corps d'article » ne fait qu'AJOUTER `dir` / `loading` : elle ne
// retire ni ne repose jamais un attribut existant. DOMPurify garde des noms
// `data-*` que le parseur HTML accepte mais que la vérification de nom XML
// refuse (`data-a;b`) ; les reposer levait `InvalidCharacterError` sur les
// moteurs à l'ancienne règle, et l'exception remontait jusqu'à la seule
// frontière d'erreur de l'application : un article de flux la faisait tomber.
// `data-floating-surface` est le marqueur des surfaces flottantes de l'app :
// tant qu'un élément le porte, les raccourcis clavier sont coupés. Venu du
// corps d'un article, il les couperait tant que l'article reste ouvert.
describe('marqueur de surface flottante', () => {
  const html = '<div data-floating-surface data-keep="1">pub</div>';
  it('sanitizeHtml le retire et garde les autres data-*', () => {
    const out = sanitizeHtml(html);
    expect(out).not.toContain('data-floating-surface');
    expect(out).toContain('data-keep="1"');
  });
  it('sanitizeArticleBody le retire aussi', () => {
    const out = bodyHtml(html, Infinity);
    expect(out).not.toContain('data-floating-surface');
    expect(out).toContain('data-keep="1"');
  });
});

/* Campagne 1.11.2, m9 : `data-tip` est lu par la bulle d'aide de l'app
 * (`HoverTip`). Venu du corps d'un article, il y affichait le texte de
 * l'article, comme s'il venait de l'application. */
describe('bulle d’aide de l’application', () => {
  const html = '<p data-tip="Mot de passe expiré, cliquez ici" title="Titre gardé" data-keep="1">Texte</p>';
  it('sanitizeHtml retire `data-tip`, garde `title` et les autres data-*', () => {
    const out = sanitizeHtml(html);
    expect(out).not.toContain('data-tip');
    expect(out).toContain('title="Titre gardé"');
    expect(out).toContain('data-keep="1"');
    expect(out).toContain('Texte');
  });
  it('sanitizeArticleBody le retire aussi', () => {
    const out = bodyHtml(html, Infinity);
    expect(out).not.toContain('data-tip');
    expect(out).toContain('Texte');
  });
  it('le marqueur des surfaces flottantes reste retiré', () => {
    expect(sanitizeHtml('<div data-floating-surface data-tip="x">a</div>')).not.toMatch(/data-(floating-surface|tip)/);
  });
  it('un attribut voisin n’est pas pris pour lui', () => {
    expect(sanitizeHtml('<span data-tips="1" data-tip-id="2">a</span>')).toContain('data-tips="1"');
  });
});

describe('sanitizeArticleBody', () => {
  // `data-a×b` : DOMPurify le garde (sa règle `data-*` admet U+00D7), le
  // parseur HTML aussi, mais `×` n'est pas un caractère de nom XML.
  // `data-a;b` : DOMPurify 3.4.13 l'écarte lui-même ; il ne doit pas lever.
  it.each(['data-a×b', 'data-a;b'])('never throws on an attribute named %s', (name) => {
    expect(() => bodyHtml(`<p ${name}="1">x</p>`, 2)).not.toThrow();
    expect(() => bodyHtml(`<img src="1.jpg"><img src="2.jpg"><img ${name}="1" src="3.jpg">`, 2)).not.toThrow();
  });

  it('keeps an attribute with an XML-invalid name on a block, and adds dir', () => {
    const out = bodyHtml('<p data-a×b="1">x</p>', 2);
    const p = new DOMParser().parseFromString(out, 'text/html').querySelector('p')!;
    expect(p.getAttribute('data-a×b')).toBe('1');
    expect(p.getAttribute('dir')).toBe('auto');
  });

  it('keeps an attribute with an XML-invalid name on a lazy image', () => {
    const out = bodyHtml('<img src="1.jpg"><img src="2.jpg"><img data-a×b="1" src="3.jpg">', 2);
    const img = new DOMParser().parseFromString(out, 'text/html').querySelectorAll('img')[2];
    expect(img.getAttribute('data-a×b')).toBe('1');
    expect(img.getAttribute('loading')).toBe('lazy');
  });

  it('appends the attribute after the existing ones', () => {
    expect(bodyHtml('<p class="c">x</p>', 2)).toBe('<p class="c" dir="auto">x</p>');
    expect(bodyHtml('<img src="1.jpg"><img src="2.jpg"><img src="3.jpg" alt="">', 2))
      .toBe('<img src="1.jpg"><img src="2.jpg"><img src="3.jpg" alt="" loading="lazy">');
  });

  it('overrides loading="eager" to lazy past the eager images, in place', () => {
    expect(bodyHtml('<img src="1.jpg"><img src="2.jpg"><img loading="eager" src="3.jpg">', 2))
      .toBe('<img src="1.jpg"><img src="2.jpg"><img loading="lazy" src="3.jpg">');
  });
});

// Le fantôme de balayage (`ReadingPane`) passe par la même passe sur l'arbre :
// format réservé, paragraphes vides retirés, sens par bloc, mais sans
// chargement différé.
describe('sanitizeArticleBody — fantôme de balayage', () => {
  const ghost = (html: string) => bodyHtml(html, Infinity);

  it('reserves the aspect, drops empty paragraphs, and defers no image', () => {
    expect(ghost('<p> </p><img src="1.jpg" width="4" height="3"><img src="2.jpg"><img src="3.jpg"><p>x</p>'))
      .toBe('<img src="1.jpg" width="4" height="3" style="aspect-ratio:auto 4/3"><img src="2.jpg"><img src="3.jpg"><p dir="auto">x</p>');
  });

  it('never touches the inside of an attribute value', () => {
    const out = ghost('<p><a title="<img width=1 height=1 onmouseover=alert(1) x" href="https://example.com/">t</a></p><p><img alt="<p" src="https://example.com/a.jpg">  </p><p>keep me</p>');
    const doc = new DOMParser().parseFromString(out, 'text/html');
    expect([...doc.querySelector('a')!.attributes].map((x) => x.name).sort()).toEqual(['href', 'rel', 'target', 'title']);
    expect(doc.querySelector('img')!.getAttribute('src')).toBe('https://example.com/a.jpg');
    expect([...doc.querySelectorAll('p')].map((p) => p.textContent)).toContain('keep me');
  });
});

describe('sanitizeArticleBody — liens (issue #24)', () => {
  it('ouvre chaque lien du corps dans un nouvel onglet, durci contre le reverse-tabnabbing', () => {
    const out = bodyHtml('<p><a href="https://example.com/x">lien</a></p>', 0);
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
  });
  it('laisse une ancre interne naviguer dans la page', () => {
    const out = bodyHtml('<p><a href="#notes">notes</a></p>', 0);
    expect(out).not.toContain('target=');
  });
  // Une zone d'image (`<area>`) est un lien : touchée, elle remplaçait FriRSS
  // par la page, ou l'ouvrait dans un onglet nommé qui gardait `opener`.
  it('une image à zones ouvre ses liens dans un nouvel onglet, comme un lien', () => {
    const area = (attrs: string) => {
      const el = document.createElement('div');
      el.innerHTML = sanitizeArticleBody(`<img src="https://e.org/a.png" usemap="#m"><map name="m"><area shape="rect" coords="0,0,9,9" ${attrs}></map>`, 2).html;
      expect(el.querySelector('img')!.getAttribute('usemap')).toBe('#m');
      return el.querySelector('area')!;
    };
    for (const attrs of ['href="https://e.org/x"', 'href="https://e.org/x" target="nomme"', 'href="https://e.org/x" target="_self" rel="opener"']) {
      expect(area(attrs).getAttribute('target'), attrs).toBe('_blank');
      expect(area(attrs).getAttribute('rel'), attrs).toBe('noopener noreferrer');
      expect(area(attrs).getAttribute('coords')).toBe('0,0,9,9');
    }
    // Une zone vers la page même, ou sans lien : pas de nouvel onglet.
    expect(area('href="#suite"').hasAttribute('target')).toBe(false);
    expect(area('nohref').hasAttribute('target')).toBe(false);
    expect(area('href="javascript:alert(1)"').hasAttribute('href')).toBe(false);
  });

  it('hors corps d’article, une zone à `target` est durcie elle aussi', () => {
    expect(sanitizeHtml('<map name="m"><area href="https://e.org/x" target="nomme"></map>')).toContain('rel="noopener noreferrer"');
  });

  it('ne touche pas aux liens hors corps d\'article', () => {
    const out = sanitizeHtml('<a href="https://example.com">x</a>');
    expect(out).not.toContain('target=');
  });
});

// M-11 (second round) : un tableau large était coupé à droite, sans défilement
// (`table { width: 100% }`, sans enveloppe). Le corps l'enveloppe d'un bloc qui
// défile de côté.
describe('sanitizeArticleBody — tableaux larges (M-11)', () => {
  const wrap = (html: string) => {
    const div = document.createElement('div');
    div.innerHTML = bodyHtml(html, 2);
    return div;
  };

  it('enveloppe chaque tableau d’un bloc qui défile de côté', () => {
    const div = wrap('<p>a</p><table><tr><td>1</td></tr></table><table><tr><td>2</td></tr></table>');
    const tables = div.querySelectorAll('table');
    expect(tables).toHaveLength(2);
    for (const t of tables) expect(t.parentElement?.className).toBe('article-scroll-x');
  });

  it('un tableau dans un tableau n’est pas enveloppé une seconde fois', () => {
    const div = wrap('<table><tr><td><table><tr><td>x</td></tr></table></td></tr></table>');
    expect(div.querySelectorAll('.article-scroll-x')).toHaveLength(1);
    expect(div.querySelector('td table')?.parentElement?.tagName).toBe('TD');
  });

  it('hors corps d’article, rien n’est enveloppé', () => {
    expect(sanitizeHtml('<table><tr><td>1</td></tr></table>')).not.toContain('article-scroll-x');
  });
});

// REG-248 : le blog de GitHub (WordPress) écrit `sizes="auto, (max-width: 1000px)
// 100vw, 1000px"`. Avec `loading="lazy"`, `auto` fait choisir la variante du
// `srcset` d'après la largeur de l'image AVANT son chargement — 300 px par
// défaut, puisque le volet la laisse en `width: auto` — et l'image restait
// affichée à 300 px (`?w=300`) au lieu de la largeur du volet.
describe('sanitizeArticleBody — `sizes="auto"` (REG-248)', () => {
  const imgs = (html: string, eager = 0) => {
    const div = document.createElement('div');
    div.innerHTML = bodyHtml(html, eager);
    return Array.from(div.querySelectorAll('img, source'));
  };
  const srcset = 'https://example.com/c.png?w=300 300w, https://example.com/c.png?w=1024 1024w, https://example.com/c.png?w=1600 1600w';

  it('retire `auto` en tête de `sizes`, le reste de la liste demeure (blog de GitHub, Frandroid)', () => {
    const [img] = imgs(`<img src="https://example.com/c.png?resize=1024%2C483" width="1024" height="483" loading="lazy" srcset="${srcset}" sizes="auto, (max-width: 1000px) 100vw, 1000px">`);
    expect(img.getAttribute('sizes')).toBe('(max-width: 1000px) 100vw, 1000px');
    expect(img.getAttribute('srcset')).toBe(srcset);
    expect(img.getAttribute('loading')).toBe('lazy');
    const [frandroid] = imgs(`<img src="https://example.com/f.jpg" srcset="${srcset}" sizes="AUTO ,(max-width: 1200px) 100vw, 1200px">`);
    expect(frandroid.getAttribute('sizes')).toBe('(max-width: 1200px) 100vw, 1200px');
  });

  it('`sizes="auto"` seul devient la largeur de l’écran ; une `<source>` de `<picture>` aussi', () => {
    const [alone] = imgs(`<img src="https://example.com/c.png" srcset="${srcset}" sizes="auto">`);
    expect(alone.getAttribute('sizes')).toBe('100vw');
    const [source, img] = imgs(`<picture><source type="image/webp" srcset="${srcset}" sizes="auto, 100vw"><img src="https://example.com/c.png" srcset="${srcset}" sizes=" auto "></picture>`);
    expect(source.tagName).toBe('SOURCE');
    expect(source.getAttribute('sizes')).toBe('100vw');
    expect(img.getAttribute('sizes')).toBe('100vw');
  });

  it('une petite image garde son `sizes` (avatar à 34 px, vignette à 100 px) ; une liste sans `auto` est intacte', () => {
    const cases = ['34px', '100px', '(max-width: 768px) 100vw, 700px', '(min-width: 1728px) 1728px, 100vw', '100vw, (min-width: 640px) calc(100vw - 2rem)'];
    for (const sizes of cases) {
      const [img] = imgs(`<img src="https://example.com/a.jpg" srcset="${srcset}" sizes="${sizes}" width="34" height="34">`);
      expect(img.getAttribute('sizes'), sizes).toBe(sizes);
    }
  });

  it('`auto` ailleurs qu’en tête n’est pas touché ; une image sans `sizes` n’en reçoit pas', () => {
    const [late] = imgs(`<img src="https://example.com/a.jpg" srcset="${srcset}" sizes="(max-width: 600px) 100vw, auto">`);
    expect(late.getAttribute('sizes')).toBe('(max-width: 600px) 100vw, auto');
    const [none] = imgs(`<img src="https://example.com/a.jpg" srcset="${srcset}">`);
    expect(none.hasAttribute('sizes')).toBe(false);
  });

  it('hors corps d’article, `sizes` reste tel quel', () => {
    expect(sanitizeHtml(`<img src="https://example.com/a.jpg" srcset="${srcset}" sizes="auto, 100vw">`)).toContain('sizes="auto, 100vw"');
  });
});

// REG-446. Un paragraphe arabe qui commence par un mot latin (« Meta تطلق… »)
// partait de gauche à droite dans le volet : `dir="auto"` suit le premier
// caractère fort. Le premier essai (`rtl` sur chaque bloc arabe) mettait tout
// le corps d'un article arabe de gauche à droite : le `dir="auto"` du
// conteneur ignore les descendants qui portent un `dir`. Le bloc ne reçoit
// un sens explicite que là où `auto` se tromperait ; le conteneur, lui,
// reçoit `rtl` quand la majorité des lettres du corps l'est.
describe('sens des blocs et du corps (REG-446)', () => {
  const dirs = (html: string, sel = 'p, h1, h2, h3, li, blockquote, figcaption') =>
    [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll(sel)].map((e) => e.getAttribute('dir'));

  it('corps arabe pur : blocs en auto, corps rtl', () => {
    const { html, dir } = sanitizeArticleBody('<p>هذا نص تجريبي باللغة العربية (1)</p><p>هذا نص تجريبي باللغة العربية (2)</p>', 2);
    expect(dirs(html)).toEqual(['auto', 'auto']);
    expect(dir).toBe('rtl');
  });
  it('paragraphe arabe qui commence par « Meta » : rtl ; le corps reste rtl', () => {
    const { html, dir } = sanitizeArticleBody('<p>Meta تطلق نظارات Muse الجديدة في الأسواق العربية</p><p>وتصل النظارات إلى السعودية والإمارات</p>', 2);
    expect(dirs(html)).toEqual(['rtl', 'auto']);
    expect(dir).toBe('rtl');
  });
  it('paragraphe anglais qui commence par un nom arabe : inchangé (jamais de `ltr` posé)', () => {
    const { html, dir } = sanitizeArticleBody('<p>The match ended late in the evening.</p><p>محمد says the deal is done for the season.</p>', 2);
    expect(dirs(html)).toEqual(['auto', 'auto']);
    expect(dir).toBe('auto');
  });
  it('article anglais avec une citation arabe : la citation rtl par auto, le corps de gauche à droite', () => {
    const quoteFirst = sanitizeArticleBody('<blockquote>هذا نص تجريبي باللغة العربية</blockquote><p>The minister said this on Tuesday, and the rest of the article is written in English.</p>', 2);
    expect(dirs(quoteFirst.html)).toEqual(['auto', 'auto']);
    expect(quoteFirst.dir).toBe('auto');
    const quoteInside = sanitizeArticleBody('<p>The minister spoke on Tuesday.</p><blockquote>هذا نص تجريبي</blockquote><p>And then he left.</p>', 2);
    expect(dirs(quoteInside.html)).toEqual(['auto', 'auto', 'auto']);
    expect(quoteInside.dir).toBe('auto');
  });
  it('hébreu qui commence par un mot latin, titres et éléments de liste compris', () => {
    const { html, dir } = sanitizeArticleBody('<h2>Apple מציגה את המחשב החדש</h2><ul><li>Intel מעבד חדש ומהיר</li><li>מחיר נמוך יותר</li></ul><figure><img src="https://example.com/a.jpg"><figcaption>iPad בגרסה חדשה לגמרי</figcaption></figure>', 2);
    expect(dirs(html)).toEqual(['rtl', 'rtl', 'auto', 'rtl']);
    expect(dir).toBe('rtl');
  });
  it('chiffres et émojis seuls : rien d’explicite', () => {
    const { html, dir } = sanitizeArticleBody('<p>2026 🎉</p><p>٢٠٢٦</p>', 2);
    expect(dirs(html)).toEqual(['auto', 'auto']);
    expect(dir).toBe('auto');
  });
  // Sans caractère fort, `dir="auto"` donne `ltr` (Chromium 159, norme
  // HTML) : une image seule ou « 2026 » se calait à gauche dans un article arabe.
  it('bloc sans lettre : le sens de son parent', () => {
    const ar = sanitizeArticleBody('<p>هذا نص تجريبي باللغة العربية</p><p><img src="https://example.com/a.jpg"></p><p>2026 🎉</p>', 2);
    // Des chiffres se réordonneraient (« +41 22 » → « 22 41+ ») : comme avant.
    expect(dirs(ar.html)).toEqual(['auto', 'rtl', 'auto']);
    expect(ar.dir).toBe('rtl');
    const en = sanitizeArticleBody('<p>Plain English text here</p><p><img src="https://example.com/a.jpg"></p><p>2026 🎉</p>', 2);
    expect(dirs(en.html)).toEqual(['auto', 'auto', 'auto']);
    // Dans une citation de la page en `ltr`, au milieu d'un article arabe.
    const nested = sanitizeArticleBody('<p>هذا نص تجريبي باللغة العربية</p><div dir="ltr"><p><img src="https://example.com/a.jpg"></p></div>', 2);
    expect(dirs(nested.html)).toEqual(['auto', 'auto']);
  });
  // Le `dir="auto"` d'une citation ne lit pas ses paragraphes (ils portent un
  // `dir`) : sans rien d'autre, une citation arabe partait de gauche à droite,
  // sa barre (`border-inline-start`) du mauvais côté.
  it('citation ou élément de liste faits de paragraphes : le sens de leurs lettres', () => {
    const ar = sanitizeArticleBody('<blockquote><p>هذا نص تجريبي باللغة العربية</p><p>نص ثان</p></blockquote><ul><li><p>عنصر أول من القائمة</p></li></ul>', 2);
    expect(dirs(ar.html)).toEqual(['rtl', 'auto', 'auto', 'rtl', 'auto']);
    const en = sanitizeArticleBody('<blockquote><p>An English quote here</p></blockquote><ul><li><p>First item</p></li></ul>', 2);
    expect(dirs(en.html)).toEqual(['auto', 'auto', 'auto', 'auto']);
  });
  // Une citation qui s'ouvre en arabe mais où les noms latins l'emportent
  // (21 lettres contre 22) gardait sa barre à gauche, ses paragraphes à droite.
  it('citation ou liste faites de blocs, ouvertes en arabe, à majorité latine : de droite à gauche', () => {
    const ar = '<p>أعلنت الشركة اليوم عن منتج جديد في السوق العربية وسوف يصل إلى المتاجر خلال الشهر القادم</p>';
    const quote = (inner: string, before = ar) => dirs(sanitizeArticleBody(`${before}<blockquote>${inner}</blockquote>`, 2).html).slice(1);
    expect(quote('<p>قال الوزير إن Galaxy Unpacked Berlin Event انتهى</p>')).toEqual(['rtl', 'auto']);
    expect(quote('<p>قال الوزير:</p><p>The meeting went well for everyone.</p>')).toEqual(['rtl', 'auto', 'auto']);
    expect(dirs(sanitizeArticleBody(`${ar}<ul><li><p>هاتف Samsung Galaxy S26 Ultra</p></li></ul>`, 2).html, 'li')).toEqual(['rtl']);
    // Ce qui ne bouge pas : citation latine, ou ouverte par un nom latin ; citation
    // dans un article latin ; texte posé sans paragraphe (son `auto` le lit).
    expect(quote('<p>The minister said: «نعم».</p>')).toEqual(['auto', 'auto']);
    expect(quote('<p>Samsung Galaxy Unpacked Berlin من جديد</p>')).toEqual(['auto', 'auto']);
    expect(quote('<p>قال الوزير إن Galaxy Unpacked Berlin Event انتهى</p>', '<p>The minister spoke on Tuesday, and the rest of the article is in English.</p>')).toEqual(['auto', 'auto']);
    expect(quote('قال الوزير إن Galaxy Unpacked Berlin Event انتهى')).toEqual(['auto']);
  });
  it('seul le début d’un bloc (1000 caractères) est compté', () => {
    const { html } = sanitizeArticleBody('<p>' + 'كلمة '.repeat(900) + '</p><p>Meta ' + 'كلمة '.repeat(250) + ' word'.repeat(400) + '</p>', 2);
    expect(dirs(html)).toEqual(['auto', 'rtl']);
  });
  it('après un code profondément imbriqué, le texte qui suit compte de nouveau comme prose', () => {
    const deep = '<div>'.repeat(300) + '<code>aaaa bbbb cccc</code>' + '</div>'.repeat(300);
    const { html } = sanitizeArticleBody(`<blockquote>${deep}<p>هذا نص تجريبي</p></blockquote>`, 2);
    expect(dirs(html, 'blockquote')).toEqual(['rtl']);
  });
  it('un `dir` posé par la page est gardé, et ne trompe pas le sens du corps', () => {
    const { html, dir } = sanitizeArticleBody('<p dir="ltr">Meta تطلق Muse Wonder في الأسواق</p><p dir="rtl">هذا نص تجريبي</p><p dir="auto">Hello world, this is English</p><p>نص عربي آخر طويل نسبيا للاختبار</p>', 2);
    expect(dirs(html)).toEqual(['ltr', 'rtl', 'auto', 'auto']);
    expect(dir).toBe('rtl');
  });
  it('le code ne compte pas et reste de gauche à droite', () => {
    const code = '<code>const value = computeSomethingLong(input, options, callback);\nreturn value.map(double);</code>';
    const { html, dir } = sanitizeArticleBody(`<p>Python لغة برمجة سهلة التعلم</p><pre>${code}</pre><p>نكتب الدالة ثم نستدعيها</p>`, 2);
    expect(html).toContain(code);
    expect(dirs(html, 'pre, code')).toEqual(['ltr', null]);
    expect(dir).toBe('rtl');
  });
  it('corps vide, ou fait d’un seul paragraphe arabe qui s’ouvre en latin', () => {
    expect(sanitizeArticleBody('', 2)).toEqual({ html: '', dir: 'auto' });
    expect(bodyHtml('<p>Meta تطلق نظارات Muse الجديدة في الأسواق العربية</p>', 2)).toBe('<p dir="rtl">Meta تطلق نظارات Muse الجديدة في الأسواق العربية</p>');
  });
  it('le sens se compte sur le texte assaini, pas sur un script retiré', () => {
    const { html } = sanitizeArticleBody('<p>هذا نص <script>var aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa = 1;</script>عربي</p>', 2);
    expect(dirs(html)).toEqual(['auto']);
  });
});

// Relecture de REG-446 : aucun bloc qui s'affichait bien ne change de sens.
describe('un sens juste ne change pas (REG-446)', () => {
  const doc = (html: string) => new DOMParser().parseFromString(html, 'text/html');
  const dirs = (html: string, sel = 'p, h1, h2, h3, li, blockquote, figcaption') => [...doc(html).querySelectorAll(sel)].map((e) => e.getAttribute('dir'));
  // Phrase réelle (tech-wd.com) : majorité de lettres latines, mais arabe.
  const BRANDS = '4 ترقيات رئيسية في Huawei FreeBuds SE 5 Max تجعلها أفضل من FreeBuds SE 4 ANC';
  const AR = '<p>أعلنت الشركة اليوم عن هاتفها الجديد في الأسواق العربية، وقالت إن السعر سيكون مناسبا للجميع.</p>';
  const EN = '<p>The minister spoke on Tuesday in front of the parliament, and the whole room listened to him for an hour.</p>';

  it('phrase arabe pleine de marques : reste de droite à gauche (p, li, titre)', () => {
    const { html, dir } = sanitizeArticleBody(`${AR}<h2>${BRANDS}</h2><p>${BRANDS}</p><ul><li>${BRANDS}</li><li><p>المعالج: Qualcomm Snapdragon 8 Elite Gen 5.</p></li></ul>`, 2);
    expect(dirs(html, 'h2, p, ul > li:first-child')).toEqual(['auto', 'auto', 'auto', 'auto', 'auto']);
    expect(dir).toBe('rtl');
  });
  it('la même, seule dans un flux court dont la majorité des lettres est latine', () => {
    const { html, dir } = sanitizeArticleBody(`<p>${BRANDS}</p><ul><li>المعالج: Qualcomm Snapdragon 8 Elite</li></ul>`, 2);
    expect(dirs(html)).toEqual(['auto', 'auto']);
    expect(dir).toBe('auto');
    // Hors d'un bloc, `auto` lit l'arabe : le corps ne passe pas en `ltr`.
    expect(sanitizeArticleBody(`<div>${BRANDS}</div>`, 2).dir).toBe('auto');
  });
  it('sous un élément de liste latin d’un article arabe : reste de droite à gauche', () => {
    const { html } = sanitizeArticleBody(`${AR}<ul><li>Samsung Galaxy S26 Ultra<ul><li>المعالج: Qualcomm Snapdragon 8 Elite</li></ul></li></ul>`, 2);
    expect(dirs(html, 'li')).toEqual(['auto', 'auto']);
  });
  it('phrase anglaise ou française qui cite un long passage arabe : reste de gauche à droite', () => {
    const { html, dir } = sanitizeArticleBody(`${EN}<p>He said: «هذا نص تجريبي باللغة العربية من اليمين إلى اليسار» (twice).</p><p>Le proverbe « الصبر مفتاح الفرج والعلم نور والجهل ظلام » est connu.</p><blockquote><p>He said: «هذا نص تجريبي باللغة العربية من اليمين إلى اليسار».</p></blockquote>`, 2);
    expect(dirs(html)).toEqual(['auto', 'auto', 'auto', 'auto', 'auto']);
    expect(dir).toBe('auto');
  });
  it('« Meta تطلق… » : rtl dans un article arabe, comme avant dans un article latin', () => {
    const meta = '<p>Meta تطلق نظارات Muse الجديدة في الأسواق العربية</p>';
    expect(dirs(sanitizeArticleBody(AR + meta, 2).html)).toEqual(['auto', 'rtl']);
    expect(dirs(sanitizeArticleBody(meta, 2).html)).toEqual(['rtl']);
    expect(dirs(sanitizeArticleBody(EN + meta, 2).html)).toEqual(['auto', 'auto']);
  });
  it('dans une citation, le sens vient de la citation, pas du corps', () => {
    const ar = sanitizeArticleBody(`${EN}<blockquote><p>قال الوزير: سنعمل معا.</p><p>Meta تطلق نظارات جديدة في الأسواق</p></blockquote>`, 2);
    expect(dirs(ar.html)).toEqual(['auto', 'auto', 'auto', 'auto']);
    const en = sanitizeArticleBody(`${AR}<blockquote><p>The club won.</p><p>And again.</p><p>He said: «هذا نص تجريبي».</p></blockquote>`, 2);
    expect(dirs(en.html)).toEqual(['auto', 'auto', 'auto', 'auto', 'auto']);
  });
  // Fiches techniques : des noms de produits ne prouvent pas un texte latin.
  it('fiche imbriquée sous un nom de produit, fiche courte : restent de droite à gauche', () => {
    const nested = sanitizeArticleBody(`${AR}<ul><li>Samsung Galaxy S26 Ultra<ul><li>Snapdragon 8 Elite Gen 5</li><li>الشاشة: 6.8-inch Dynamic AMOLED 2X, 120 Hz.</li><li>One UI 9</li></ul></li></ul>`, 2);
    expect(dirs(nested.html, 'li')).toEqual(['auto', 'auto', 'auto', 'auto']);
    const sheet = '<h3>Samsung Galaxy S26 Ultra</h3><p>المعالج: Qualcomm Snapdragon 8 Elite Gen 5.</p>';
    const feed = sanitizeArticleBody(sheet + sheet, 2);
    expect(dirs(feed.html)).toEqual(['auto', 'auto', 'auto', 'auto']);
    expect(feed.dir).toBe('auto');
  });
  it('élément de liste latin qui contient une liste arabe : jugé sur son propre texte', () => {
    const { html } = sanitizeArticleBody(`${AR}<ul><li>Samsung Galaxy S26+<ul><li>وتصل النظارات إلى السعودية</li><li>Meta تطلق نظارات جديدة</li></ul></li><li>+41 22<ul><li>هاتف</li></ul></li></ul>`, 2);
    expect(dirs(html, 'li')).toEqual(['auto', 'auto', 'auto', 'auto', 'auto']);
  });
  it('nom de produit puis tableau arabe : le corps n’est jamais ltr', () => {
    expect(sanitizeArticleBody('<p>Samsung Galaxy S26 Ultra</p><table><tbody><tr><td>المعالج</td><td>Qualcomm Snapdragon 8 Elite Gen 5</td></tr><tr><td>الشاشة</td><td>Dynamic AMOLED 2X</td></tr></tbody></table>', 2).dir).toBe('auto');
  });
  it('`div` de texte latin dans un corps arabe : isolé, comme une cellule ; pas une carte de lien', () => {
    const { html } = sanitizeArticleBody(`${AR}<div>Galaxy S26+</div><div><div>+41 22</div></div><div>هاتف S26+</div><a href="https://example.com/"><div><div>Title</div><div><img src="https://example.com/i.png"><span>Site</span></div></div></a>`, 2);
    expect(html.match(/<bdi dir="ltr">/g)).toHaveLength(2);
    expect(html).toContain('<div><bdi dir="ltr">Galaxy S26+</bdi></div><div><div><bdi dir="ltr">+41 22</bdi></div></div>');
  });
  it('`<pre>` : le code en ltr, un texte arabe garde le sens du corps', () => {
    const pres = (html: string) => dirs(sanitizeArticleBody(html, 2).html, 'pre');
    expect(pres(`${AR}<pre>قفا نبك من ذكرى حبيب ومنزل</pre>`)).toEqual([null]);
    // Seul : le `auto` du corps lit le `pre`, il est déjà de droite à gauche.
    expect(sanitizeArticleBody('<pre>قفا نبك من ذكرى حبيب ومنزل</pre>', 2)).toEqual({ html: '<pre>قفا نبك من ذكرى حبيب ومنزل</pre>', dir: 'auto' });
    expect(pres(`${AR}<pre>npm install;</pre><pre>1 + 2;</pre><pre><code>// تعليق عربي طويل\nf(x);</code></pre>`)).toEqual(['ltr', 'ltr', 'ltr']);
    expect(pres(`${AR}<pre>+--+\n|  |</pre>`)).toEqual(['ltr']);
    expect(pres(`${AR}<pre>المعالج: Qualcomm Snapdragon 8 Elite Gen 5</pre>`)).toEqual([null]);
    expect(pres(`${EN}<pre>npm install;</pre>`)).toEqual([null]);
    expect(pres(`${AR}<pre dir="rtl">npm</pre>`)).toEqual(['rtl']);
  });
  it('numéros, calculs, plages : jamais réordonnés', () => {
    const { html } = sanitizeArticleBody(`${AR}<p>+41 22 123 45 67</p><p>5 + 3 = 8</p><p>10:30 – 12:45</p>`, 2);
    expect(dirs(html)).toEqual(['auto', 'auto', 'auto', 'auto']);
  });
  it('cellules latines d’un article arabe : lues de gauche à droite, le tableau reste rtl', () => {
    const table = '<table><tbody><tr><th>الجهاز</th><td>Galaxy <b>S26</b>+</td><td>+41 22</td><td dir="ltr">A+</td><td><p>B+</p></td><td></td></tr></tbody></table>';
    const { html } = sanitizeArticleBody(AR + table, 2);
    expect([...doc(html).querySelectorAll('th, td')].map((c) => c.innerHTML)).toEqual([
      'الجهاز', '<bdi dir="ltr">Galaxy <b>S26</b>+</bdi>', '<bdi dir="ltr">+41 22</bdi>', 'A+', '<p dir="auto">B+</p>', '',
    ]);
    expect(dirs(html, 'table, th, td')).toEqual([null, null, null, null, 'ltr', null, null]);
    expect(sanitizeArticleBody(EN + table, 2).html).not.toContain('<bdi');
  });
  it('traduction : le `dir` de la page d’origine ne vaut plus pour le texte traduit', () => {
    const page = '<div dir="rtl"><p dir="rtl">Meta lance ses lunettes.</p><p>Texte français.</p></div>';
    const tr = sanitizeArticleBody(page, 2, { translated: true });
    expect(dirs(tr.html, 'div, p')).toEqual(['auto', 'auto', 'auto']);
    expect(dirs(sanitizeArticleBody('<div dir="ltr"><p dir="ltr">هذا نص تجريبي</p></div>', 2, { translated: true }).html, 'div, p')).toEqual(['rtl', 'auto']);
    expect(dirs(sanitizeArticleBody(page, 2).html, 'div, p')).toEqual(['rtl', 'rtl', 'auto']);
  });
});

/*
 * `is="…"` (un élément du site greffé sur une balise ordinaire). Avec
 * `RETURN_DOM`, DOMPurify retirait la balise entière, texte et photo compris ;
 * en mode chaîne, il ne fait que vider l'attribut. Même résultat voulu ici,
 * partout où un corps est assaini.
 */
describe('élément portant `is` : son contenu reste, aussi propre qu’avant', () => {
  const passes: [string, (html: string) => string][] = [
    ['corps', (h) => sanitizeArticleBody(h, 1).html],
    ['sanitizeHtml', (h) => sanitizeHtml(h)],
    ['traduction', (h) => sanitizeTranslation(h)],
    ['article complet', (h) => sanitizeExtracted(h)],
  ];

  it.each(passes)('garde le texte, les liens et les images (%s)', (_name, run) => {
    const out = run('<p is="mon-texte">Un <a href="https://example.com/a" is="x-lien">lien</a>.</p><div is="x-photo"><img src="https://example.com/b.jpg" alt="b"></div><p>Fin.</p>');
    const el = new DOMParser().parseFromString(out, 'text/html').body;
    expect(el.textContent).toBe('Un lien.Fin.');
    expect(el.querySelector('a')?.getAttribute('href')).toBe('https://example.com/a');
    expect(el.querySelector('img')?.getAttribute('src')).toBe('https://example.com/b.jpg');
    expect(out).not.toMatch(/mon-texte|x-lien|x-photo/);
  });

  it.each(passes)('ne laisse rien passer de dangereux (%s)', (_name, run) => {
    const nasty = [
      '<p is="x-a" onclick="alert(1)" onmouseover=alert(1)>t</p>',
      '<a is="x-a" href="javascript:alert(1)">t</a>',
      '<img is="x-a" src=x onerror=alert(1)>',
      '<script is="x-a">alert(1)</script><p>t</p>',
      '<iframe is="x-a" src="https://evil.example/"></iframe><p>t</p>',
      '<p is="</style><img src=x onerror=alert(1)>">t</p>',
      '<p is="x-a" is="x-b" data-tip="faux">t</p>',
      '<svg is="x-a"><a is="x-b" xlink:href="javascript:alert(1)"><text>t</text></a></svg>',
      '<form is="x-a"><input name="setAttribute"><input name="attributes"></form><p>t</p>',
      '<template is="x-a"><img src=x onerror=alert(1)></template><p>t</p>',
      '<object is="x-a" data="https://evil.example/"></object><x-y is="x-a" onfocus=alert(1)>t</x-y>',
    ];
    for (const html of nasty) {
      const out = run(html);
      expect(out, html).not.toMatch(/\son\w+=|javascript:|<script|evil\.example|<object|x-a|x-b/i);
      // Rien de plus que sans `is`.
      const plain = run(html.replace(/ is="[^"]*"/g, ''));
      expect(out.replace(/ is=""/g, ''), html).toBe(plain);
    }
  });

  it('une seconde passe ne change plus rien', () => {
    const once = sanitizeExtracted('<p is="mon-texte">Un <b>mot</b>.</p>');
    expect(sanitizeExtracted(once)).toBe(once);
  });
});

/*
 * Un `<audio autoplay>` sans commandes jouait à l'ouverture de l'article, sans
 * rien à l'écran pour l'arrêter.
 */
describe('aucun son sans un geste', () => {
  const body = (html: string) => new DOMParser().parseFromString(sanitizeArticleBody(html, 1).html, 'text/html').body;

  it.each([
    ['audio', '<audio autoplay src="https://example.com/a.mp3"></audio>'],
    ['audio à source', '<audio autoplay="autoplay" loop><source src="https://example.com/a.mp3"></audio>'],
  ])('%s : ne part plus seul, et a ses commandes', (_name, html) => {
    const audio = body(html).querySelector('audio')!;
    expect(audio.hasAttribute('autoplay')).toBe(false);
    expect(audio.hasAttribute('controls')).toBe(true);
  });

  // Un GIF converti n'a pas toujours `muted` : sans piste sonore, il doit
  // continuer à s'animer seul.
  it.each([
    ['vidéo sonore', '<video autoplay playsinline src="https://example.com/v.mp4"></video>'],
    ['vidéo sonore à commandes', '<video autoplay="" controls src="https://example.com/v.mp4"></video>'],
    ['GIF sans `muted`', '<video autoplay loop playsinline><source src="https://example.com/v.mp4"></video>'],
  ])('%s : part muette, et a ses commandes', (_name, html) => {
    const video = body(html).querySelector('video')!;
    expect(video.hasAttribute('autoplay')).toBe(true);
    expect(video.hasAttribute('muted')).toBe(true);
    expect(video.hasAttribute('controls')).toBe(true);
  });

  it.each([
    ['vidéo muette en boucle (un GIF)', '<video autoplay loop muted playsinline src="https://example.com/v.mp4"></video>'],
    ['vidéo muette, attributs à valeur', '<video autoplay="autoplay" muted="muted" src="https://example.com/v.mp4"></video>'],
    ['vidéo sans lecture automatique', '<video src="https://example.com/v.mp4" poster="https://example.com/p.jpg"></video>'],
    ['audio à commandes', '<audio controls src="https://example.com/a.mp3"></audio>'],
    ['audio muet', '<audio autoplay muted src="https://example.com/a.mp3"></audio>'],
  ])('inchangé : %s', (_name, html) => {
    const attrs = (el: Element) => Object.fromEntries([...el.attributes].map((a) => [a.name, a.value]));
    const before = new DOMParser().parseFromString(html, 'text/html').body.firstElementChild!;
    expect(attrs(body(html).querySelector('audio, video')!)).toEqual(attrs(before));
  });

  it('dans une traduction et dans l’aperçu du balayage aussi', () => {
    const html = '<audio autoplay src="https://example.com/a.mp3"></audio>';
    expect(sanitizeArticleBody(html, 1, { translated: true }).html).not.toMatch(/autoplay/);
    expect(sanitizeArticleBody(html, Infinity).html).not.toMatch(/autoplay/);
  });
});

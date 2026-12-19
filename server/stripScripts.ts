/**
 * Retrait des scripts d'une page, au fil du téléchargement (#43).
 *
 * Des pages d'actualité ordinaires (iamexpat.ch) pèsent 2,1 à 2,3 Mo, dont
 * ~96 % de scripts : l'article lui-même tient en ~80 Ko. Le plafond d'analyse
 * (2 Mo, `MAX_HTML_BYTES` dans `routes/extract.ts`) les refusait toutes.
 * Les scripts ne servent pas à l'extraction (`server/extract.ts` les écarte),
 * sauf le JSON-LD, d'où vient le texte de repli : lui est gardé.
 *
 * Le travail se fait sur les octets, lus un par caractère (latin1) : les
 * balises sont en ASCII dans toutes les pages que l'on sait décoder hors
 * UTF-16, et chaque octet gardé ressort tel quel, avant le décodage. Une page
 * UTF-16 ne montre aucune balise ici : rien n'est retiré, elle reste au
 * plafond comme avant.
 *
 * Le découpage suit celui de l'analyseur de l'extraction (le tokenizer de
 * htmlparser2, sous linkedom), état par état : un script n'est retiré que là
 * où cet analyseur en voit un. La première version cherchait `<script` partout
 * hors commentaire : écrit dans une valeur d'attribut, dans `<title>`,
 * `<textarea>` ou `<style>`, il ouvrait un script et le texte qui suivait
 * disparaissait jusqu'au prochain `</script>` (#43, revue A1). Sont donc
 * suivis : les balises et leurs attributs (entre guillemets ou non), les
 * éléments de texte brut (`script`, `style`, `title`, `textarea`, `xmp`, fermés
 * par `</nom` suivi d'un blanc ou de `>`), les commentaires (`<!-->` compris),
 * les sections CDATA, les déclarations et instructions (`<!…>`, `<?…>`,
 * `</ …>`). Un `<script … />` est fermé aussitôt par l'analyseur : il reste,
 * avec ce qui le suit.
 *
 * Un script retiré ne recolle pas ce qui l'entoure (campagne 1.11.5-r2) : la
 * balise sépare deux morceaux de texte que l'analyseur lit chacun pour soi.
 * Quand le texte d'avant finit par `<` ou par une entité ouverte (`&am`,
 * `&#3`), il pourrait s'unir à ce qui suit le script — « 3<<script>…
 * </script>Bob said… » devenait la balise `<Bob said…>`, et la phrase
 * disparaissait. Là, et seulement là, un commentaire vide (`SEPARATOR`)
 * tient la place du script : le texte lu est celui de la page.
 */

/**
 * Attente maximale d'une fin de balise `<script …>`. Au-delà, `overflowed` :
 * une balise de script de 64 Ko n'existe pas sur une vraie page. Les autres
 * balises passent au fil de l'eau, quelle que soit leur longueur.
 */
export const STRIP_MAX_PENDING = 64 * 1024;

const JSON_LD = /ld\+json/i;

/** Ce qui tient la place d'un script retiré quand le texte d'avant pourrait s'unir à la suite. */
const SEPARATOR = '<!---->';
/**
 * Un texte rendu dont la fin s'unirait à la suite : un `<` (début de balise),
 * ou une entité ouverte (`&` puis lettres, chiffres, `#`). La plus longue
 * entité nommée fait 32 caractères : `TAIL_MAX` suffit à la voir entière.
 */
const JOINS_NEXT = /<$|&[#0-9a-z]*$/i;
const TAIL_MAX = 40;

/** Éléments dont le contenu est du texte brut pour l'analyseur. */
const RAW_TEXT = new Set(['script', 'style', 'title', 'textarea', 'xmp']);
/** Le plus long de leurs noms : au-delà, un nom de balise n'en est pas un. */
const RAW_NAME_MAX = 8;

const enum S {
  Text,
  /** Après `<`. */
  TagOpen,
  TagName,
  BeforeAttr,
  AttrName,
  AfterAttrName,
  BeforeValue,
  ValueDq,
  ValueSq,
  ValueNq,
  SelfClosing,
  /** Après `</`. */
  CloseOpen,
  /** Jusqu'au prochain `>` : fin de balise fermante, déclaration, instruction. */
  UntilGt,
  /** Après `<!`. */
  DeclOpen,
  /** Après `<!-`. */
  BeforeComment,
  /** `<![` : `CDATA[` attendu. */
  Cdata,
  /** Commentaire ou section CDATA, jusqu'à `-->` ou `]]>`. */
  CommentLike,
  /** Contenu d'un élément de texte brut, jusqu'à `</nom`. */
  Raw,
}

const LT = 0x3c;
const GT = 0x3e;
const SLASH = 0x2f;
const BANG = 0x21;
const QUESTION = 0x3f;
const DASH = 0x2d;
const EQ = 0x3d;
const DQ = 0x22;
const SQ = 0x27;
const LSQB = 0x5b;
const CDATA = 'CDATA[';
const COMMENT_END = '-->';
const CDATA_END = ']]>';

const isSpace = (c: number) => c === 0x20 || c === 0x0a || c === 0x09 || c === 0x0c || c === 0x0d;
const isAlpha = (c: number) => (c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a);
const endsTagSection = (c: number) => c === SLASH || c === GT || isSpace(c);

export class ScriptStripper {
  private state: S = S.Text;
  /** Nom (en minuscules) de la balise ouvrante en cours, tant qu'il peut être celui d'un élément de texte brut. */
  private name = '';
  /** L'élément de texte brut ouvert par la balise en cours (`''` : aucun). */
  private special = '';
  /** Fin attendue d'un élément de texte brut, d'un commentaire ou d'une section CDATA, et ce qui en est lu. */
  private sequence = '';
  private matched = 0;
  /** Une balise `<script …>` est en attente : elle commence à `pending[0]`. */
  private holding = false;
  /**
   * `pending` commence par une balise ouvrante : en attente (`holding`), ou
   * dont le nom, coupé par la fin du morceau, peut encore être `script`.
   */
  private carried = false;
  /** Où reprendre la lecture de `pending` quand il commence par une balise. */
  private resumeAt = 0;
  /** Le script en cours est retiré, jusqu'au `>` de sa balise fermante. */
  private dropping = false;
  /** Le script en cours est retiré : fin du contenu atteinte, reste sa balise fermante. */
  private closingDropped = false;
  /** Le script retiré laissera `SEPARATOR` à sa place (le texte d'avant s'unirait à la suite). */
  private separate = false;
  private pending = '';
  /** La fin de ce qui est déjà rendu (`TAIL_MAX` caractères au plus). */
  private tail = '';
  private readonly out: Buffer[] = [];
  keptBytes = 0;
  overflowed = false;

  push(chunk: Uint8Array): void {
    if (this.overflowed) return;
    this.pending += Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('latin1');
    this.run();
    if (this.holding && this.pending.length > STRIP_MAX_PENDING) this.overflowed = true;
  }

  finish(): Buffer {
    // Une balise de script jamais fermée n'ouvre rien : l'analyseur l'ignore,
    // et ce qui la suit n'est que du script.
    if (!this.overflowed && !this.holding && !this.dropping) this.emit(this.pending);
    this.pending = '';
    return Buffer.concat(this.out);
  }

  private emit(s: string): void {
    if (!s) return;
    this.out.push(Buffer.from(s, 'latin1'));
    this.keptBytes += s.length;
    this.tail = (this.tail + s.slice(-TAIL_MAX)).slice(-TAIL_MAX);
  }

  /** Lit `pending` en entier ; garde la balise de script en attente, s'il y en a une. */
  private run(): void {
    const s = this.pending;
    const n = s.length;
    // Début de ce qui reste à rendre (ou à jeter, quand `dropping`).
    let from = 0;
    // Début de la balise ouvrante en cours.
    let tagStart = this.carried ? 0 : -1;
    let i = this.carried ? this.resumeAt : 0;
    while (i < n) {
      const c = s.charCodeAt(i);
      switch (this.state) {
        case S.Text: {
          const lt = s.indexOf('<', i);
          if (lt < 0) { i = n; continue; }
          tagStart = lt;
          i = lt + 1;
          this.state = S.TagOpen;
          continue;
        }
        case S.TagOpen:
          if (c === BANG) this.state = S.DeclOpen;
          else if (c === QUESTION) this.state = S.UntilGt;
          else if (c === SLASH) this.state = S.CloseOpen;
          else if (isAlpha(c)) {
            this.state = S.TagName;
            this.name = String.fromCharCode(c | 0x20);
          } else {
            this.state = S.Text;
            continue; // relu : `<<script>` ouvre une balise au second `<`
          }
          break;
        case S.TagName:
          if (endsTagSection(c)) {
            this.special = RAW_TEXT.has(this.name) ? this.name : '';
            if (this.special === 'script') {
              // La balise attend sa fin : JSON-LD gardé, `<script/>` laissé, sinon retirée.
              this.emit(s.slice(from, tagStart));
              from = tagStart;
              this.holding = true;
            }
            this.state = S.BeforeAttr;
            continue;
          }
          if (this.name.length <= RAW_NAME_MAX) this.name += String.fromCharCode(c | 0x20);
          break;
        case S.BeforeAttr:
          if (c === GT) {
            from = this.openTagEnd(s, from, tagStart, i);
            tagStart = -1;
          } else if (c === SLASH) this.state = S.SelfClosing;
          else if (!isSpace(c)) this.state = S.AttrName;
          break;
        case S.AttrName:
          if (c === EQ || endsTagSection(c)) {
            this.state = S.AfterAttrName;
            continue;
          }
          break;
        case S.AfterAttrName:
          if (c === EQ) this.state = S.BeforeValue;
          else if (c === SLASH || c === GT) {
            this.state = S.BeforeAttr;
            continue;
          } else if (!isSpace(c)) this.state = S.AttrName;
          break;
        case S.BeforeValue:
          if (c === DQ) this.state = S.ValueDq;
          else if (c === SQ) this.state = S.ValueSq;
          else if (!isSpace(c)) {
            this.state = S.ValueNq;
            continue;
          }
          break;
        case S.ValueDq:
        case S.ValueSq: {
          const end = s.indexOf(this.state === S.ValueDq ? '"' : "'", i);
          if (end < 0) { i = n; continue; }
          i = end;
          this.state = S.BeforeAttr;
          break;
        }
        case S.ValueNq:
          if (isSpace(c) || c === GT) {
            this.state = S.BeforeAttr;
            continue;
          }
          break;
        case S.SelfClosing:
          if (c === GT) {
            // Fermée aussitôt : ni texte brut, ni script à retirer.
            this.special = '';
            this.holding = false;
            tagStart = -1;
            this.state = S.Text;
          } else if (!isSpace(c)) {
            this.state = S.BeforeAttr;
            continue;
          }
          break;
        case S.CloseOpen:
          if (c === GT) this.state = S.Text;
          else if (!isSpace(c)) this.state = S.UntilGt;
          break;
        case S.UntilGt: {
          const gt = s.indexOf('>', i);
          if (gt < 0) { i = n; continue; }
          i = gt;
          this.state = S.Text;
          if (this.closingDropped) {
            // Fin de la balise fermante du script retiré.
            this.closingDropped = false;
            this.dropping = false;
            if (this.separate) this.emit(SEPARATOR);
            this.separate = false;
            from = gt + 1;
          }
          break;
        }
        case S.DeclOpen:
          if (c === LSQB) {
            this.state = S.Cdata;
            this.matched = 0;
          } else this.state = c === DASH ? S.BeforeComment : S.UntilGt;
          break;
        case S.BeforeComment:
          if (c === DASH) {
            this.state = S.CommentLike;
            this.sequence = COMMENT_END;
            // `<!-->` est un commentaire entier.
            this.matched = 2;
          } else this.state = S.UntilGt;
          break;
        case S.Cdata:
          if (c === CDATA.charCodeAt(this.matched)) {
            if (++this.matched === CDATA.length) {
              this.state = S.CommentLike;
              this.sequence = CDATA_END;
              this.matched = 0;
            }
          } else {
            this.state = S.UntilGt;
            continue;
          }
          break;
        case S.CommentLike: {
          const seq = this.sequence;
          if (c === seq.charCodeAt(this.matched)) {
            if (++this.matched === seq.length) {
              this.matched = 0;
              this.state = S.Text;
            }
          } else if (this.matched === 0) {
            const next = s.indexOf(seq[0], i + 1);
            if (next < 0) { i = n; continue; }
            i = next;
            continue;
          } else if (c !== seq.charCodeAt(this.matched - 1)) this.matched = 0;
          break;
        }
        case S.Raw: {
          const seq = this.sequence;
          if (this.matched === seq.length) {
            if (c === GT || isSpace(c)) {
              // `</nom` trouvé : la balise fermante va jusqu'au prochain `>`.
              this.matched = 0;
              this.special = '';
              this.state = S.UntilGt;
              if (this.dropping) this.closingDropped = true;
              continue;
            }
            this.matched = 0;
          }
          if ((c | 0x20) === seq.charCodeAt(this.matched)) this.matched++;
          else if (this.matched === 0) {
            const next = s.indexOf('<', i + 1);
            if (next < 0) { i = n; continue; }
            i = next;
            continue;
          } else this.matched = Number(c === LT);
          break;
        }
      }
      i++;
    }
    // Une balise de script attend la suite, ou un nom coupé peut encore en
    // être un : elle reste dans `pending`, ce qui la précède est rendu.
    const partial = this.state === S.TagOpen || (this.state === S.TagName && this.name.length <= RAW_NAME_MAX);
    this.carried = this.holding || (partial && tagStart >= 0);
    if (this.carried) {
      if (!this.holding) this.emit(s.slice(from, tagStart));
      const start = this.holding ? from : tagStart;
      this.pending = s.slice(start);
      this.resumeAt = n - start;
      return;
    }
    if (!this.dropping) this.emit(s.slice(from));
    this.pending = '';
  }

  /**
   * Fin d'une balise ouvrante (`>` en `at`). Un élément de texte brut s'ouvre ;
   * une balise de script en attente est gardée (JSON-LD) ou retirée.
   * Rend le nouveau début de ce qui reste à rendre.
   */
  private openTagEnd(s: string, from: number, tagStart: number, at: number): number {
    if (!this.special) {
      this.state = S.Text;
      return from;
    }
    this.state = S.Raw;
    this.sequence = `</${this.special}`;
    this.matched = 0;
    if (!this.holding) return from;
    this.holding = false;
    if (JSON_LD.test(s.slice(tagStart, at))) return from;
    this.dropping = true;
    // Ce qui précède la balise est déjà rendu (`holding`) : `tail` en est la fin.
    this.separate = JOINS_NEXT.test(this.tail);
    return at + 1;
  }
}
